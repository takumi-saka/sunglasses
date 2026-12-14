package jp.takumi.sunglasses;

import android.annotation.SuppressLint;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.graphics.ImageFormat;
import android.graphics.Rect;
import android.graphics.SurfaceTexture;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CameraMetadata;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.CaptureResult;
import android.hardware.camera2.DngCreator;
import android.hardware.camera2.TotalCaptureResult;
import android.hardware.camera2.params.MeteringRectangle;
import android.hardware.camera2.params.ColorSpaceTransform;
import android.hardware.camera2.params.OutputConfiguration;
import android.hardware.camera2.params.RggbChannelVector;
import android.hardware.camera2.params.SessionConfiguration;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.media.ExifInterface;
import android.media.Image;
import android.media.ImageReader;
import android.media.MediaActionSound;
import android.database.Cursor;
import android.net.Uri;
import android.os.Environment;
import android.os.Handler;
import android.os.HandlerThread;
import android.provider.MediaStore;
import android.util.Log;
import android.util.Range;
import android.util.Rational;
import android.util.Size;
import android.util.SizeF;
import android.view.Surface;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.OutputStream;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.Executor;

/**
 * サングラスで撮る（2026-11-05）。スマホの Camera2 で、1 枚撮りの生の RAW（RAW_SENSOR）を撮り、DNG にして
 * DCIM/Sunglasses に保存する。撮る画面の画は PreviewRenderer が描く。
 * DNG には、撮影の情報と、レンズの明るさむらの補正の表（取れれば）が入る（DngCreator が書く）。
 * ページへは、イベント（sunglasses:camera・sunglasses:captured）で知らせる。
 */
final class CameraController {
    interface Events {
        void emit(String name, String json);
    }

    private static final String TAG = "SunglassesCamera";
    private final Context ctx;
    private final Events events;
    private final CameraManager mgr;
    private HandlerThread thread;
    private Handler bg;
    private CameraDevice device;
    private CameraCaptureSession session;
    private CameraCharacteristics chars;
    private ImageReader rawReader;
    private Surface previewSurface;
    private SurfaceTexture surfaceTexture;
    private CaptureRequest.Builder preview;
    private String cameraId, wantId;
    private Size rawSize, previewSize;
    private boolean shadingMap, presetSrgb, afContinuous, opening;
    private float evStep = 1f / 3f;
    private int evMin, evMax, evIndex;
    private boolean locked;
    // 拡大（版 5）。RAW は拡大しても全体が写るので、撮る画面の見え方・明るさ・ピントだけに効く。Android 11 以上で使う
    private float zoom = 1f, zoomMax = 1f;
    // 手動の設定（null は自動）。版 3
    private Integer manIso;
    private Long manExp;
    private Float manFocus;
    private String afMode = "continuous", wbMode = "auto";
    private float[] wbGains;
    private boolean manualSensor, manualPost;
    private final Map<Long, Image> images = new HashMap<>();
    private final Map<Long, TotalCaptureResult> results = new HashMap<>();
    private volatile int deviceRotation;
    private volatile boolean sound = true;
    private final MediaActionSound shutter = new MediaActionSound();
    private long lastInfo;
    private final PreviewRenderer renderer;
    // フラッシュをたいて撮る（版 6）
    // 写ルンですの光り方（予備の発光なしの 1 回）で使う、決め打ちの明るさ: 感度 1600・1/60 秒
    private static final int ONCE_ISO = 1600;
    private static final long ONCE_EXPOSURE = 16_666_667L;
    // 近い物ほどライトが強く当たる（距離の 2 乗に反比例）ので、ピントが 1m より近い時は明るさを下げる（2026-12-13）。
    // 下げる量 = (ピントの距離 ÷ 1m) の ONCE_NEAR_POWER 乗。2 乗で、近い物も 1m の物と同じ明るさになる（30cm で約 1/11、50cm で 1/4）。
    // 1.5 乗だった時は近い物が 1.4〜1.8 倍明るく残り、皿や白い面でセンサーがあふれた。あふれた所は現像では戻せないので 2 乗にした（2026-12-14）。
    // 下げるのは ONCE_NEAR_MIN 倍まで（10cm ぶん）。
    // ピントが合っていない時・距離の単位が当てにならないカメラでも下げる（暗い所はピントが迷いやすく、下げないと近い物が 10 倍の光であふれる）。
    // ただし距離が外れているかもしれないので、その時は ONCE_NEAR_MIN_UNSURE 倍まで。暗く写るぶんは現像で持ち上げられるが、あふれた白は戻らない。
    // 実機の生データでは、1m 用の明るさのままなら一番明るい所でも上限の 4 割。2.5 倍を超えるとあふれ始める。1/16 なら 20cm まであふれない
    private static final double ONCE_NEAR_POWER = 2.0;
    private static final double ONCE_NEAR_MIN = 1.0 / 100;
    private static final double ONCE_NEAR_MIN_UNSURE = 1.0 / 16;
    private static final long FLASH_MAX_EXPOSURE = 33_333_333L; // ライトをつけたまま撮る時のシャッターは 1/30 秒より長くしない
    private boolean hasFlash, flashBusy, strobe;
    private int torchMax;
    private TotalCaptureResult lastPreview;
    private final Map<Long, String[]> roles = new HashMap<>(); // 撮った時刻 → { "F", 名前の土台, 撮り方のメモ }（フラッシュをたいた 1 枚の目印）

    CameraController(Context ctx, PreviewRenderer renderer, Events events) {
        this.ctx = ctx;
        this.renderer = renderer;
        this.events = events;
        this.mgr = (CameraManager) ctx.getSystemService(Context.CAMERA_SERVICE);
        shutter.load(MediaActionSound.SHUTTER_CLICK);
    }

    boolean isOpen() {
        return device != null || opening;
    }

    void setDeviceRotation(int deg) {
        deviceRotation = deg;
    }

    // ---- 使えるカメラを調べる（後ろのカメラ。RAW が撮れるか・画素数・焦点距離）----
    String info() {
        JSONObject out = new JSONObject();
        JSONArray cams = new JSONArray();
        try {
            // 一覧に出るカメラと、その中にまとめられている個別のレンズ（超広角・望遠など）を並べる（版 5）。
            // 個別のレンズは、スマホによってはアプリから開けない（開けなかった時はページ側で元のレンズに戻す）
            List<String> ids = new ArrayList<>();
            Map<String, String> parent = new HashMap<>();
            JSONArray listed = new JSONArray();
            for (String id : mgr.getCameraIdList()) {
                listed.put(id);
                if (!ids.contains(id)) ids.add(id);
            }
            out.put("listed", listed);
            for (String id : new ArrayList<>(ids)) {
                try {
                    for (String p : mgr.getCameraCharacteristics(id).getPhysicalCameraIds()) {
                        if (!ids.contains(p)) {
                            ids.add(p);
                            parent.put(p, id);
                        }
                    }
                } catch (Exception ignored) {
                    // 読めないカメラは飛ばす
                }
            }
            for (String id : ids) {
                CameraCharacteristics c;
                try {
                    c = mgr.getCameraCharacteristics(id);
                } catch (Exception e) {
                    continue;
                }
                Integer facing = c.get(CameraCharacteristics.LENS_FACING);
                if (facing == null || facing != CameraCharacteristics.LENS_FACING_BACK) continue;
                JSONObject o = new JSONObject();
                if (parent.containsKey(id)) o.put("parent", parent.get(id));
                if (android.os.Build.VERSION.SDK_INT >= 30) {
                    Range<Float> zr = c.get(CameraCharacteristics.CONTROL_ZOOM_RATIO_RANGE);
                    if (zr != null) o.put("zoomRange", new JSONArray(new double[]{zr.getLower(), zr.getUpper()}));
                }
                int[] caps = c.get(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES);
                StreamConfigurationMap map = c.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
                Size[] raws = map == null ? null : map.getOutputSizes(ImageFormat.RAW_SENSOR);
                o.put("id", id);
                o.put("raw", has(caps, CameraMetadata.REQUEST_AVAILABLE_CAPABILITIES_RAW) && raws != null && raws.length > 0);
                JSONArray rs = new JSONArray();
                if (raws != null) for (Size s : raws) rs.put(s.getWidth() + "x" + s.getHeight());
                o.put("rawSizes", rs);
                o.put("logical", has(caps, CameraMetadata.REQUEST_AVAILABLE_CAPABILITIES_LOGICAL_MULTI_CAMERA));
                o.put("ultraHighRes", android.os.Build.VERSION.SDK_INT >= 31
                        && has(caps, CameraMetadata.REQUEST_AVAILABLE_CAPABILITIES_ULTRA_HIGH_RESOLUTION_SENSOR));
                o.put("physical", new JSONArray(new ArrayList<>(c.getPhysicalCameraIds())));
                Integer level = c.get(CameraCharacteristics.INFO_SUPPORTED_HARDWARE_LEVEL);
                o.put("level", level == null ? -1 : level);
                float[] fl = c.get(CameraCharacteristics.LENS_INFO_AVAILABLE_FOCAL_LENGTHS);
                SizeF ps = c.get(CameraCharacteristics.SENSOR_INFO_PHYSICAL_SIZE);
                if (fl != null && fl.length > 0) {
                    o.put("focal", fl[0]);
                    if (ps != null) o.put("eq35", Math.round(fl[0] * 43.27 / Math.hypot(ps.getWidth(), ps.getHeight())));
                }
                int[] tm = c.get(CameraCharacteristics.TONEMAP_AVAILABLE_TONE_MAP_MODES);
                o.put("presetCurve", has(tm, CameraMetadata.TONEMAP_MODE_PRESET_CURVE));
                int[] sm = c.get(CameraCharacteristics.STATISTICS_INFO_AVAILABLE_LENS_SHADING_MAP_MODES);
                o.put("shadingMap", has(sm, CameraMetadata.STATISTICS_LENS_SHADING_MAP_MODE_ON));
                o.put("manualSensor", has(caps, CameraMetadata.REQUEST_AVAILABLE_CAPABILITIES_MANUAL_SENSOR));
                o.put("manualPost", has(caps, CameraMetadata.REQUEST_AVAILABLE_CAPABILITIES_MANUAL_POST_PROCESSING));
                Range<Integer> iso = c.get(CameraCharacteristics.SENSOR_INFO_SENSITIVITY_RANGE);
                if (iso != null) o.put("iso", new JSONArray(new int[]{iso.getLower(), iso.getUpper()}));
                Range<Long> exp = c.get(CameraCharacteristics.SENSOR_INFO_EXPOSURE_TIME_RANGE);
                if (exp != null) o.put("exposure", new JSONArray(new double[]{exp.getLower() / 1e9, exp.getUpper() / 1e9}));
                Float minFocus = c.get(CameraCharacteristics.LENS_INFO_MINIMUM_FOCUS_DISTANCE);
                o.put("minFocus", minFocus == null ? 0 : minFocus);
                int[] awb = c.get(CameraCharacteristics.CONTROL_AWB_AVAILABLE_MODES);
                o.put("awbModes", new JSONArray(awb == null ? new int[0] : awb));
                int[] afm = c.get(CameraCharacteristics.CONTROL_AF_AVAILABLE_MODES);
                o.put("afModes", new JSONArray(afm == null ? new int[0] : afm));
                o.put("colorTransform1", matrix(c.get(CameraCharacteristics.SENSOR_COLOR_TRANSFORM1)));
                o.put("colorTransform2", matrix(c.get(CameraCharacteristics.SENSOR_COLOR_TRANSFORM2)));
                o.put("forwardMatrix1", matrix(c.get(CameraCharacteristics.SENSOR_FORWARD_MATRIX1)));
                o.put("forwardMatrix2", matrix(c.get(CameraCharacteristics.SENSOR_FORWARD_MATRIX2)));
                o.put("calibration1", matrix(c.get(CameraCharacteristics.SENSOR_CALIBRATION_TRANSFORM1)));
                o.put("calibration2", matrix(c.get(CameraCharacteristics.SENSOR_CALIBRATION_TRANSFORM2)));
                Integer il1 = c.get(CameraCharacteristics.SENSOR_REFERENCE_ILLUMINANT1);
                Byte il2 = c.get(CameraCharacteristics.SENSOR_REFERENCE_ILLUMINANT2);
                o.put("illuminant1", il1 == null ? 0 : il1);
                o.put("illuminant2", il2 == null ? 0 : il2);
                cams.put(o);
            }
            out.put("cameras", cams);
        } catch (Exception e) {
            try {
                out.put("error", String.valueOf(e));
            } catch (Exception ignored) {
                // 書けなければ空
            }
        }
        return out.toString();
    }

    private static JSONArray matrix(ColorSpaceTransform t) {
        JSONArray a = new JSONArray();
        if (t == null) return a;
        for (int r = 0; r < 3; r++) {
            for (int c = 0; c < 3; c++) {
                try {
                    a.put(t.getElement(c, r).doubleValue());
                } catch (Exception ignored) {
                    // 読めない値は飛ばす
                }
            }
        }
        return a;
    }

    private static boolean has(int[] a, int v) {
        if (a == null) return false;
        for (int x : a) if (x == v) return true;
        return false;
    }

    // ---- 開く・閉じる ----
    @SuppressLint("MissingPermission")
    void open(String id) {
        wantId = id;
        if (thread == null) {
            thread = new HandlerThread("sunglasses-camera");
            thread.start();
            bg = new Handler(thread.getLooper());
        }
        bg.post(() -> {
            try {
                closeDevice();
                cameraId = id;
                chars = mgr.getCameraCharacteristics(id);
                StreamConfigurationMap map = chars.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
                Size[] raws = map.getOutputSizes(ImageFormat.RAW_SENSOR);
                rawSize = largest(raws);
                previewSize = previewSizeFor(map.getOutputSizes(SurfaceTexture.class), rawSize);
                int[] sm = chars.get(CameraCharacteristics.STATISTICS_INFO_AVAILABLE_LENS_SHADING_MAP_MODES);
                shadingMap = has(sm, CameraMetadata.STATISTICS_LENS_SHADING_MAP_MODE_ON);
                int[] tm = chars.get(CameraCharacteristics.TONEMAP_AVAILABLE_TONE_MAP_MODES);
                presetSrgb = has(tm, CameraMetadata.TONEMAP_MODE_PRESET_CURVE);
                renderer.setPreset(presetSrgb);
                int[] af = chars.get(CameraCharacteristics.CONTROL_AF_AVAILABLE_MODES);
                afContinuous = has(af, CameraMetadata.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
                int[] caps = chars.get(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES);
                manualSensor = has(caps, CameraMetadata.REQUEST_AVAILABLE_CAPABILITIES_MANUAL_SENSOR);
                manualPost = has(caps, CameraMetadata.REQUEST_AVAILABLE_CAPABILITIES_MANUAL_POST_PROCESSING);
                Boolean fa = chars.get(CameraCharacteristics.FLASH_INFO_AVAILABLE);
                hasFlash = fa != null && fa;
                torchMax = 0;
                strobe = hasFlash && has(chars.get(CameraCharacteristics.CONTROL_AE_AVAILABLE_MODES), CameraMetadata.CONTROL_AE_MODE_ON_ALWAYS_FLASH);
                if (hasFlash && android.os.Build.VERSION.SDK_INT >= 35) {
                    Integer lv = chars.get(CameraCharacteristics.FLASH_TORCH_STRENGTH_MAX_LEVEL);
                    if (lv != null) torchMax = lv;
                }
                flashBusy = false;
                lastPreview = null;
                Range<Integer> er = chars.get(CameraCharacteristics.CONTROL_AE_COMPENSATION_RANGE);
                Rational es = chars.get(CameraCharacteristics.CONTROL_AE_COMPENSATION_STEP);
                evMin = er == null ? 0 : er.getLower();
                evMax = er == null ? 0 : er.getUpper();
                evStep = es == null ? 1f / 3f : es.floatValue();
                evIndex = 0;
                locked = false;
                zoom = 1f;
                zoomMax = 1f;
                if (android.os.Build.VERSION.SDK_INT >= 30) {
                    Range<Float> zr = chars.get(CameraCharacteristics.CONTROL_ZOOM_RATIO_RANGE);
                    if (zr != null) zoomMax = Math.max(1f, zr.getUpper());
                }
                if (rawSize != null) {
                    rawReader = ImageReader.newInstance(rawSize.getWidth(), rawSize.getHeight(), ImageFormat.RAW_SENSOR, 3);
                    rawReader.setOnImageAvailableListener(r -> {
                        Image img = r.acquireNextImage();
                        if (img == null) return;
                        synchronized (images) {
                            images.put(img.getTimestamp(), img);
                        }
                        tryWrite(img.getTimestamp());
                    }, bg);
                }
                opening = true;
                mgr.openCamera(id, new CameraDevice.StateCallback() {
                    @Override
                    public void onOpened(CameraDevice d) {
                        opening = false;
                        device = d;
                        startSession();
                    }

                    @Override
                    public void onDisconnected(CameraDevice d) {
                        opening = false;
                        d.close();
                        device = null;
                        emit("closed", "カメラがほかのアプリに使われています");
                    }

                    @Override
                    public void onError(CameraDevice d, int error) {
                        opening = false;
                        d.close();
                        device = null;
                        emit("error", "カメラを開けませんでした（" + error + "）");
                    }
                }, bg);
            } catch (Exception e) {
                opening = false;
                Log.w(TAG, "open", e);
                emit("error", "カメラを開けませんでした（" + e.getMessage() + "）");
            }
        });
    }

    // 撮る画面の描き先ができた（描き直しのたびに作り直される）
    void onSurfaceReady(SurfaceTexture st) {
        if (bg == null) return;
        bg.post(() -> {
            surfaceTexture = st;
            startSession();
        });
    }

    private void startSession() {
        if (device == null || surfaceTexture == null || previewSize == null) return;
        try {
            // 描き先が作り直されたときは、前のつなぎを閉じてからつなぎ直す
            if (session != null) {
                session.close();
                session = null;
            }
            if (previewSurface != null) previewSurface.release();
            surfaceTexture.setDefaultBufferSize(previewSize.getWidth(), previewSize.getHeight());
            previewSurface = new Surface(surfaceTexture);
            List<OutputConfiguration> outs = new ArrayList<>();
            outs.add(new OutputConfiguration(previewSurface));
            if (rawReader != null) outs.add(new OutputConfiguration(rawReader.getSurface()));
            Executor ex = bg::post;
            device.createCaptureSession(new SessionConfiguration(SessionConfiguration.SESSION_REGULAR, outs, ex,
                    new CameraCaptureSession.StateCallback() {
                        @Override
                        public void onConfigured(CameraCaptureSession s) {
                            session = s;
                            startPreview();
                            emitOpen();
                        }

                        @Override
                        public void onConfigureFailed(CameraCaptureSession s) {
                            emit("error", "カメラの組み合わせを作れませんでした（RAW の大きさ " + rawSize + "）");
                        }
                    }));
        } catch (Exception e) {
            Log.w(TAG, "session", e);
            emit("error", "カメラの準備ができませんでした（" + e.getMessage() + "）");
        }
    }

    private void startPreview() {
        try {
            preview = device.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
            preview.addTarget(previewSurface);
            preview.set(CaptureRequest.CONTROL_MODE, CameraMetadata.CONTROL_MODE_AUTO);
            preview.set(CaptureRequest.CONTROL_AE_MODE, CameraMetadata.CONTROL_AE_MODE_ON);
            preview.set(CaptureRequest.CONTROL_AWB_MODE, CameraMetadata.CONTROL_AWB_MODE_AUTO);
            if (afContinuous) preview.set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
            if (presetSrgb) {
                // 撮る画面の画を、決まった素直な曲線（sRGB）にする。核をかけたときの見え方が、仕上がりに近くなる
                preview.set(CaptureRequest.TONEMAP_MODE, CameraMetadata.TONEMAP_MODE_PRESET_CURVE);
                preview.set(CaptureRequest.TONEMAP_PRESET_CURVE, CameraMetadata.TONEMAP_PRESET_CURVE_SRGB);
            }
            preview.set(CaptureRequest.CONTROL_AE_EXPOSURE_COMPENSATION, evIndex);
            applyZoom(preview);
            applyManual(preview);
            repeat();
        } catch (Exception e) {
            Log.w(TAG, "preview", e);
            emit("error", "撮る画面を出せませんでした（" + e.getMessage() + "）");
        }
    }

    private void repeat() throws CameraAccessException {
        if (session == null || preview == null) return;
        session.setRepeatingRequest(preview.build(), new CameraCaptureSession.CaptureCallback() {
            @Override
            public void onCaptureCompleted(CameraCaptureSession s, CaptureRequest r, TotalCaptureResult res) {
                lastPreview = res;
                long now = System.currentTimeMillis();
                if (now - lastInfo < 300) return;
                lastInfo = now;
                try {
                    JSONObject o = new JSONObject();
                    o.put("state", "info");
                    Long et = res.get(CaptureResult.SENSOR_EXPOSURE_TIME);
                    Integer iso = res.get(CaptureResult.SENSOR_SENSITIVITY);
                    Integer ae = res.get(CaptureResult.CONTROL_AE_STATE);
                    Integer afs = res.get(CaptureResult.CONTROL_AF_STATE);
                    if (et != null) o.put("exposure", et / 1e9);
                    if (iso != null) o.put("iso", iso);
                    if (ae != null) o.put("ae", ae);
                    if (afs != null) o.put("af", afs);
                    Float fd = res.get(CaptureResult.LENS_FOCUS_DISTANCE);
                    if (fd != null) o.put("focus", fd);
                    RggbChannelVector wg = res.get(CaptureResult.COLOR_CORRECTION_GAINS);
                    if (wg != null) o.put("wbGains", new JSONArray(new float[]{wg.getRed(), wg.getGreenEven(), wg.getGreenOdd(), wg.getBlue()}));
                    o.put("manual", manIso != null && manExp != null);
                    o.put("locked", locked);
                    events.emit("sunglasses:camera", o.toString());
                } catch (Exception ignored) {
                    // 次の画で送る
                }
            }
        }, bg);
    }

    private void emitOpen() {
        try {
            JSONObject o = new JSONObject();
            o.put("state", "open");
            o.put("id", cameraId);
            o.put("raw", rawSize != null);
            o.put("rawSize", rawSize == null ? "" : rawSize.getWidth() + "x" + rawSize.getHeight());
            o.put("preview", previewSize.getWidth() + "x" + previewSize.getHeight());
            o.put("presetCurve", presetSrgb);
            o.put("shadingMap", shadingMap);
            o.put("evMin", evMin * evStep);
            o.put("evMax", evMax * evStep);
            o.put("evStep", evStep);
            o.put("zoomMax", zoomMax);
            o.put("flash", hasFlash);
            o.put("torchMax", torchMax);
            Integer so = chars.get(CameraCharacteristics.SENSOR_ORIENTATION);
            o.put("sensorOrientation", so == null ? 90 : so);
            events.emit("sunglasses:camera", o.toString());
        } catch (Exception ignored) {
            // 開けたことだけは伝わる
        }
    }

    private void emit(String state, String message) {
        try {
            JSONObject o = new JSONObject();
            o.put("state", state);
            o.put("message", message);
            events.emit("sunglasses:camera", o.toString());
        } catch (Exception ignored) {
            // 書けなければ何もしない
        }
    }

    void close() {
        wantId = null;
        if (bg == null) return;
        bg.post(this::closeDevice);
    }

    private void closeDevice() {
        try {
            if (session != null) session.close();
        } catch (Exception ignored) {
            // すでに閉じている
        }
        session = null;
        if (device != null) device.close();
        device = null;
        if (rawReader != null) rawReader.close();
        rawReader = null;
        if (previewSurface != null) previewSurface.release();
        previewSurface = null;
        synchronized (images) {
            for (Image i : images.values()) i.close();
            images.clear();
        }
        results.clear();
        roles.clear();
        flashBusy = false;
    }

    // ---- 明るさの補正・ピント ----
    void setEv(float ev) {
        if (bg == null) return;
        bg.post(() -> {
            evIndex = Math.max(evMin, Math.min(evMax, Math.round(ev / evStep)));
            if (preview == null) return;
            preview.set(CaptureRequest.CONTROL_AE_EXPOSURE_COMPENSATION, evIndex);
            try {
                repeat();
            } catch (Exception e) {
                Log.w(TAG, "ev", e);
            }
        });
    }

    // ---- 拡大（版 5）----
    // 撮る画面の見え方を z 倍にする。明るさとピントも、見えている範囲で測る。RAW は全体が写る（切り抜きはページ側が覚える）
    void setZoom(float z) {
        if (bg == null) return;
        bg.post(() -> {
            zoom = Math.max(1f, Math.min(z, zoomMax));
            if (preview == null || session == null) return;
            try {
                applyZoom(preview);
                repeat();
            } catch (Exception e) {
                Log.w(TAG, "zoom", e);
            }
        });
    }

    private void applyZoom(CaptureRequest.Builder b) {
        if (android.os.Build.VERSION.SDK_INT >= 30 && zoomMax > 1f) b.set(CaptureRequest.CONTROL_ZOOM_RATIO, zoom);
    }

    // nx・ny は撮る画面の枠の中の位置（0〜1、左上が原点）。lock なら明るさとピントを固定する
    void focusAt(float nx, float ny, boolean lock) {
        if (bg == null) return;
        bg.post(() -> {
            if (preview == null || session == null || chars == null) return;
            try {
                Rect a = chars.get(CameraCharacteristics.SENSOR_INFO_ACTIVE_ARRAY_SIZE);
                Integer so = chars.get(CameraCharacteristics.SENSOR_ORIENTATION);
                float sx, sy;
                switch (so == null ? 90 : so) {
                    case 270: sx = 1 - ny; sy = nx; break;
                    case 180: sx = 1 - nx; sy = 1 - ny; break;
                    case 0: sx = nx; sy = ny; break;
                    default: sx = ny; sy = 1 - nx;
                }
                int cx = a.left + Math.round(sx * a.width()), cy = a.top + Math.round(sy * a.height());
                int half = Math.round(Math.min(a.width(), a.height()) * 0.06f);
                MeteringRectangle m = new MeteringRectangle(Math.max(a.left, cx - half), Math.max(a.top, cy - half),
                        half * 2, half * 2, MeteringRectangle.METERING_WEIGHT_MAX - 1);
                Integer maxAf = chars.get(CameraCharacteristics.CONTROL_MAX_REGIONS_AF);
                Integer maxAe = chars.get(CameraCharacteristics.CONTROL_MAX_REGIONS_AE);
                if (maxAe != null && maxAe > 0) preview.set(CaptureRequest.CONTROL_AE_REGIONS, new MeteringRectangle[]{m});
                locked = lock;
                preview.set(CaptureRequest.CONTROL_AE_LOCK, false);
                if (maxAf != null && maxAf > 0) {
                    preview.set(CaptureRequest.CONTROL_AF_REGIONS, new MeteringRectangle[]{m});
                    preview.set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_AUTO);
                    preview.set(CaptureRequest.CONTROL_AF_TRIGGER, CameraMetadata.CONTROL_AF_TRIGGER_START);
                    session.capture(preview.build(), null, bg);
                    preview.set(CaptureRequest.CONTROL_AF_TRIGGER, CameraMetadata.CONTROL_AF_TRIGGER_IDLE);
                }
                if (lock) {
                    // 明るさを合わせ終わってから固定する
                    bg.postDelayed(() -> {
                        if (preview == null) return;
                        preview.set(CaptureRequest.CONTROL_AE_LOCK, true);
                        try {
                            repeat();
                        } catch (Exception ignored) {
                            // 次の操作で直る
                        }
                    }, 600);
                }
                repeat();
            } catch (Exception e) {
                Log.w(TAG, "focus", e);
            }
        });
    }

    void unlock() {
        if (bg == null) return;
        bg.post(() -> {
            if (preview == null) return;
            locked = false;
            preview.set(CaptureRequest.CONTROL_AE_LOCK, false);
            preview.set(CaptureRequest.CONTROL_AE_REGIONS, null);
            preview.set(CaptureRequest.CONTROL_AF_REGIONS, null);
            if (afContinuous) preview.set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
            try {
                repeat();
            } catch (Exception e) {
                Log.w(TAG, "unlock", e);
            }
        });
    }

    // ---- 手動のシャッター速度・ISO・WB・フォーカス・AF（版 3）----
    // json の例: {"iso":200,"exposure":0.004,"focus":2.5,"af":"single","wb":"daylight","wbGains":[2.0,1,1,1.6]}
    // iso と exposure は 2 つそろったときだけ手動にする（片方だけ手で決めるときは、ページがもう片方を計算して渡す）
    void setManual(String json) {
        if (bg == null) return;
        bg.post(() -> {
            try {
                JSONObject o = new JSONObject(json);
                manIso = o.isNull("iso") ? null : o.optInt("iso");
                manExp = o.isNull("exposure") ? null : Math.round(o.optDouble("exposure") * 1e9);
                manFocus = o.isNull("focus") ? null : (float) o.optDouble("focus");
                afMode = o.optString("af", "continuous");
                wbMode = o.optString("wb", "auto");
                JSONArray g = o.optJSONArray("wbGains");
                wbGains = g == null || g.length() < 4 ? null
                        : new float[]{(float) g.getDouble(0), (float) g.getDouble(1), (float) g.getDouble(2), (float) g.getDouble(3)};
                if (preview == null) return;
                applyManual(preview);
                repeat();
            } catch (Exception e) {
                Log.w(TAG, "manual", e);
            }
        });
    }

    private void applyManual(CaptureRequest.Builder b) {
        if (manualSensor && manIso != null && manExp != null) {
            b.set(CaptureRequest.CONTROL_AE_MODE, CameraMetadata.CONTROL_AE_MODE_OFF);
            b.set(CaptureRequest.SENSOR_SENSITIVITY, manIso);
            b.set(CaptureRequest.SENSOR_EXPOSURE_TIME, manExp);
            b.set(CaptureRequest.SENSOR_FRAME_DURATION, Math.max(manExp, 33_333_333L));
        } else {
            b.set(CaptureRequest.CONTROL_AE_MODE, CameraMetadata.CONTROL_AE_MODE_ON);
            b.set(CaptureRequest.CONTROL_AE_EXPOSURE_COMPENSATION, evIndex);
        }
        if (manFocus != null && manualSensor) {
            b.set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_OFF);
            b.set(CaptureRequest.LENS_FOCUS_DISTANCE, manFocus);
        } else if ("single".equals(afMode)) {
            b.set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_AUTO);
        } else if (afContinuous) {
            b.set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
        }
        if (wbGains != null && manualPost) {
            b.set(CaptureRequest.CONTROL_AWB_MODE, CameraMetadata.CONTROL_AWB_MODE_OFF);
            b.set(CaptureRequest.COLOR_CORRECTION_MODE, CameraMetadata.COLOR_CORRECTION_MODE_TRANSFORM_MATRIX);
            b.set(CaptureRequest.COLOR_CORRECTION_GAINS, new RggbChannelVector(wbGains[0], wbGains[1], wbGains[2], wbGains[3]));
        } else {
            int m;
            switch (wbMode) {
                case "daylight": m = CameraMetadata.CONTROL_AWB_MODE_DAYLIGHT; break;
                case "cloudy": m = CameraMetadata.CONTROL_AWB_MODE_CLOUDY_DAYLIGHT; break;
                case "shade": m = CameraMetadata.CONTROL_AWB_MODE_SHADE; break;
                case "incandescent": m = CameraMetadata.CONTROL_AWB_MODE_INCANDESCENT; break;
                case "fluorescent": m = CameraMetadata.CONTROL_AWB_MODE_FLUORESCENT; break;
                case "twilight": m = CameraMetadata.CONTROL_AWB_MODE_TWILIGHT; break;
                default: m = CameraMetadata.CONTROL_AWB_MODE_AUTO;
            }
            b.set(CaptureRequest.CONTROL_AWB_MODE, m);
        }
    }

    // ---- 撮る ----
    void capture(boolean withSound) {
        sound = withSound;
        if (bg == null) return;
        bg.post(() -> {
            if (session == null || device == null) {
                emitCaptured(false, "カメラが開いていません", null);
                return;
            }
            if (rawReader == null) {
                emitCaptured(false, "この端末のこのカメラは、ほかのアプリに RAW を渡しません", null);
                return;
            }
            try {
                CaptureRequest.Builder b = device.createCaptureRequest(CameraDevice.TEMPLATE_STILL_CAPTURE);
                b.addTarget(rawReader.getSurface());
                b.addTarget(previewSurface);
                b.set(CaptureRequest.CONTROL_MODE, CameraMetadata.CONTROL_MODE_AUTO);
                b.set(CaptureRequest.CONTROL_AE_LOCK, locked);
                applyZoom(b);
                if (preview.get(CaptureRequest.CONTROL_AE_REGIONS) != null) b.set(CaptureRequest.CONTROL_AE_REGIONS, preview.get(CaptureRequest.CONTROL_AE_REGIONS));
                Integer afMode = preview.get(CaptureRequest.CONTROL_AF_MODE);
                if (afMode != null) b.set(CaptureRequest.CONTROL_AF_MODE, afMode);
                if (presetSrgb) {
                    b.set(CaptureRequest.TONEMAP_MODE, CameraMetadata.TONEMAP_MODE_PRESET_CURVE);
                    b.set(CaptureRequest.TONEMAP_PRESET_CURVE, CameraMetadata.TONEMAP_PRESET_CURVE_SRGB);
                }
                if (shadingMap) b.set(CaptureRequest.STATISTICS_LENS_SHADING_MAP_MODE, CameraMetadata.STATISTICS_LENS_SHADING_MAP_MODE_ON);
                applyManual(b);
                if (manFocus == null && afMode.equals("continuous") && afMode != null && afContinuous) b.set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
                session.capture(b.build(), new CameraCaptureSession.CaptureCallback() {
                    @Override
                    public void onCaptureStarted(CameraCaptureSession s, CaptureRequest r, long ts, long frame) {
                        if (sound) shutter.play(MediaActionSound.SHUTTER_CLICK);
                    }

                    @Override
                    public void onCaptureCompleted(CameraCaptureSession s, CaptureRequest r, TotalCaptureResult res) {
                        Long ts = res.get(CaptureResult.SENSOR_TIMESTAMP);
                        if (ts == null) return;
                        synchronized (images) {
                            results.put(ts, res);
                        }
                        tryWrite(ts);
                    }

                    @Override
                    public void onCaptureFailed(CameraCaptureSession s, CaptureRequest r, android.hardware.camera2.CaptureFailure f) {
                        emitCaptured(false, "撮れませんでした（" + f.getReason() + "）", null);
                    }
                }, bg);
            } catch (Exception e) {
                Log.w(TAG, "capture", e);
                emitCaptured(false, "撮れませんでした（" + e.getMessage() + "）", null);
            }
        });
    }

    // RAW の画と撮影の結果がそろったら、DNG にして保存する
    private void tryWrite(long ts) {
        Image img;
        TotalCaptureResult res;
        synchronized (images) {
            img = images.get(ts);
            res = results.get(ts);
            if (img == null || res == null) return;
            images.remove(ts);
            results.remove(ts);
        }
        // フラッシュをたいた 1 枚には、撮り方のメモが付いている
        final String[] role = roles.remove(ts);
        ContentResolver cr = ctx.getContentResolver();
        String name = role == null ? "SG_" + new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(new Date()) + ".dng"
                : role[1] + ".dng";
        long taken = System.currentTimeMillis();
        Uri uri = null;
        try (DngCreator dng = new DngCreator(chars, res)) {
            dng.setOrientation(exifOrientation());
            dng.setDescription(role == null ? "Sunglasses" : "Sunglasses utsurun " + role[0] + " " + role[2] + " flash=" + res.get(CaptureResult.FLASH_STATE));
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            v.put(MediaStore.MediaColumns.MIME_TYPE, "image/x-adobe-dng");
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DCIM + "/Sunglasses");
            v.put(MediaStore.MediaColumns.DATE_TAKEN, taken);
            v.put(MediaStore.MediaColumns.IS_PENDING, 1);
            uri = cr.insert(MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), v);
            if (uri == null) throw new IllegalStateException("保存先を作れませんでした");
            try (OutputStream os = cr.openOutputStream(uri)) {
                dng.writeImage(os, img);
            }
            ContentValues done = new ContentValues();
            done.put(MediaStore.MediaColumns.IS_PENDING, 0);
            cr.update(uri, done, null, null);
            long modified = taken / 1000, size = -1;
            try (Cursor c = cr.query(uri, new String[]{MediaStore.MediaColumns.DATE_MODIFIED, MediaStore.MediaColumns.SIZE}, null, null, null)) {
                if (c != null && c.moveToFirst()) {
                    modified = c.getLong(0);
                    size = c.getLong(1);
                }
            } catch (Exception ignored) {
                // 読めなければ撮った時刻
            }
            JSONObject item = new JSONObject();
            item.put("id", Long.parseLong(uri.getLastPathSegment()));
            item.put("volume", MediaStore.VOLUME_EXTERNAL_PRIMARY);
            item.put("name", name);
            item.put("dateTaken", taken);
            item.put("dateModified", modified);
            item.put("size", size);
            item.put("width", img.getWidth());
            item.put("height", img.getHeight());
            item.put("folder", "DCIM/Sunglasses/");
            item.put("mime", "image/x-adobe-dng");
            item.put("uri", uri.toString());
            if (role == null) emitCaptured(true, null, item);
            else flashWritten(item, null);
        } catch (Exception e) {
            Log.w(TAG, "write", e);
            if (uri != null) {
                try {
                    cr.delete(uri, null, null);
                } catch (Exception ignored) {
                    // 消せなくても続ける
                }
            }
            if (role == null) emitCaptured(false, "保存できませんでした（" + e.getMessage() + "）", null);
            else flashWritten(null, "保存できませんでした（" + e.getMessage() + "）");
        } finally {
            img.close();
        }
    }

    // ---- フラッシュをたいて撮る（版 6。どのカメラ・ルックでも同じ）----
    // 明るさが自動の時: カメラ本来のフラッシュの発光で撮る。予備の発光で端末に明るさを決めさせ（precapture）、ON_ALWAYS_FLASH で 1 枚撮る。
    //   懐中電灯の光らせ方（TORCH）より強く光るので、手前が明るく、奥が暗く落ちる。
    // 明るさを手で決めている時: その値のまま、発光だけ足す（FLASH_MODE_SINGLE）。
    // 本来の発光を選べないカメラ: ライトをつけたまま、自動の明るさが落ち着くのを待って撮る。
    // ライトが無いカメラは、ふつうに 1 枚撮る
    void captureFlash(boolean withSound) {
        captureFlash(withSound, false);
    }

    // once（版 7。写ルンですの光り方）: 予備の発光をせず、決めた明るさで 1 回だけ光らせて撮る。
    //   本物の写ルンですと同じで、明るさは測らない（近い物は白く飛び、遠い物は暗く落ちる）。
    //   手で明るさを決められないカメラでは、ふつうのフラッシュ（予備の発光つき）で撮る
    void captureFlash(boolean withSound, final boolean once) {
        if (bg == null) return;
        bg.post(() -> {
            final boolean manual = manualSensor && manIso != null && manExp != null;
            if (session == null || device == null || rawReader == null || preview == null || !hasFlash || (!manual && !strobe && !manualSensor)) {
                capture(withSound);
                return;
            }
            if (flashBusy) return;
            sound = withSound;
            flashBusy = true;
            final double ev = sceneEv(lastPreview);
            final long t0 = System.currentTimeMillis();
            try {
                if (manual) shootStrobe(true, ev, 0, 0, false);
                else if (once && manualSensor) shootOnce(ev);
                else if (strobe) precapture(ev, t0);
                else torchThenShoot(ev, t0);
                // 何かで止まった時は、次に撮れるように戻す
                bg.postDelayed(() -> {
                    if (flashBusy && System.currentTimeMillis() - t0 >= 7900) {
                        restorePreview();
                        flashBusy = false;
                    }
                }, 8000);
            } catch (Exception e) {
                flashFailed(e);
            }
        });
    }

    private void flashFailed(Exception e) {
        Log.w(TAG, "flash", e);
        restorePreview();
        flashBusy = false;
        emitCaptured(false, "撮れませんでした（" + e.getMessage() + "）", null);
    }

    // 予備の発光で、端末にフラッシュありの明るさを決めさせる。決まったら（長くて 2.5 秒）本番を撮る
    private void precapture(final double ev, final long t0) throws CameraAccessException {
        final boolean[] fired = {false}, seen = {false};
        final int[] frames = {0};
        CameraCaptureSession.CaptureCallback cb = new CameraCaptureSession.CaptureCallback() {
            @Override
            public void onCaptureCompleted(CameraCaptureSession s, CaptureRequest r, TotalCaptureResult res) {
                if (fired[0]) return;
                Integer m = r.get(CaptureRequest.CONTROL_AE_MODE);
                if (m == null || m != CameraMetadata.CONTROL_AE_MODE_ON_ALWAYS_FLASH) return; // 切り替える前に出した画
                frames[0]++;
                Integer ae = res.get(CaptureResult.CONTROL_AE_STATE);
                long dt = System.currentTimeMillis() - t0;
                if (ae != null && ae == CameraMetadata.CONTROL_AE_STATE_PRECAPTURE) seen[0] = true;
                boolean steady = ae == null || ae == CameraMetadata.CONTROL_AE_STATE_CONVERGED || ae == CameraMetadata.CONTROL_AE_STATE_FLASH_REQUIRED
                        || ae == CameraMetadata.CONTROL_AE_STATE_LOCKED;
                // 予備の発光が始まって終わった時か、始まった知らせが無いまま 0.6 秒たって落ち着いている時
                if ((steady && frames[0] >= 2 && (seen[0] || dt >= 600)) || dt >= 2500) {
                    fired[0] = true;
                    shootStrobe(false, ev, frames[0], dt, seen[0]);
                }
            }
        };
        preview.set(CaptureRequest.CONTROL_AE_MODE, CameraMetadata.CONTROL_AE_MODE_ON_ALWAYS_FLASH);
        session.setRepeatingRequest(preview.build(), cb, bg);
        preview.set(CaptureRequest.CONTROL_AE_PRECAPTURE_TRIGGER, CameraMetadata.CONTROL_AE_PRECAPTURE_TRIGGER_START);
        session.capture(preview.build(), cb, bg);
        preview.set(CaptureRequest.CONTROL_AE_PRECAPTURE_TRIGGER, CameraMetadata.CONTROL_AE_PRECAPTURE_TRIGGER_IDLE);
        // 画が来ない時の逃げ道
        bg.postDelayed(() -> {
            if (!fired[0] && flashBusy) {
                fired[0] = true;
                shootStrobe(false, ev, frames[0], System.currentTimeMillis() - t0, seen[0]);
            }
        }, 3200);
    }

    // 本来の発光で 1 枚撮る。manual: 明るさを手で決めている（その値のまま、発光だけ足す）
    private void shootStrobe(boolean manual, double ev, int waited, long waitedMs, boolean pre) {
        try {
            CaptureRequest.Builder b = device.createCaptureRequest(CameraDevice.TEMPLATE_STILL_CAPTURE);
            b.addTarget(rawReader.getSurface());
            b.addTarget(previewSurface);
            b.set(CaptureRequest.CONTROL_MODE, CameraMetadata.CONTROL_MODE_AUTO);
            applyZoom(b);
            if (preview.get(CaptureRequest.CONTROL_AE_REGIONS) != null) b.set(CaptureRequest.CONTROL_AE_REGIONS, preview.get(CaptureRequest.CONTROL_AE_REGIONS));
            if (presetSrgb) {
                b.set(CaptureRequest.TONEMAP_MODE, CameraMetadata.TONEMAP_MODE_PRESET_CURVE);
                b.set(CaptureRequest.TONEMAP_PRESET_CURVE, CameraMetadata.TONEMAP_PRESET_CURVE_SRGB);
            }
            if (shadingMap) b.set(CaptureRequest.STATISTICS_LENS_SHADING_MAP_MODE, CameraMetadata.STATISTICS_LENS_SHADING_MAP_MODE_ON);
            applyManual(b);
            if (manual) b.set(CaptureRequest.FLASH_MODE, CameraMetadata.FLASH_MODE_SINGLE);
            else b.set(CaptureRequest.CONTROL_AE_MODE, CameraMetadata.CONTROL_AE_MODE_ON_ALWAYS_FLASH);
            final String base = "SG_" + new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(new Date());
            b.setTag(new String[]{"F", base, String.format(Locale.US, "ev=%.1f mode=%s pre=%d wait=%d/%dms", ev, manual ? "single" : "strobe", pre ? 1 : 0, waited, waitedMs)});
            session.capture(b.build(), flashCallback, bg);
        } catch (Exception e) {
            flashFailed(e);
        }
    }

    // 予備の発光なしで、決めた明るさのまま 1 回だけ光らせて撮る（写ルンですの光り方）。
    // 明るさ（感度 × シャッター）は ONCE_ISO・ONCE_EXPOSURE の決め打ち。スマホのライトで 1m くらいの物がちょうどよく写る量。
    // ピントが 1m より近い時だけ、近さの分を下げる（ONCE_NEAR_POWER）。ピントが合っていない時も下げる（ONCE_NEAR_MIN_UNSURE まで）。
    // 周りが明るい時は、周りの光だけで白く飛ばないように、撮る画面の自動の明るさの 0.7 倍までに抑える
    private void shootOnce(double ev) {
        try {
            Range<Integer> ir = chars.get(CameraCharacteristics.SENSOR_INFO_SENSITIVITY_RANGE);
            Range<Long> tr = chars.get(CameraCharacteristics.SENSOR_INFO_EXPOSURE_TIME_RANGE);
            int isoMin = ir == null ? 50 : ir.getLower(), isoMax = ir == null ? 3200 : ir.getUpper();
            double amount = (double) ONCE_ISO * ONCE_EXPOSURE; // 感度 × シャッター（ナノ秒）
            // ピントの距離（ジオプター = 1 ÷ メートル）が 1m より近い時は、近さの分だけ下げる
            Float fd = lastPreview == null ? null : lastPreview.get(CaptureResult.LENS_FOCUS_DISTANCE);
            Integer afs = lastPreview == null ? null : lastPreview.get(CaptureResult.CONTROL_AF_STATE);
            Integer cal = chars.get(CameraCharacteristics.LENS_INFO_FOCUS_DISTANCE_CALIBRATION);
            boolean focused = manFocus != null || (afs != null && (afs == CameraMetadata.CONTROL_AF_STATE_PASSIVE_FOCUSED || afs == CameraMetadata.CONTROL_AF_STATE_FOCUSED_LOCKED));
            boolean inMeters = cal != null && cal != CameraMetadata.LENS_INFO_FOCUS_DISTANCE_CALIBRATION_UNCALIBRATED;
            double near = 1;
            if (fd != null && fd > 1f) near = Math.max(focused && inMeters ? ONCE_NEAR_MIN : ONCE_NEAR_MIN_UNSURE, Math.pow(1.0 / fd, ONCE_NEAR_POWER));
            amount *= near;
            Long et = lastPreview == null ? null : lastPreview.get(CaptureResult.SENSOR_EXPOSURE_TIME);
            Integer iso = lastPreview == null ? null : lastPreview.get(CaptureResult.SENSOR_SENSITIVITY);
            boolean capped = false;
            if (et != null && iso != null && et > 0 && iso > 0 && 0.7 * iso * et < amount) {
                amount = 0.7 * iso * et;
                capped = true;
            }
            long t = ONCE_EXPOSURE;
            int sv = (int) Math.round(amount / t);
            if (sv > isoMax) sv = isoMax;
            if (sv < isoMin) {
                sv = isoMin;
                t = Math.round(amount / sv);
            }
            if (tr != null) t = Math.max(tr.getLower(), Math.min(tr.getUpper(), t));
            final String base = "SG_" + new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(new Date());
            CaptureRequest.Builder b = device.createCaptureRequest(CameraDevice.TEMPLATE_STILL_CAPTURE);
            b.addTarget(rawReader.getSurface());
            b.addTarget(previewSurface);
            b.set(CaptureRequest.CONTROL_MODE, CameraMetadata.CONTROL_MODE_AUTO);
            applyZoom(b);
            if (presetSrgb) {
                b.set(CaptureRequest.TONEMAP_MODE, CameraMetadata.TONEMAP_MODE_PRESET_CURVE);
                b.set(CaptureRequest.TONEMAP_PRESET_CURVE, CameraMetadata.TONEMAP_PRESET_CURVE_SRGB);
            }
            if (shadingMap) b.set(CaptureRequest.STATISTICS_LENS_SHADING_MAP_MODE, CameraMetadata.STATISTICS_LENS_SHADING_MAP_MODE_ON);
            applyManual(b);
            b.set(CaptureRequest.CONTROL_AE_MODE, CameraMetadata.CONTROL_AE_MODE_OFF);
            b.set(CaptureRequest.SENSOR_SENSITIVITY, sv);
            b.set(CaptureRequest.SENSOR_EXPOSURE_TIME, t);
            b.set(CaptureRequest.SENSOR_FRAME_DURATION, Math.max(t, 33_333_333L));
            b.set(CaptureRequest.FLASH_MODE, CameraMetadata.FLASH_MODE_SINGLE);
            b.setTag(new String[]{"F", base, String.format(Locale.US, "ev=%.1f mode=once set=%d,%.5f capped=%d near=%.3f fd=%.2f af=%d cal=%d", ev, sv, t / 1e9, capped ? 1 : 0, near, fd == null ? -1f : fd, afs == null ? -1 : afs, cal == null ? -1 : cal)});
            session.capture(b.build(), flashCallback, bg);
        } catch (Exception e) {
            flashFailed(e);
        }
    }

    // フラッシュをたいた 1 枚の受け取り。撮り終えたら、撮る画面を元に戻す
    private final CameraCaptureSession.CaptureCallback flashCallback = new CameraCaptureSession.CaptureCallback() {
        @Override
        public void onCaptureStarted(CameraCaptureSession s, CaptureRequest r, long ts, long frame) {
            if (sound) shutter.play(MediaActionSound.SHUTTER_CLICK);
        }

        @Override
        public void onCaptureCompleted(CameraCaptureSession s, CaptureRequest r, TotalCaptureResult res) {
            restorePreview();
            Long ts = res.get(CaptureResult.SENSOR_TIMESTAMP);
            Object tag = r.getTag();
            if (ts == null || !(tag instanceof String[])) {
                flashWritten(null, "撮れませんでした");
                return;
            }
            synchronized (images) {
                results.put(ts, res);
                roles.put(ts, (String[]) tag);
            }
            tryWrite(ts);
        }

        @Override
        public void onCaptureFailed(CameraCaptureSession s, CaptureRequest r, android.hardware.camera2.CaptureFailure f) {
            restorePreview();
            flashWritten(null, "撮れませんでした（" + f.getReason() + "）");
        }
    };

    // 本来の発光を選べないカメラ用: ライトをつけて、自動の明るさが落ち着くのを待つ（長くて 1 秒）
    private void torchThenShoot(final double ev, final long t0) throws CameraAccessException {
        final int[] frames = {0};
        final boolean[] fired = {false};
        setTorch(preview, true);
        session.setRepeatingRequest(preview.build(), new CameraCaptureSession.CaptureCallback() {
            @Override
            public void onCaptureCompleted(CameraCaptureSession s, CaptureRequest r, TotalCaptureResult res) {
                if (fired[0]) return;
                Integer fm = r.get(CaptureRequest.FLASH_MODE);
                if (fm == null || fm != CameraMetadata.FLASH_MODE_TORCH) return; // ライトをつける前に出した画
                frames[0]++;
                Integer fs = res.get(CaptureResult.FLASH_STATE);
                Integer ae = res.get(CaptureResult.CONTROL_AE_STATE);
                boolean lit = fs == null || fs == CameraMetadata.FLASH_STATE_FIRED;
                boolean steady = ae == null || ae == CameraMetadata.CONTROL_AE_STATE_CONVERGED || ae == CameraMetadata.CONTROL_AE_STATE_FLASH_REQUIRED
                        || ae == CameraMetadata.CONTROL_AE_STATE_LOCKED || ae == CameraMetadata.CONTROL_AE_STATE_INACTIVE;
                long dt = System.currentTimeMillis() - t0;
                if ((frames[0] >= 4 && lit && steady && dt >= 200) || dt >= 1000) {
                    fired[0] = true;
                    shootTorch(res, ev, frames[0], dt);
                }
            }
        }, bg);
        // 画が来ない時の逃げ道
        bg.postDelayed(() -> {
            if (!fired[0] && flashBusy) {
                fired[0] = true;
                shootTorch(lastPreview, ev, frames[0], System.currentTimeMillis() - t0);
            }
        }, 1600);
    }

    // 場面の明るさ（感度 100 の EV）。撮る画面の自動の明るさの結果から出す
    private static double sceneEv(CaptureResult res) {
        if (res == null) return Double.NaN;
        Long et = res.get(CaptureResult.SENSOR_EXPOSURE_TIME);
        Integer iso = res.get(CaptureResult.SENSOR_SENSITIVITY);
        Float ap = res.get(CaptureResult.LENS_APERTURE);
        if (et == null || iso == null || et <= 0 || iso <= 0) return Double.NaN;
        double n = ap == null || ap <= 0 ? 1.8 : ap;
        return Math.log(n * n / (et / 1e9) * 100.0 / iso) / Math.log(2);
    }

    private void setTorch(CaptureRequest.Builder b, boolean on) {
        b.set(CaptureRequest.FLASH_MODE, on ? CameraMetadata.FLASH_MODE_TORCH : CameraMetadata.FLASH_MODE_OFF);
        // 強さを選べる端末（Android 15 から）は、いちばん強い段で光らせる
        if (on && torchMax > 1 && android.os.Build.VERSION.SDK_INT >= 35) b.set(CaptureRequest.FLASH_STRENGTH_LEVEL, torchMax);
    }

    // 撮る画面を、フラッシュの前の設定（ライトなし・元の明るさの決め方）に戻す
    private void restorePreview() {
        try {
            if (preview == null || session == null) return;
            setTorch(preview, false);
            applyManual(preview);
            if (strobe) {
                // 予備の発光で止まった明るさの自動を、動く状態に戻す
                preview.set(CaptureRequest.CONTROL_AE_PRECAPTURE_TRIGGER, CameraMetadata.CONTROL_AE_PRECAPTURE_TRIGGER_CANCEL);
                session.capture(preview.build(), null, bg);
                preview.set(CaptureRequest.CONTROL_AE_PRECAPTURE_TRIGGER, CameraMetadata.CONTROL_AE_PRECAPTURE_TRIGGER_IDLE);
            }
            repeat();
        } catch (Exception e) {
            Log.w(TAG, "restore", e);
        }
    }

    // ライトをつけたまま 1 枚撮る。lit: ライトをつけて明るさが落ち着いた時の、撮る画面の結果。その明るさとピントのまま、手動の設定で撮る
    private void shootTorch(CaptureResult lit, double ev, int waited, long waitedMs) {
        try {
            Long et = lit == null ? null : lit.get(CaptureResult.SENSOR_EXPOSURE_TIME);
            Integer iso = lit == null ? null : lit.get(CaptureResult.SENSOR_SENSITIVITY);
            if (et == null || iso == null || et <= 0 || iso <= 0) throw new IllegalStateException("明るさを読めませんでした");
            Range<Integer> ir = chars.get(CameraCharacteristics.SENSOR_INFO_SENSITIVITY_RANGE);
            Range<Long> tr = chars.get(CameraCharacteristics.SENSOR_INFO_EXPOSURE_TIME_RANGE);
            int isoMin = ir == null ? 50 : ir.getLower(), isoMax = ir == null ? 3200 : ir.getUpper();
            long t = et;
            int sv = Math.max(isoMin, Math.min(isoMax, iso));
            while (t > FLASH_MAX_EXPOSURE && sv * 2 <= isoMax) {
                t /= 2;
                sv *= 2;
            }
            t = Math.min(t, FLASH_MAX_EXPOSURE);
            if (tr != null) t = Math.max(tr.getLower(), Math.min(tr.getUpper(), t));
            final Float focus = lit.get(CaptureResult.LENS_FOCUS_DISTANCE);
            final String base = "SG_" + new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(new Date());
            CaptureRequest.Builder b = device.createCaptureRequest(CameraDevice.TEMPLATE_STILL_CAPTURE);
            b.addTarget(rawReader.getSurface());
            b.addTarget(previewSurface);
            b.set(CaptureRequest.CONTROL_MODE, CameraMetadata.CONTROL_MODE_AUTO);
            applyZoom(b);
            if (presetSrgb) {
                b.set(CaptureRequest.TONEMAP_MODE, CameraMetadata.TONEMAP_MODE_PRESET_CURVE);
                b.set(CaptureRequest.TONEMAP_PRESET_CURVE, CameraMetadata.TONEMAP_PRESET_CURVE_SRGB);
            }
            if (shadingMap) b.set(CaptureRequest.STATISTICS_LENS_SHADING_MAP_MODE, CameraMetadata.STATISTICS_LENS_SHADING_MAP_MODE_ON);
            applyManual(b);
            b.set(CaptureRequest.CONTROL_AE_MODE, CameraMetadata.CONTROL_AE_MODE_OFF);
            b.set(CaptureRequest.SENSOR_SENSITIVITY, sv);
            b.set(CaptureRequest.SENSOR_EXPOSURE_TIME, t);
            b.set(CaptureRequest.SENSOR_FRAME_DURATION, Math.max(t, 33_333_333L));
            b.set(CaptureRequest.CONTROL_AWB_LOCK, true);
            if (focus != null) {
                b.set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_OFF);
                b.set(CaptureRequest.LENS_FOCUS_DISTANCE, focus);
            }
            setTorch(b, true);
            b.setTag(new String[]{"F", base, String.format(Locale.US, "ev=%.1f mode=torch torch=%d wait=%d/%dms auto=%d,%.5f", ev, torchMax, waited, waitedMs, iso, et / 1e9)});
            session.stopRepeating(); // ライトをつけた撮る画面のコマが挟まらないようにする
            session.capture(b.build(), flashCallback, bg);
        } catch (Exception e) {
            flashFailed(e);
        }
    }

    // フラッシュをたいた 1 枚が保存できたら（できなかったら）、ページへ知らせる
    private void flashWritten(JSONObject item, String error) {
        flashBusy = false;
        if (item == null) {
            emitCaptured(false, error == null ? "撮れませんでした" : error, null);
            return;
        }
        try {
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("item", item);
            o.put("flash", true);
            events.emit("sunglasses:captured", o.toString());
        } catch (Exception ignored) {
            // 書けなければ何もしない
        }
    }

    private void emitCaptured(boolean ok, String error, JSONObject item) {
        try {
            JSONObject o = new JSONObject();
            o.put("ok", ok);
            if (error != null) o.put("error", error);
            if (item != null) o.put("item", item);
            events.emit("sunglasses:captured", o.toString());
        } catch (Exception ignored) {
            // 書けなければ何もしない
        }
    }

    // 端末の向き（0・90・180・270）とセンサーの向きから、写真の向き（EXIF の値）を決める
    private int exifOrientation() {
        Integer so = chars.get(CameraCharacteristics.SENSOR_ORIENTATION);
        int deg = ((so == null ? 90 : so) + deviceRotation) % 360;
        switch (deg) {
            case 90: return ExifInterface.ORIENTATION_ROTATE_90;
            case 180: return ExifInterface.ORIENTATION_ROTATE_180;
            case 270: return ExifInterface.ORIENTATION_ROTATE_270;
            default: return ExifInterface.ORIENTATION_NORMAL;
        }
    }

    private static Size largest(Size[] s) {
        if (s == null || s.length == 0) return null;
        List<Size> l = new ArrayList<>(Arrays.asList(s));
        Collections.sort(l, (a, b) -> Long.compare((long) b.getWidth() * b.getHeight(), (long) a.getWidth() * a.getHeight()));
        return l.get(0);
    }

    // 撮る画面の画の大きさ: RAW と同じ縦横の比で、横 1920 までのいちばん大きいもの
    private static Size previewSizeFor(Size[] s, Size raw) {
        double want = raw == null ? 4.0 / 3.0 : (double) raw.getWidth() / raw.getHeight();
        Size best = null;
        for (Size x : s) {
            if (x.getWidth() > 1920) continue;
            if (Math.abs((double) x.getWidth() / x.getHeight() - want) > 0.02) continue;
            if (best == null || x.getWidth() > best.getWidth()) best = x;
        }
        if (best == null) {
            for (Size x : s) if (x.getWidth() <= 1920 && (best == null || x.getWidth() > best.getWidth())) best = x;
        }
        return best != null ? best : s[0];
    }

    void release() {
        close();
        shutter.release();
        if (thread != null) thread.quitSafely();
        thread = null;
        bg = null;
    }
}
