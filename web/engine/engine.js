// 画の処理のまとめ役（2026-11-05）。
// RAW を読む（raw-worker.js）→ GPU に載せる → 現像（核とつまみ）→ ぼかし系の部品 → 画面か書き出しへ。
// 式と順番は、パソコンの道具（カメラアプリ/_work/scripts/look_lr.py）と同じ。大きさで効き方が変わる部品
// （テクスチャ・明瞭度・やわらかさ・粒・にじみ・白み）は、どれも「画全体の幅・高さ」に比例させるので、
// 画面で見た画と書き出した画が同じに見える。
import * as C from "./color.js";
import * as S from "./shaders.js";
import * as UT from "./utsurun.js";
import { RealLook, shotInfo, FLASH_WHITE } from "./uts-real-gl.js";
import { PaleLook, paleK1 } from "./uts-pale.js";
import * as ANO from "./uts-ano.js";

const HSL_KEYS = ["red", "orange", "yellow", "green", "aqua", "blue", "purple", "magenta"];
const GRADE_ZONES = [["shadows", 25], ["midtones", 20], ["highlights", 25], ["global", 15]];
const zone = () => ({ hue: 0, sat: 0, lum: 0 });

// つまみの初期値（0 が核のまま）
// Sun Level 100 のときの強さ（核そのものの何倍か）。67 で核そのもの
export const SUN_GAIN = 1.5;
export const SUN_CORE = Math.round(100 / SUN_GAIN);
// 2026-11-10 核ごとの強さ（looks.json の sunGain）。型のフィルム（Aftersun Blue など）は 1 で、100 が型の画そのもの
// （お手本のコマに合わせて作ったので、1.5 倍に伸ばすと濃くなりすぎ、色の付いた所で色が反対に転ぶため）。書いていない核は SUN_GAIN
export const sunGainOf = (core) => (core && core.sunGain) || SUN_GAIN;
export const sunCoreOf = (core) => Math.round(100 / sunGainOf(core));
// 2026-11-10 シネマ: Sun Level のつまみは「Aftersun をどれだけ足すか」になる（looks.json の sunInto が足す先の核）。
// はじめの値は核ごと（sunDefault。シネマは 0＝シネマそのまま、ほかの核は 100＝核そのまま）
export const sunDefaultOf = (core) => (core && core.sunDefault !== undefined ? core.sunDefault : 100);
export const isSunMix = (core) => !!(core && core.sunInto);

// 2026-11-13 ルックの形を「Cinema のオン・オフ」と「足す Aftersun（なし／Aftersun／Blue／Aqua）とその強さ」に分けた（本人の案）。
// 保存する値は前と同じ core・sunLevel に、足す Aftersun の種類 sun を足しただけ（前に直した写真がそのまま開ける）:
//   Cinema オン   … core "cinema"、sun = 足す Aftersun の核、sunLevel = 足す量（0 でなし）
//   Cinema オフ   … core = Aftersun の核（sunLevel = 強さ）。どちらもなし（素の画）は core "none"
// looks.json の Cinema の sunInto は { 足す Aftersun の核: Cinema の明暗でその色にした核 }
export const SUN_CORES = ["aftersun3", "deepblue", "aqua"];
// 2026-11-19 単独のルック（Warm）。明暗も露出も自分で持つので、Cinema と一緒には使わない
// （選ぶと Cinema はオフ。Cinema をオンにすると外れる）。一覧では Aftersun の並びの後ろに出す。Sun Level は 0 で素の画、100 で核そのまま
// 2026-12-25 C200（Fujicolor C200 の写り）を足した
export const SOLO_CORES = ["warm", "c200"];
export const NONE_CORE = "none";
export const sunIntoOf = (core, sun) => {
  const m = core && core.sunInto;
  return !m ? null : typeof m === "string" ? m : m[sun] || m[SUN_CORES[0]];
};
// 値 → 画面で使う形 { cinema: Cinema がオンか, sun: 足している Aftersun の核（なしは null）, level: その強さ }
// 写ルンですの現像（core が utsurun）は film: true。Cinema も Aftersun も通さない
export function lookState(p) {
  if (p.core === UT.UTSURUN_CORE) return { cinema: false, sun: null, level: 0, film: true };
  if (p.core === "cinema") {
    const level = p.sunLevel ?? 0;
    return { cinema: true, sun: level > 0 ? (SUN_CORES.includes(p.sun) ? p.sun : SUN_CORES[0]) : null, level };
  }
  if (!p.core || p.core === NONE_CORE) return { cinema: false, sun: null, level: 0 };
  return { cinema: false, sun: p.core, level: p.sunLevel ?? 100 };
}
// 画面で選んだ形 → 値。Cinema に足せるのは SUN_CORES だけ（前のルックを選んだまま Cinema をオンにしたら Aftersun にする）
export function lookParams(cinema, sun, level) {
  if (SOLO_CORES.includes(sun)) return { core: sun, sun: null, sunLevel: level }; // 単独のルックは Cinema を通さない
  if (cinema) return sun ? { core: "cinema", sun: SUN_CORES.includes(sun) ? sun : SUN_CORES[0], sunLevel: level } : { core: "cinema", sun: null, sunLevel: 0 };
  return sun ? { core: sun, sun: null, sunLevel: level } : { core: NONE_CORE, sun: null, sunLevel: 0 };
}

// 2026-11-13 粒子・ハレーション・白み・やわらかさのつまみの効かせ方。前は「核の量 ×（1 ＋ つまみ）」だけで、
// 核の量が 0 のルック（Cinema の白み・粒）ではつまみが効かず、量の小さいルック（新しい Aftersun の白み 0.2）では最大でも弱かった
// （本人「白をいじっても全然変わらない」）。下げる側は今までどおり掛け算（−100 で 0）。上げる側は、核の量と目安の量
// （KNOB_REF。looks.json の knobRef で核ごとに変えられる）の大きいほうを 100 あたりに足す。核の量が目安以上のルックは前と同じ動き
// bloomFrom は、つまみで足した白みがかかり始める明るさ（0〜1。shaders.js の FS_BLOOM_SRC）
// 素の画（ルックなし）に入れるノイズ消しの量（つまみと同じ 0〜100）。2026-11-15
export const NEUTRAL_NR = { colorNoise: 60, noise: 15 };
// 2026-11-15 粒・にじみ・やわらかさの目安を上げた（端まで上げても変わらない、を無くす）。白みは逆に強すぎたので、足す分を BLOOM_ADD 倍にする
export const KNOB_REF = { grain: 15, halation: 1.0, bloom: 1, soften: 2.0, bloomFrom: 0.55 };
export const BLOOM_ADD = 0.6;
export const knobAmount = (base, ref, k) => Math.max(0, k <= 0 ? base * (1 + k / 100) : base + Math.max(base, ref) * (k / 100));

// 2026-11-10 明るさの段ごとの粒の量（looks.json の grainCurve）。[[明るさ 0〜1, 倍率], …] の結び目を、
// 結び目の間は直線でつなぎ、両端の外は端の値のまま。シェーダーには明るさ 0〜1 を 32 等分した 33 点の表で渡す。
// 書いていない核は今までの式 clamp(1.15 − l^1.5, 0.2, 1)（暗いほど強く、明るい所にも 0.2 残る）。
// Aftersun の粒は中間で一定、明るい所と真っ暗な所で消えるので（調査12 の E の 4-1）、核ごとに形を持てるようにした
// 2026-11-21 ピクセルアートのつまみ（1〜100）→ 画の短い辺に並ぶマスの数（360〜24）
export function pixelCells(v) {
  return Math.round(360 * Math.pow(24 / 360, C.clamp(v, 0, 100) / 100));
}
export const GRAIN_LUT_N = 33;
export function grainCurveTable(knots) {
  const t = new Float32Array(GRAIN_LUT_N);
  for (let i = 0; i < GRAIN_LUT_N; i++) {
    const l = i / (GRAIN_LUT_N - 1);
    if (!knots || !knots.length) {
      t[i] = C.clamp(1.15 - Math.pow(l, 1.5), 0.2, 1);
      continue;
    }
    const last = knots.length - 1;
    if (l <= knots[0][0]) t[i] = knots[0][1];
    else if (l >= knots[last][0]) t[i] = knots[last][1];
    else {
      let j = 0;
      while (knots[j + 1][0] < l) j++;
      const [x0, y0] = knots[j], [x1, y1] = knots[j + 1];
      t[i] = x1 > x0 ? y0 + ((y1 - y0) * (l - x0)) / (x1 - x0) : y1;
    }
  }
  return t;
}

export function defaultParams() {
  return {
    core: "aftersun", sunLevel: 100, sun: null,
    exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0,
    curve: { rgb: null, r: null, g: null, b: null },
    param: { shadows: 0, darks: 0, lights: 0, highlights: 0 },
    temp: 0, tint: 0, vibrance: 0, saturation: 0,
    hsl: { hue: new Array(8).fill(0), sat: new Array(8).fill(0), lum: new Array(8).fill(0) },
    grading: { shadows: zone(), midtones: zone(), highlights: zone(), global: zone(), balance: 0 },
    texture: 0, clarity: 0, dehaze: 0, vignette: 0,
    grain: 0, grainSize: 0, halation: 0, bloom: 0, soften: 0,
    pixelLine: 100, // マスの線（0〜200。100 = GTA6 のお手本と同じ濃さ。ドットの大きさが 0 の時は何もしない）
    pixel: 0, gameColor: 0, // 2026-11-21 ピクセルアート（ドットの大きさ。0 で無し）とゲームの色味（0〜200）
    sharpen: 0, noise: 0, colorNoise: 0,
    bw: false,
    bokeh: 0, focus: null, // 2026-12-04 レンズのぼけ（0 で無し〜100）と、ピントを合わせる所（元の画の上の位置 { x, y }、0〜1。無ければ真ん中）
    flash: false, // フラッシュをたいて撮った写真か（写ルンですの現像で、白と明るさの決め方が変わる）
    crop: { cx: 0.5, cy: 0.5, w: 1, h: 1, angle: 0 },
  };
}
export { HSL_KEYS };

const I3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const BOKEH_K = 1.0; // ぼけの強さ 100 で、距離の地図の差（0〜1）がおよそ 0.45 あれば、いちばん大きいぼけ（長い辺の 2.8%）になる
function mul33(a, b) {
  const o = new Array(9);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  return o;
}

export class Engine {
  static async create(canvas, opts = {}) {
    const e = new Engine(canvas, opts);
    await e._init();
    return e;
  }

  constructor(canvas, { looksBase } = {}) {
    this.canvas = canvas;
    this.looksBase = looksBase || new URL("../looks/", import.meta.url).href;
    this.params = defaultParams();
    this.view = { zoom: 1, cx: 0.5, cy: 0.5 };
    this.compare = false;
    this.clip = false;
    this.image = null;
    this.evCache = {};
    this.seed = 1;
    this.pool = new Map();
    this.noiseCache = null;
    this.curveKey = "";
    this.onRendered = null;
    this._raf = 0;
  }

  async _init() {
    const gl = this.canvas.getContext("webgl2", {
      antialias: false, alpha: false, depth: false, stencil: false, premultipliedAlpha: false,
      preserveDrawingBuffer: false, powerPreference: "high-performance",
    });
    if (!gl) throw new Error("この端末では、画の処理（WebGL2）が使えません。");
    this.gl = gl;
    if (!gl.getExtension("EXT_color_buffer_float")) throw new Error("この端末では、細かい色の計算（浮動小数点の画）が使えません。");
    gl.getExtension("OES_texture_float_linear");
    this.vao = gl.createVertexArray();
    const fs = {
      raw2f: S.FS_RAW2F, raw2fOver: S.FS_RAW2F_OVER, jpeg2f: S.FS_JPEG2F, develop: S.FS_DEVELOP, blur: S.FS_BLUR, copy: S.FS_COPY, nr: S.FS_NR,
      texture: S.FS_TEXTURE, clarity: S.FS_CLARITY, sharpen: S.FS_SHARPEN, noise: S.FS_NOISE, finish: S.FS_FINISH,
      halSrc: S.FS_HAL_SRC, halAdd: S.FS_HAL_ADD, bloomSrc: S.FS_BLOOM_SRC, final: S.FS_FINAL,
      bokehPre: S.FS_BOKEH_PRE, bokehTile: S.FS_BOKEH_TILE, bokehDilate: S.FS_BOKEH_DILATE, bokeh: S.FS_BOKEH, bokehMix: S.FS_BOKEH_MIX,
      utsExpose: S.FS_UTS_EXPOSE, utsNr: S.FS_UTS_NR, noise4: S.FS_NOISE4, utsFilm: S.FS_UTS_FILM, utsSharp: S.FS_UTS_SHARP,
      ...ANO.PROGRAMS, // あの頃の写り（uts-ano.js。2026-11-15 夜の版の式そのまま）
    };
    this.progs = {};
    for (const [k, src] of Object.entries(fs)) this.progs[k] = this._program(S.VS, src, k);
    await this._loadLooks();
    this.worker = null; // RAW を開く係
    this.thumbWorker = null; // 一覧の小さな画を作る係（使うときに作る）
    this.held = false; // 編集画面が使っている間は true
    this._waiting = [];
    this.jobs = new Map();
    this.jobId = 0;
    this.onWorker = (e) => {
      const j = this.jobs.get(e.data.id);
      if (!j) return;
      if (e.data.stage === "thumb") {
        if (j.onThumb) j.onThumb(e.data.thumb, e.data.flip);
        return;
      }
      this.jobs.delete(e.data.id);
      if (e.data.stage === "done") j.resolve(e.data);
      else j.reject(new Error(e.data.error));
    };
    this._spawn("worker");
  }

  // RAW を読む係を作る。係が丸ごと落ちた時は、待っている仕事を「読めませんでした」で返し、次に使う時に作り直す（待ちが終わらないのを防ぐ。2026-12-23）
  _spawn(slot) {
    const w = new Worker(new URL("./raw-worker.js", import.meta.url), { type: "module" });
    w.onmessage = this.onWorker;
    w.onerror = (e) => {
      console.warn("raw worker", e.message);
      w.terminate();
      if (this[slot] === w) this[slot] = null;
      for (const [id, j] of [...this.jobs]) if (j.w === w) (this.jobs.delete(id), j.reject(new Error("RAW を読む部品が止まりました")));
    };
    return (this[slot] = w);
  }

  // ---------- だれが使っているか（2026-12-23）----------
  // 編集画面と、撮った後の JPEG 作りは、同じエンジンを使う。編集画面が開いている間、JPEG 作りは待つ（待たないと、写真の中身が入れ替わる）
  hold(on) {
    this.held = on;
    if (!on) for (const f of this._waiting.splice(0)) f();
  }
  whenFree() {
    return this.held ? new Promise((r) => this._waiting.push(r)) : Promise.resolve();
  }

  // 一覧の小さな画: RAW を半分の大きさで読み、長い辺 size に縮めた光の量の画を返す（編集と同じ流れで核をかけるため）。
  // look = かける写り（{ core }）。写ルンですの「逆算の写り」の時だけ、明るい所の拾い直しも頼む（分からない時は頼まない）
  decodeThumb(buf, size = 384, look = null) {
    const real = look && look.core === UT.UTSURUN_CORE && UT.usesReal(), info = real ? shotInfo(buf) : null;
    const w = this.thumbWorker || this._spawn("thumbWorker"), id = ++this.jobId;
    return new Promise((resolve, reject) => {
      this.jobs.set(id, { resolve, reject, w });
      this.thumbWorker.postMessage({ id, cmd: "thumb", buf, size, recover: real ? this._recoverFor(info) : null }, [buf]);
    }).then((t) => (info ? { ...t, info } : t));
  }

  // 明るい所の拾い直しの頼み方。フラッシュをたいた写真は、フラッシュの色合わせも一緒に決める
  _recoverFor(info) {
    return info && info.flash ? { fw: FLASH_WHITE, ev: info.ev, ap0ToSrgb: this.ap0ToSrgb } : {};
  }

  // ---------- 核（色の対応表）と、決まった曲線 ----------
  async _loadLooks() {
    const gl = this.gl;
    const looks = await (await fetch(new URL("looks.json", this.looksBase))).json();
    this.targetL = looks.targetL;
    this.ap0ToAp1 = C.flat3(looks.ap0ToAp1);
    this.ap0ToSrgb = C.flat3(looks.ap0ToSrgb);
    this.srgbToAp0 = C.flat3(looks.srgbToAp0);
    this.neutralCurve = Float32Array.from(looks.neutralCurve);
    this.neutralCurveTex = this._curveTex([this.neutralCurve]);
    this.jpegToLinear = Float32Array.from(looks.jpegToLinear);
    this.jpegToLinearTex = this._curveTex([this.jpegToLinear]);
    this.cores = await Promise.all(looks.cores.map(async (c) => {
      const half = new Uint16Array(await (await fetch(new URL(c.file, this.looksBase))).arrayBuffer());
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_3D, tex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 2);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, c.size, c.size, c.size, 0, gl.RGB, gl.HALF_FLOAT, half);
      for (const [p, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
        [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_3D, p, v);
      // 2026-11-10 grainCurve がある核だけ、明るさごとの粒の表を先に作っておく（無い核は null で、今までの式のまま）
      return { ...c, tex, cpu: new C.CpuLut(c.size, c.lo, c.hi, C.halfToFloat(half)), grainLut: c.grainCurve ? grainCurveTable(c.grainCurve) : null };
    }));
    this.curvesTex = this._curveTex([0, 1, 2, 3].map(() => C.pchip([])));
  }

  coreById(id) {
    return this.cores.find((c) => c.id === id) || this.cores[0];
  }

  // Sun Level（0〜100）から、混ぜる核と重みを決める（2026-11-06 に核を3つにした）。
  // 効きは 1.5 倍（本人 11/6「100 にしたとき、今の 150 くらいの加工に」）: 100 で核の 1.5 倍、67 で核そのもの。
  // 核より強い所は、素の画から離れる向きに伸ばす（素の画の重みがマイナスになる）。色だけを伸ばし、粒や白みは核の量まで。
  // Aftersun+（id aftersun、最初の形）は、強さ 0.5 で弱めの核を挟む。ほかの核は、素の画からその核へなめらかに混ぜる
  lookFor(p) {
    // どちらもなし（Cinema オフ・Aftersun なし）: 素の画
    // 写ルンですの現像は別の流れ（_renderUtsurun）で描く。ここに来た時（比べる画など）は素の画
    if (p.core === NONE_CORE || p.core === UT.UTSURUN_CORE) return { A: this.cores[0], wA: 0, B: null, wB: 0, wN: 1 };
    const c0 = this.coreById(p.core);
    if (c0.sunInto) {
      // シネマ: 0 でシネマそのまま、100 で「シネマの明暗で、選んだ Aftersun（p.sun）の色にした核」。素の画には戻さない
      const t = C.clamp((p.sunLevel ?? sunDefaultOf(c0)) / 100, 0, 1);
      return { A: c0, wA: 1 - t, B: this.coreById(sunIntoOf(c0, p.sun)), wB: t, wN: 0 };
    }
    const s = C.clamp((p.sunLevel ?? p.strength ?? 100) / 100, 0, 1) * sunGainOf(c0);
    if (p.core !== "aftersun") return { A: this.coreById(p.core), wA: s, B: null, wB: 0, wN: 1 - s };
    const A = this.coreById("weak"), B = this.coreById("aftersun");
    if (s <= 0.5) return { A, wA: 2 * s, B, wB: 0, wN: 1 - 2 * s };
    if (s <= 1) return { A, wA: 2 - 2 * s, B, wB: 2 * s - 1, wN: 0 };
    return { A, wA: 0, B, wB: s, wN: 1 - s };
  }

  // 核ごとの値（にじみ・白み・やわらかさ・粒）を重みで混ぜる。素の画は 0（フィルムらしさも素に戻る）。
  // Sun Level で核より強くしたときも、これらは核の量で止める（色だけを伸ばす）
  _mixedCore(lk) {
    const tot = lk.wA + (lk.B ? lk.wB : 0), cap = tot > 1 ? 1 / tot : 1;
    // 2026-11-10 書いていない値は 0 として読む（colorNoise は新しい核にしか無いため）
    const raw = (k) => lk.wA * (lk.A[k] || 0) + (lk.B ? lk.wB * (lk.B[k] || 0) : 0);
    const sum = (k) => raw(k) * cap;
    const w = tot || 1, avg = (k) => raw(k) / w;
    // 2026-11-10 明るさごとの粒の表は、形なので重みの割合で混ぜる（grainSize と同じ）。
    // 混ぜる核のどれにも grainCurve が無ければ null にして、シェーダーは今までの式をそのまま使う（今の核の画を変えないため）
    let grainLut = null;
    const parts = [[lk.A, lk.wA], [lk.B, lk.B ? lk.wB : 0]].filter(([c, wt]) => c && wt > 0);
    if (parts.some(([c]) => c.grainLut)) {
      grainLut = new Float32Array(GRAIN_LUT_N);
      const old = grainCurveTable(null), wsum = parts.reduce((a, [, wt]) => a + wt, 0);
      for (const [c, wt] of parts) for (let i = 0; i < GRAIN_LUT_N; i++) grainLut[i] += ((c.grainLut || old)[i] * wt) / wsum;
    }
    // つまみを上げた時の目安の量（knobAmount）。核ごとの値（knobRef）を重みの割合で混ぜる。素の画だけの時は KNOB_REF
    const ref = {};
    for (const k of Object.keys(KNOB_REF)) ref[k] = tot > 0 ? parts.reduce((a, [c, wt]) => a + ((c.knobRef && c.knobRef[k]) ?? KNOB_REF[k]) * wt, 0) / tot : KNOB_REF[k];
    return { ref, soften: sum("soften"), grain: sum("grain"), grainSize: avg("grainSize"), halation: sum("halation"), bloom: sum("bloom"), bloomWarm: avg("bloomWarm"),
      colorNoise: sum("colorNoise"), grainLut,
      // 2026-11-10 縁だけのにじみ（halationEdge）は形なので、混ぜる核のどれかにあれば使う。無い核（今の核）は 0 で今までの式のまま
      halationEdge: parts.some(([c]) => c.halationEdge) ? 1 : 0 };
  }

  // 2026-11-11 光の色を残す行列（核に keepLight があり、写真が黄色い光のときだけ。無ければ null）
  _keepFor(core, meta) {
    return core && core.keepLight ? C.keepLightMatrix(meta && meta.light, core.keepLight, this.ap0ToSrgb, this.srgbToAp0) : null;
  }
  // 露光の自動合わせに使う小さな画。光の色を残す核には、同じ行列を掛けた写しを渡す（描く画と同じ色で測る）
  _smallFor(core, small, meta) {
    const m = this._keepFor(core, meta);
    return m ? C.applyMatrix(small, m) : small;
  }

  _lookUniforms(lk, gain, meta) {
    const B = lk.B || lk.A;
    return {
      uKeepA: (lk.wA > 0 && this._keepFor(lk.A, meta)) || I3, uKeepB: (lk.B && lk.wB > 0 && this._keepFor(lk.B, meta)) || I3,
      uLutA: { tex: lk.A.tex }, uLoA: lk.A.lo, uHiA: lk.A.hi, uNA: lk.A.size, uGainA: lk.wA > 0 ? gain(lk.A) : 1, uWA: lk.wA,
      uLutB: { tex: B.tex }, uLoB: B.lo, uHiB: B.hi, uNB: B.size, uGainB: lk.B && lk.wB > 0 ? gain(lk.B) : 1, uWB: lk.wB, uWN: lk.wN,
    };
  }

  _curveTex(rows) {
    const gl = this.gl, n = rows[0].length, data = new Float32Array(n * rows.length);
    rows.forEach((r, i) => data.set(r, i * n));
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, n, rows.length, 0, gl.RED, gl.FLOAT, data);
    for (const [p, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, p, v);
    return t;
  }

  // ---------- 写真を開く ----------
  decodeRaw(buf, { onThumb, recover = null } = {}) {
    const w = this.worker || this._spawn("worker"), id = ++this.jobId;
    return new Promise((resolve, reject) => {
      this.jobs.set(id, { resolve, reject, onThumb, w });
      w.postMessage({ id, cmd: "decode", buf, wantThumb: !!onThumb, ...(recover ? { recover } : {}) }, [buf]);
    });
  }

  // still = まだこの写真でよいか（読む間に、別の写真へ移っていたら false）。false なら、いまの写真を替えずに null を返す
  async openRaw(buf, { onThumb, core = UT.UTSURUN_CORE, still = null } = {}) {
    // 逆算の写り（UT.filmLook() が "real"）の時だけ: 撮影の記録を読み、明るい所の拾い直しも受け取る。core = かける写り（写ルンですでなければ要らない）
    const real = UT.usesReal() && core === UT.UTSURUN_CORE, info = real ? shotInfo(buf) : null;
    const d = await this.decodeRaw(buf, { onThumb, recover: real ? this._recoverFor(info) : null });
    if (still && !still()) return null;
    const gl = this.gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 2);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB16UI, d.w, d.h, 0, gl.RGB_INTEGER, gl.UNSIGNED_SHORT, d.pixels);
    for (const [p, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST]]) gl.texParameteri(gl.TEXTURE_2D, p, v);
    let ot = null;
    if (this.overTint) gl.deleteTexture(this.overTint);
    this.overTint = null;
    if (d.over && d.ow > 0 && d.oh > 0) {
      ot = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, ot);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, d.ow, d.oh, 0, gl.RED, gl.UNSIGNED_BYTE, d.over);
      for (const [p, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, p, v);
    }
    if (ot) this._makeSource(d.w, d.h, "raw2fOver", { uRaw: t, uOver: ot });
    else this._makeSource(d.w, d.h, "raw2f", { uRaw: t });
    gl.deleteTexture(t);
    if (ot) gl.deleteTexture(ot);
    if (ot && d.tint && d.tw > 0 && d.th > 0) {
      const tt = (this.overTint = gl.createTexture());
      gl.bindTexture(gl.TEXTURE_2D, tt);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, d.tw, d.th, 0, gl.RG, gl.UNSIGNED_BYTE, d.tint);
      for (const [p, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, p, v);
    }
    this._dropRec();
    if (d.rec) this.rec = this._recTex(d.rec);
    this._setImage({ kind: "raw", w: d.w, h: d.h, meta: d.meta, small: d.small, key: d.key, ...(real ? { real, info } : {}) });
    return this.image;
  }

  // JPEG（ほかのアプリから渡されたもの）。素直な現像の逆で光の量に戻してから、RAW と同じ流れに通す
  async openBitmap(bitmap, meta = {}) {
    this._dropRec();
    const gl = this.gl, t = this._uploadBitmap(bitmap);
    this._makeSource(bitmap.width, bitmap.height, "jpeg2f", { uJpeg: t, uToLinear: this.jpegToLinearTex, uSrgbToAp0: this.srgbToAp0 });
    gl.deleteTexture(t);
    const { small, key } = this._smallFromBitmap(bitmap);
    this._setImage({ kind: "jpeg", w: bitmap.width, h: bitmap.height, meta, small, key });
    return this.image;
  }

  // 明るい所を拾い直した光の画（wasm/raw.cpp の recMap・recFull）を GPU に載せる。map = カメラの 3 色、full = 3 色とも飛んだ印（無ければ null）
  _recTex(r) {
    const gl = this.gl, mk = (inner, fmt, type, data, align) => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, align);
      gl.texImage2D(gl.TEXTURE_2D, 0, inner, r.w, r.h, 0, fmt, type, data);
      for (const [p, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, p, v);
      return t;
    };
    return { map: r.map instanceof Float32Array ? mk(gl.RGB16F, gl.RGB, gl.FLOAT, r.map, 4) : mk(gl.RGB9_E5, gl.RGB, gl.UNSIGNED_INT_5_9_9_9_REV, r.map, 4), full: r.full ? mk(gl.R8, gl.RED, gl.UNSIGNED_BYTE, r.full, 1) : null, w: r.w, h: r.h, white: r.white, toAces: r.white ? r.toAces.map((v, i) => v / [r.white.gr, 1, r.white.gb][i % 3]) : r.toAces };
  }

  _dropRec() {
    if (this.rec) for (const t of [this.rec.map, this.rec.full]) if (t) this.gl.deleteTexture(t);
    this.rec = null;
  }

  _uploadBitmap(bitmap) {
    const gl = this.gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
    for (const [p, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST]]) gl.texParameteri(gl.TEXTURE_2D, p, v);
    return t;
  }

  _smallFromBitmap(bitmap) {
    const sw = 160, sh = Math.max(1, Math.round((bitmap.height * sw) / bitmap.width));
    const cv = new OffscreenCanvas(sw, sh), cx = cv.getContext("2d");
    cx.imageSmoothingQuality = "high";
    cx.drawImage(bitmap, 0, 0, sw, sh);
    const px = cx.getImageData(0, 0, sw, sh).data, small = new Float32Array(sw * sh * 3);
    let sl = 0, cnt = 0;
    for (let i = 0; i < sw * sh; i++) {
      const lin = [0, 1, 2].map((k) => C.curveAt(this.jpegToLinear, px[i * 4 + k] / 255));
      const a = C.mul3(this.srgbToAp0, lin[0], lin[1], lin[2]).map((v) => Math.max(v, 0));
      small.set(a, i * 3);
      const y = C.AP0_Y[0] * a[0] + C.AP0_Y[1] * a[1] + C.AP0_Y[2] * a[2];
      if (y > 0) {
        sl += Math.log(Math.max(y, 1e-6));
        cnt++;
      }
    }
    return { small, key: cnt ? Math.exp(sl / cnt) : 0.18 };
  }

  _makeSource(w, h, prog, uniforms) {
    const gl = this.gl;
    if (this.src) {
      gl.deleteTexture(this.src.tex);
      gl.deleteFramebuffer(this.src.fb);
    }
    const tex = gl.createTexture(), levels = Math.floor(Math.log2(Math.max(w, h))) + 1;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA16F, w, h);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    this._pass(prog, { fb, w, h }, uniforms);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.generateMipmap(gl.TEXTURE_2D);
    for (const [p, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, p, v);
    this.src = { tex, fb, w, h };
  }

  _setImage(im) {
    this.image = im;
    this.evCache = {};
    this.utsCache = null;
    this.anoCache = null;
    this._dropReal();
    this.noiseCache = null;
    if (this.depth) this.gl.deleteTexture(this.depth.tex);
    this.depth = null;
    this.bokehCache = null;
    this.seed = (Math.random() * 1e9) >>> 0;
    this.view = { zoom: 1, cx: 0.5, cy: 0.5 };
    this.requestRender();
  }

  // 露光量の自動合わせ（核ごと・素直な現像。一度求めたら覚えておく）
  autoEv(id) {
    if (!this.image) return 0;
    if (this.evCache[id] === undefined) {
      const im = this.image;
      if (id === "neutral") {
        this.evCache[id] = C.searchEv((ev) => C.medianNeutral(im.small, im.key, ev, this.ap0ToSrgb, this.neutralCurve), this.targetL);
      } else {
        const core = this.coreById(id);
        this.evCache[id] = C.coreEv(this._smallFor(core, im.small, im.meta), im.key, core, this, null, C.sceneOf(im.meta, im.key));
      }
    }
    return this.evCache[id];
  }

  // ---------- つまみ・見え方 ----------
  setParams(p) {
    this.params = p;
    this.requestRender();
  }
  setView(v) {
    this.view = { ...this.view, ...v };
    this.view.zoom = C.clamp(this.view.zoom, 1, this.maxZoom());
    this.requestRender();
  }
  setCompare(on) {
    this.compare = on;
    this.requestRender();
  }
  setClip(on) {
    this.clip = on;
    this.requestRender();
  }
  // 画面いっぱいに合わせたときの倍率から、元の大きさの 2 倍まで寄れる
  maxZoom() {
    const l = this.layout();
    return l ? Math.max(1, (2 * this._cropPx().w) / (l.VW / this.view.zoom)) : 1;
  }

  requestRender() {
    if (this._raf || !this.image) return;
    this._raf = requestAnimationFrame(() => {
      this._raf = 0;
      this._renderView();
    });
  }

  _cropPx() {
    const c = this.params.crop;
    return { w: c.w * this.src.w, h: c.h * this.src.h };
  }

  // 切り抜きの中の位置（0〜1）→ 元の画の位置（0〜1）
  _cropToSrc() {
    const c = this.params.crop, { w: cw, h: ch } = this._cropPx(), th = (c.angle * Math.PI) / 180;
    const sw = this.src.w, sh = this.src.h, cs = Math.cos(th), sn = Math.sin(th);
    const toPx = [cw, 0, -cw / 2, 0, ch, -ch / 2, 0, 0, 1];
    const rot = [cs, -sn, 0, sn, cs, 0, 0, 0, 1];
    const toSrc = [1 / sw, 0, c.cx, 0, 1 / sh, c.cy, 0, 0, 1];
    return mul33(toSrc, mul33(rot, toPx));
  }

  layout() {
    if (!this.image) return null;
    const cw = this.canvas.width, ch = this.canvas.height, { w: pw, h: ph } = this._cropPx();
    const fit = Math.min(cw / pw, ch / ph);
    const VW = Math.max(1, Math.round(pw * fit * this.view.zoom)), VH = Math.max(1, Math.round(ph * fit * this.view.zoom));
    const rw = Math.min(cw, VW), rh = Math.min(ch, VH);
    const x0 = C.clamp(Math.round(this.view.cx * VW - rw / 2), 0, VW - rw), y0 = C.clamp(Math.round(this.view.cy * VH - rh / 2), 0, VH - rh);
    return { VW, VH, x0, y0, rw, rh, dx: Math.round((cw - rw) / 2), dy: Math.round((ch - rh) / 2), fit };
  }

  _renderView() {
    const gl = this.gl, l = this.layout();
    if (!l) return;
    const zoomed = l.VW > l.rw || l.VH > l.rh;
    // 2026-11-10 白みのぼかし（σ = 長い辺の 0.0225）の 3 倍。前は 0.09 × 高さで、横長 4:3 ではこれと同じ
    const m = zoomed ? Math.min(512, Math.ceil(0.0675 * Math.max(l.VW, l.VH))) : 0;
    const bx0 = Math.max(0, l.x0 - m), by0 = Math.max(0, l.y0 - m);
    const bw = Math.min(l.VW, l.x0 + l.rw + m) - bx0, bh = Math.min(l.VH, l.y0 + l.rh + m) - by0;
    this._live = true; // 画面に描いている（書き出しではない）
    const r = this._renderRegion(l.VW, l.VH, bx0, by0, bw, bh, { compare: this.compare });
    this._live = false;
    r.reg = { VW: l.VW, VH: l.VH, x0: bx0, y0: by0, bw, bh };
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    // 画面の下が vUv.y = 0。画は 1 行目が上なので、上下を返して、余白の内側だけを出す
    const xf = [l.rw / bw, 0, (l.x0 - bx0) / bw, 0, -l.rh / bh, (l.y0 - by0 + l.rh) / bh, 0, 0, 1];
    this._final(r, { fb: null, x: l.dx, y: this.canvas.height - l.dy - l.rh, w: l.rw, h: l.rh }, xf, this.clip);
    if (this.onRendered) {
      const hist = this._histogram(r);
      this.onRendered({ layout: l, hist });
    }
    this._release(r.used);
  }

  // 2026-11-21 ピクセルアートとゲームの色味（shaders.js の FS_FINAL）。reg = いま描いた部分（_renderRegion に渡した VW, VH, x0, y0, bw, bh）。
  // マスの数は画の短い辺で決める: つまみ 1〜100 で 360 マス（細かい）〜24 マス（大きい）。マスは正方形。押して元の画を見ている間は外す
  _pixelUniforms(reg) {
    const p = this.params, off = this.compare || !reg;
    const pixel = off ? 0 : C.clamp(p.pixel || 0, 0, 100), game = off ? 0 : C.clamp(p.gameColor || 0, 0, 200) / 100;
    if (!(pixel > 0)) return { uCells: [0, 0], uRegion: [0, 0, 1, 1], uGame: game, uLine: 0 };
    // 書き出しでは、マスの 1 辺を画素の整数にそろえる（線の太さがマスごとに変わらないように。お手本は 1 辺 12 画素）
    const n = pixelCells(pixel), raw = Math.min(reg.VW, reg.VH) / n, side = reg.snap ? Math.max(1, Math.round(raw)) : raw;
    return { uCells: [reg.VW / side, reg.VH / side], uRegion: [reg.x0 / reg.VW, reg.y0 / reg.VH, reg.bw / reg.VW, reg.bh / reg.VH], uGame: game, uLine: C.clamp(p.pixelLine ?? 100, 0, 200) / 100 };
  }

  _final(r, target, xf, clip) {
    const p = this.params;
    this._pass("final", target, {
      uRgb: r.rgb, uGlow: r.glow || r.rgb, uBloomOn: r.glow ? 1 : 0, uBloom: r.bloom, uWarm: r.warm, uXf: xf,
      uBw: p.bw && !this.compare ? 1 : 0, uClip: clip ? 1 : 0, ...this._pixelUniforms(r.reg),
    });
  }

  // 画の一部（全体の大きさ VW×VH のうち、左上 x0,y0 から bw×bh）を描く。
  // 途中の画は使い終わったらすぐ返して使い回す（元の大きさで書き出すとき、同時に持つのを 3〜4 枚に抑える）
  _renderRegion(VW, VH, x0, y0, bw, bh, { compare = false } = {}) {
    const P = this.params, im = this.image;
    // 2026-11-15 写ルンですは、ルックの対応表を通さない別の流れで描く
    if (!compare && P.core === UT.UTSURUN_CORE) return this._renderUtsurun(VW, VH, x0, y0, bw, bh);
    const lk = compare ? { A: this.coreById("aftersun"), wA: 0, B: null, wB: 0, wN: 1 } : this.lookFor(P);
    const core = this._mixedCore(lk);
    const rt = () => this._rt(bw, bh);
    const toCrop = [bw / VW, 0, x0 / VW, 0, bh / VH, y0 / VH, 0, 0, 1];
    const gain = (c) => (0.18 / im.key) * Math.pow(2, this.autoEv(c.id) + P.exposure);
    const gainN = (0.18 / im.key) * Math.pow(2, this.autoEv("neutral") + P.exposure);
    let cur = rt();
    // 2026-12-04 レンズのぼけ: 現像の前に、光の量の画のまま、くっきりした元の画とぼかした画を混ぜておく（粒やにじみは、ぼけの上にかかる）
    let srcTex = this.src.tex, srcXf = mul33(this._cropToSrc(), toCrop), mixed = null;
    const bk = compare ? null : this._bokeh();
    if (bk) {
      mixed = rt();
      this._pass("bokehMix", mixed, { uSrc: this.src.tex, uBokeh: bk.tex, uXf: srcXf, uSharp: bk.sharp });
      srcTex = mixed.tex;
      srcXf = I3;
    }
    this._pass("develop", cur, {
      uSrc: srcTex, uXf: srcXf, ...this._lookUniforms(lk, gain, im.meta),
      uAp0ToAp1: this.ap0ToAp1, uAp0ToSrgb: this.ap0ToSrgb, uNeutralCurve: this.neutralCurveTex,
      uGainN: gainN, uKnobs: compare ? 0 : 1, ...this._knobUniforms(),
    });
    this._give(mixed);
    const swap = (o) => {
      this._give(cur);
      cur = o;
    };
    if (!compare) {
      // 2026-11-10 カラーノイズ軽減 = 核の値（looks.json の colorNoise、つまみと同じ 0〜100）＋ つまみ、を 0〜100 で止める。
      // 核の値は、にじみなどと同じく Sun Level の重みで効き、素の画では 0。つまみは 0〜100 のまま（初期値 0 で核のまま、上げると足す）。
      // 掛け算（核 ×（1 ＋ つまみ））にしないのは、つまみが 0 からしか動かず、核の値が 0 の核ではつまみが効かなくなるため
      // 2026-11-15 素の画にも、センサーのノイズを消す分を入れる（本人「全部オフなら RAW で撮ったみたいな写真になっていないとおかしい」）。
      // ルックの核が持つ分とは別に、素の画の重み（wN）に比例して効かせる。量は NEUTRAL_NR（細かい所は残り、平らな所のざらつきが半分以下）
      const wNeutral = C.clamp(lk.wN, 0, 1);
      const chroma = C.clamp((core.colorNoise || 0) + NEUTRAL_NR.colorNoise * wNeutral + P.colorNoise, 0, 100);
      const luma = C.clamp(NEUTRAL_NR.noise * wNeutral + P.noise, 0, 100);
      if (luma > 0 || chroma > 0) {
        const o = rt();
        this._pass("nr", o, { uLab: cur, uTexel: [1 / bw, 1 / bh], uStep: Math.max(1, VW / 4096), uLuma: (luma / 100) * 6, uChroma: chroma / 100 });
        swap(o);
      }
      const sc = VW / 512;
      if (P.texture) {
        const b = this._blur(cur, 1.0 * sc), o = rt();
        this._pass("texture", o, { uLab: cur, uBlur: b, uAmt: (P.texture / 100) * 2.5 });
        this._give(b);
        swap(o);
      }
      if (P.clarity) {
        const b1 = this._blur(cur, 1.5 * sc), b2 = this._blur(cur, 8.0 * sc), o = rt();
        this._pass("clarity", o, { uLab: cur, uSmall: b1, uLarge: b2, uAmt: P.clarity / 100 });
        this._release([b1, b2]);
        swap(o);
      }
      const soften = knobAmount(core.soften, core.ref.soften, P.soften);
      if (soften > 0) swap(this._blur(cur, (soften * VW) / 2048));
      if (P.sharpen > 0) {
        const b = this._blur(cur, Math.max(0.7, VW / 2048)), o = rt();
        this._pass("sharpen", o, { uLab: cur, uBlur: b, uAmt: (P.sharpen / 100) * 2.2, uThreshold: 0.4 });
        this._give(b);
        swap(o);
      }
    }
    const grain = compare ? 0 : knobAmount(core.grain, core.ref.grain, P.grain);
    let noise = null, amp = 0;
    if (grain > 0) {
      const size = C.clamp(core.grainSize + P.grainSize, 0, 100);
      const n = this._noise(x0, y0, bw, bh, Math.max(((0.5 + (size / 100) * 2) * VW) / 2048, 0.3));
      noise = n.tex;
      amp = ((grain / 100) * 10 * Math.min(1, Math.sqrt(VW / 2048))) / n.norm;
    }
    const rgb = rt();
    // 2026-11-10 明るさごとの粒の表（grainCurve のある核だけ。無ければ uGrainCurveOn 0 で今までの式）
    this._pass("finish", rgb, { uLab: cur, uNoise: noise || cur, uGrainOn: noise ? 1 : 0, uGrainAmp: amp, uVignette: compare ? 0 : P.vignette, uToCrop: toCrop,
      uGrainCurveOn: core.grainLut ? 1 : 0, uGrainCurve: core.grainLut || undefined });
    this._give(cur);
    const out = { rgb, glow: null, bloom: 0, warm: core.bloomWarm };
    // 2026-11-10 にじみと白みの半径は、長い辺の割合にする。前は画の高さの割合で、縦長の写真では横長より広くにじんでいた
    // （同じ幅で描くと 1.78 倍、同じ長い辺で描くと 1.33 倍。調査12 の E の 4-4）。横長 4:3 の写真で前と同じ半径になるよう、
    // 係数は前の値 × 0.75（高さ ÷ 長い辺）にした
    const longSide = Math.max(VW, VH);
    if (!compare) {
      const hal = knobAmount(core.halation, core.ref.halation, P.halation);
      if (hal > 0) {
        const s = rt();
        this._pass("halSrc", s, { uRgb: out.rgb });
        const g = this._blurBig(s, 0.0075 * longSide);
        this._give(s);
        const o = rt();
        this._pass("halAdd", o, { uRgb: out.rgb, uGlow: g, uAmt: hal, uOn: 1, uEdge: core.halationEdge });
        this._release([g, out.rgb]);
        out.rgb = o;
      }
      // 白み: ルックが元から持つ分と、つまみで足した分（shaders.js の FS_BLOOM_SRC）。合計は knobAmount と同じ
      const bBase = knobAmount(core.bloom, core.ref.bloom, Math.min(P.bloom, 0)), bAdd = (knobAmount(core.bloom, core.ref.bloom, P.bloom) - bBase) * BLOOM_ADD;
      if (bBase + bAdd > 0) {
        const s = rt();
        this._pass("bloomSrc", s, { uRgb: out.rgb, uBase: bBase, uAdd: bAdd, uFrom: core.ref.bloomFrom });
        out.glow = this._blurBig(s, 0.0225 * longSide);
        this._give(s);
        out.bloom = 1;
      }
    }
    out.used = [out.rgb, out.glow].filter(Boolean);
    return out;
  }

  // ---------- 写ルンです（2026-11-15。式は utsurun.js）----------
  // コマごとに 1 回だけ決める量（光の量の倍率・白の直し・写真屋の機械の合わせ）。切り抜きと露出のつまみが同じなら作り直さない
  _utsFrame(aspect, flash = !!this.params.flash) {
    const P = this.params, im = this.image, key = JSON.stringify([P.crop, P.exposure, aspect.toFixed(4), flash, UT.filmLook()]);
    if (this.utsCache && this.utsCache.key === key) return this.utsCache;
    // フラッシュの写真は、フラッシュの光を白として写す
    const toRgb = UT.toDaylightSrgb(im.meta && im.meta.light, this.ap0ToSrgb, flash ? UT.FLASH_WHITE : undefined), { k, lifted } = UT.exposureOf(im, flash);
    const clip = UT.clipOf(im.meta && im.meta.light, this.ap0ToSrgb, flash);
    const st = UT.frameStats(im.small, 160, Math.round(im.small.length / 480), this._cropToSrc(), toRgb, k, aspect, P.exposure, UT.rules(flash, lifted), clip);
    this.utsCache = { key, toRgb, k, lifted, clip, over: UT.overOf(flash, im.kind === "raw" && this.overTint ? im.meta && im.meta.light : null, this.ap0ToSrgb), nr: UT.noiseAmount(im.meta), nrSigma: UT.noiseSigma(im.meta, k), ...st };
    return this.utsCache;
  }

  // 流れ: フィルムに当たる光の量 → レンズのにじみ（まん中と角の 2 枚）→ 四隅・かぶり・ネガ・粒・写真屋の機械（1 回）→ 輪郭強調。
  // 明るさと色のつまみは通さない（露出だけ、プリントの焼きの明るさとして効く）。白黒は仕上げ（_final）でかかる
  _renderUtsurun(VW, VH, x0, y0, bw, bh) {
    const toCrop = [bw / VW, 0, x0 / VW, 0, bh / VH, y0 / VH, 0, 0, 1];
    // あの頃の写り（2026-12-27）: 2026-11-15 夜の版の式で描く。下の、いまの式は通らない
    // あの頃＋（2026-12-28。"ano2"）: あの頃の式に、崩れる場面だけの直しを足した物（uts-ano.js の PLUS）
    ANO.MODE.stable = UT.filmLook() === "ano2";
    ANO.MODE.fade = UT.filmLook() === "ase"; // 色あせ（2026-12-30）
    ANO.MODE.level = UT.fadeLevel();
    if (UT.anoLook()) return ANO.anoDraw(this, this.src.tex, mul33(this._cropToSrc(), toCrop), ANO.anoFrame(this, VW / VH), VW, VH, x0, y0, bw, bh);
    if (this._isReal()) {
      try {
        const f = this._realFrame(this._live);
        if (UT.filmLook() === "pale") return this._paleDraw(f, mul33(this._cropToSrc(), toCrop), VW, VH, x0, y0, bw, bh);
        return this.real.render({ ...this.src, rec: this.rec }, mul33(this._cropToSrc(), toCrop), f, VW, VH, x0, y0, bw, bh);
      } catch (e) {
        if (!this._live) throw e; // 書き出しは、書き出す側が知らせる
        this._failReal(e);
      }
    }
    return this._utsDraw(this.src.tex, mul33(this._cropToSrc(), toCrop), this._utsFrame(VW / VH), VW, VH, x0, y0, bw, bh);
  }

  // 逆算の写りで描くか（写ルンですを選んでいて、写りの設定が "real" か、それを土台にする "pale" の時だけ）
  _isReal() {
    return UT.usesReal() && !!this.params && this.params.core === UT.UTSURUN_CORE && !!this._real();
  }

  // フラッシュをたいた写真か。印（params.flash）が消えていても、写真の説明欄に撮った時の記録があれば、フラッシュとして仕上げる
  _realFlash() {
    const f = this.image && this.image.info;
    return !!(this.params.flash || (f && f.flash));
  }

  // 切り抜きを囲む四角（写真の中の 0〜1。[左, 上, 幅, 高さ]）
  _cropRect() {
    const m = this._cropToSrc(), at = (i) => [m[i + 2], m[i] + m[i + 2], m[i + 1] + m[i + 2], m[i] + m[i + 1] + m[i + 2]].map((v) => C.clamp(v, 0, 1)), x = at(0), y = at(3), a = Math.min(...x), b = Math.min(...y);
    return [a, b, Math.max(...x) - a, Math.max(...y) - b];
  }

  // 距離の地図のうち、写真の全体から作った物（逆算の写り用に、切り抜きの中だけから作った物は、ほかの写りでは使わない）
  _fullDepth() {
    return this.depth && !this.depth.rect ? this.depth : null;
  }

  // 逆算の写りは、RAW を開く時に明るい所の拾い直しが要る。ほかの写りで開いた写真なら true（開き直してもらう）
  needsReopen() {
    return this._isReal() && !!this.image && this.image.kind === "raw" && !this.image.real;
  }

  // 切り抜きを動かしている途中（決めた量を使い回している間）
  get moving() {
    return !!this._realTimer;
  }

  // 逆算の写り（下書き）: コマごとに決める量。切り抜き・距離の地図が同じなら重いほうは作り直さず、露出のつまみの分だけやり直す。
  // live = 画面に描く時。切り抜きを動かしている間は、前に決めた量のまま場所だけ合わせて描き、0.25 秒止まったら決め直す
  _realFrame(live = false) {
    const P = this.params, fl = this._realFlash(), k0 = JSON.stringify([P.crop, fl]), ex = P.exposure || 0, px = this._cropPx(), src = { ...this.src, rec: this.rec }, m = this._cropToSrc(), real = this._real();
    let c = this.realCache;
    if (live && c && c.f && c.k0 !== k0 && c.flash === fl && !this._realDue) {
      if (c.held !== k0 || !this._realTimer) {
        c.held = k0;
        clearTimeout(this._realTimer);
        this._realTimer = setTimeout(() => {
          this._realTimer = 0;
          this._realDue = true;
          this.requestRender();
        }, 250);
      }
      return c.f;
    }
    this._realDue = false;
    if (c && c.k0 === k0 && c.ex === ex && c.f) return c.f;
    if (c && c.k0 !== k0) (this._dropReal(), (c = null));
    if (!c) c = this.realCache = { k0, flash: fl, b: real.base(src, this.image, m, px.w / px.h, { flash: fl, depth: this.depth }), f: null, ex, held: k0 };
    real.free(c.f);
    c.ex = ex;
    return (c.f = real.expose(c.b, src, m, ex));
  }

  // 逆算の写りの部品。この端末で組み立てられない時は、前の写りに戻して、理由を知らせる（何も言わずに画面が止まるのを防ぐ）。null = 使えない
  _real() {
    if (this.real) return this.real;
    if (!this.realError) {
      try {
        return (this.real = new RealLook(this));
      } catch (e) {
        console.warn("real look", e);
        this.realError = e.message || String(e);
      }
    }
    const which = UT.filmLook() === "pale" ? "pale" : undefined; // 色うすめを選んでいた時は、知らせの名前を色うすめにする
    UT.setFilmLook("old");
    if (this.onRealError) this.onRealError(this.realError, which);
    return null;
  }

  // 画面に描く途中で止まった時: 前の写りに戻して、理由を知らせる（このあと、同じコマを前の写りで描く）
  _failReal(e) {
    if (e && e.pale) return this._failPale(e);
    console.warn("real look", e);
    try {
      this._dropReal();
    } catch (x) {
      console.warn("real look", x);
    }
    this.realCache = null;
    this.real = null;
    this.realError = (e && e.message) || String(e);
    this._real();
  }

  _dropReal() {
    this._dropPale();
    if (this.realCache) (this.real.free(this.realCache.f), this.real.freeBase(this.realCache.b));
    this.realCache = null;
    clearTimeout(this._realTimer);
    this._realTimer = 0;
  }

  // ---------- 写ルンです「色うすめ」（2026-12-25。式は uts-pale.js）----------
  // 本物寄せの絵に、前の写りを小さく描いた絵との色の差をのせて、明るく抜く。前の写り・本物寄せの描き方は変えない
  _pale() {
    if (this.pale) return this.pale;
    if (this.paleError) throw new Error(this.paleError);
    return (this.pale = new PaleLook(this));
  }

  // コマごとに 1 回だけ決める量（色の差の地図・明るくする量・黒の足し引き）。f = 本物寄せのコマごとの量。f が同じ間は作り直さない
  _paleFrame(pale, src, f) {
    const c = this.paleCache;
    if (c && c.f === f) return c;
    this._dropPale();
    // 本物寄せと前の写りを、式を合わせた大きさ（f.W×f.H。長い辺 1350 まで）で、粒なしで描く
    const w = f.W, h = f.H, fl = this._realFlash(), R = this.real.render(src, f.m0, f, w, h, 0, 0, w, h, { grain: false });
    let O = this._utsDraw(this.src.tex, f.m0, this._utsFrame(w / h, fl), w, h, 0, 0, w, h, { grain: false }).rgb;
    if (fl) O = pale.post(O); // フラッシュの写真: 色のもとに、フラッシュの色の直しをかける（見本と同じ色にする）
    const pf = pale.frame(R.rgb, O, fl);
    this._release([R.rgb, O]);
    return (this.paleCache = { ...pf, f, m0: f.m0 });
  }

  _dropPale() {
    if (this.paleCache) this._release([this.paleCache.D]);
    this.paleCache = null;
  }

  // 描けなかった時の印（e.pale）を付けて投げ直す。画面に描く途中なら、_failPale が前の写りに戻す
  _paleDraw(f, xf, VW, VH, x0, y0, bw, bh) {
    const src = { ...this.src, rec: this.rec }, mine = (fn) => {
      try {
        return fn();
      } catch (e) {
        throw Object.assign(e instanceof Error ? e : new Error(String(e)), { pale: true });
      }
    };
    const pale = mine(() => this._pale()), pf = mine(() => this._paleFrame(pale, src, f));
    const r = this.real.render(src, xf, f, VW, VH, x0, y0, bw, bh);
    const rgb = mine(() => pale.draw(r.rgb, pf, xf, paleK1(VW, VH)));
    return { rgb, glow: null, bloom: 0, warm: 0, used: [rgb] };
  }

  // 色うすめを描けなかった時: 前の写りに戻して、理由を知らせる（本物寄せは、そのまま使える）
  _failPale(e) {
    console.warn("pale look", e);
    try {
      this._dropPale();
    } catch (x) {
      console.warn("pale look", x);
    }
    this.pale = null;
    this.paleError = (e && e.message) || String(e);
    UT.setFilmLook("old");
    if (this.onRealError) this.onRealError(this.paleError, "pale");
  }

  // 一覧の小さな画: R = 本物寄せで描いた小さな画。前の写りも同じ大きさで描いて、色の差と抜けを足す。描けない時は、本物寄せの画のまま返す
  _paleThumb(R, up, t, params, w, h) {
    let pale, pf;
    try {
      pale = this._pale();
      const flash = !!((params && params.flash) || (t.info && t.info.flash));
      const toRgb = UT.toDaylightSrgb(t.meta && t.meta.light, this.ap0ToSrgb, flash ? UT.FLASH_WHITE : undefined);
      const { k, lifted } = UT.exposureOf({ kind: t.kind || "raw", meta: t.meta, key: t.key, small: t.small }, flash);
      const clip = UT.clipOf(t.meta && t.meta.light, this.ap0ToSrgb, flash);
      const st = UT.frameStats(t.small, 160, Math.round(t.small.length / 480), I3, toRgb, k, w / h, params ? params.exposure || 0 : 0, UT.rules(flash, lifted), clip);
      let O = this._utsDraw(up, I3, { toRgb, k, clip, ...st }, w, h, 0, 0, w, h, { grain: false }).rgb;
      if (flash) O = pale.post(O);
      pf = pale.frame(R, O, flash, { thumb: true });
      this._release([O]);
    } catch (e) {
      console.warn("pale look", e);
      return R;
    }
    const out = pale.draw(R, pf, I3, paleK1(w, h));
    this._release([pf.D]);
    return out;
  }

  // src: 元の画（AP0）。xf: 描く範囲の中の位置 → 元の画の位置。f: コマごとに決める量（_utsFrame の形）
  _utsDraw(src, xf, f, VW, VH, x0, y0, bw, bh, { grain = true } = {}) {
    const Q = UT.TUNE.p ? { ...UT.P, ...UT.TUNE.p } : UT.P, F = UT.FILM;
    const rt = () => this._rt(bw, bh);
    const toCrop = [bw / VW, 0, x0 / VW, 0, bh / VH, y0 / VH, 0, 0, 1];
    let H = rt();
    this._pass("utsExpose", H, { uSrc: src, uXf: xf, uToRgb: f.toRgb, uK: f.k / UT.GRAY, uZf: Q.zf || 0, uOver: f.over ? f.over.gain : 0, uOverTint: f.over && f.over.toCam ? f.over.tint : 0, uOverMap: (f.over && f.over.toCam && this.overTint) || src, uOverCam: f.over && f.over.toCam ? f.over.toCam : I3,
      uToCam: f.clip ? f.clip.toCam : I3, uClip: f.clip ? [f.clip.from, f.clip.to, f.boost || 1] : [0, 1, 1], uTint: f.clip && f.tint ? f.tint : [1, 1, 1] });
    const scale = Math.max(VW, VH) / 1500;
    if (f.nr > 0) {
      // センサーのノイズ（暗い所で感度が上がった分のざらつきと色の点々）を、フィルムに当てる前に消す。粒はフィルムの粒だけにする
      const o = rt();
      this._pass("utsNr", o, { uH: H, uTexel: [1 / bw, 1 / bh], uStep: Math.max(1, scale), uAmt: f.nr, uLum: 0.5, uSigma: f.nrSigma });
      this._give(H);
      H = o;
    }
    // 色の分かれ方（sep）と暗い所の鮮やかさ（fin の s_d）は、センサーの色ノイズの消し残りと粒の色まで同じ倍率で強める。
    // その倍率の分だけ、先に色だけを広めにならしておく（明るさの細かさは触らない）
    const gc = (f.sep ?? Q.sep ?? 1) * (Q.fin ? Q.fin[6] : 1);
    if (gc > 1 && f.nrSigma) {
      const o = rt();
      this._pass("utsNr", o, { uH: H, uTexel: [1 / bw, 1 / bh], uStep: Math.max(1, scale) * 2, uAmt: 1 - 1 / gc, uLum: 0, uSigma: f.nrSigma });
      this._give(H);
      H = o;
    }
    const A = this._blur(H, Math.max(Q.blur[0] * scale, 0.3)), B = this._blur(H, Math.max(Q.blur[1] * scale, 0.3));
    this._give(H);
    // 粒: フィルムの上での 1 画素の大きさ（µm）から強さを決める（細かく描くほど、1 画素あたりの粒は強く、細かくなる）
    const px = 36000 / Math.max(VW, VH), sigma = F.rms * Math.sqrt(1810 / (px * px)) * Q.grain;
    let noise = null, norm = 1;
    if (grain && sigma > 0) {
      const raw = rt(), wts = C.gaussWeights(0.55);
      this._pass("noise4", raw, { uOrigin: [x0, y0], uSize: [bw, bh], uSeed: this.seed });
      norm = wts.reduce((s, v, i) => s + (i ? 2 : 1) * v * v, 0);
      noise = this._blur(raw, 0.55);
      this._give(raw);
    }
    // 粒の色も同じ倍率で強まるので、層ごとの分をその倍率で割り、減った分を共通の分に回す（明るさの粒はそのまま）
    const gy = (1 - Q.grain_rho) / (gc * gc), gz = Q.grain_rho + (1 - Q.grain_rho - gy) / 3;
    const film = rt(), den = (VW * VW + VH * VH) / 4;
    this._pass("utsFilm", film, {
      uBlurA: A, uBlurB: B, uNoise: noise || A, uToCrop: toCrop, uR2: [(VW * VW) / den, (VH * VH) / den],
      uVig: f.vig ?? Q.vig, uFlare: f.flare, uMix: UT.mixMatrix(Q), uMg: Q.mg || 0, uGamma: F.gamma, uToeD: [Q.toe_d[0], 0, Q.toe_d[1]],
      uFilm: [F.x0, F.toe, F.dmax, F.xgray], uGrainOn: noise ? 1 : 0,
      uGrain: [sigma, Math.sqrt(gy) / norm, Math.sqrt(Math.max(gz, 0)) / norm], uGrainShape: UT.GRAIN_SHAPE,
      uGain: f.gain, uOffset: f.offset, uRange: [Q.range + Q.rng_rb[0] + (f.rngd ? f.rngd[0] : 0), Q.range + (f.rngd ? f.rngd[1] : 0), Q.range + Q.rng_rb[1] + (f.rngd ? f.rngd[2] : 0)],
      uPaper: [Q.s, Q.e0, Q.nu], uSat: f.psat ?? Q.sat, uSep: f.sep ?? Q.sep ?? 1, uHueKeep: f.hkeep || 0, uHueRef: f.href || 1, uVivid: f.vivid || [0, 0.11, 0.2], uHueTop: [Math.log10(f.k / UT.GRAY) + F.xgray, ...(f.hfade || [-100, -101])], uVividBand: f.vband || [-400, -399, 400, 401], uCastRot: [f.crot || 0, Q.rot_cast ? Q.rot_cast[1] : 2, Q.rot_cast ? Q.rot_cast[2] : 3],
      uFinOn: Q.fin ? 1 : 0, uFin: (f => f.concat([0, 1, 0, 0, 0].slice(f.length - 15)))(f.fin || Q.fin || [0, 0, 0, 0, 0, 0, 1, 1, 1, 0, 1, 0, 0, 0, 1]),   // 16・17 番目（赤の回し・白の上限）が無ければ「何もしない」値を足す
    });
    this._release([A, B, noise]);
    let rgb = film;
    if (Q.sharp > 0) {
      const bl = this._blur(film, scale);
      rgb = rt();
      this._pass("utsSharp", rgb, { uRgb: film, uBlur: bl, uAmt: Q.sharp });
      this._release([film, bl]);
    }
    return { rgb, glow: null, bloom: 0, warm: 0, used: [rgb] };
  }

  _knobUniforms(P = this.params) {
    const ck = JSON.stringify(P.curve);
    if (ck !== this.curveKey) {
      this.curveKey = ck;
      this.gl.deleteTexture(this.curvesTex);
      this.curvesTex = this._curveTex(["rgb", "r", "g", "b"].map((k) => C.pchip(P.curve[k] || [])));
    }
    const curveOn = ["rgb", "r", "g", "b"].some((k) => P.curve[k] && P.curve[k].length);
    const hslOn = ["hue", "sat", "lum"].some((k) => P.hsl[k].some((v) => v));
    const g = P.grading, ab = [], lum = [];
    let gradeOn = false;
    for (const [z, K] of GRADE_ZONES) {
      const w = C.wheel(g[z].hue);
      ab.push(w[0] * (g[z].sat / 100) * K, w[1] * (g[z].sat / 100) * K);
      lum.push((g[z].lum / 100) * 10);
      if (g[z].sat || g[z].lum) gradeOn = true;
    }
    return {
      uContrast: P.contrast, uHighlights: P.highlights, uShadows: P.shadows, uWhites: P.whites, uBlacks: P.blacks,
      uTemp: P.temp, uTint: P.tint, uDehaze: P.dehaze,
      uParam: [P.param.shadows, P.param.darks, P.param.lights, P.param.highlights].map((v, i) => (v / 100) * [0.11, 0.12, 0.13, 0.14][i]),
      uCurveOn: curveOn ? 1 : 0, uCurves: this.curvesTex, uSat: P.saturation, uVib: P.vibrance,
      uHslOn: hslOn ? 1 : 0, uHslH: P.hsl.hue.map((v) => (v / 100) * 30), uHslS: P.hsl.sat.map((v) => v / 100),
      uHslL: P.hsl.lum.map((v) => (v / 100) * 15),
      uGradeOn: gradeOn ? 1 : 0, uBalance: g.balance, uGradeAB: ab, uGradeLum: lum,
    };
  }

  // ---------- ぼかし（新しい画を返す。渡した画はそのまま）----------
  _blur(tex, sigma) {
    const w = C.gaussWeights(sigma);
    if (w.length > 49) return this._blurBig(tex, sigma);
    const a = this._rt(tex.w, tex.h), b = this._rt(tex.w, tex.h);
    if (w.length === 1) {
      this._pass("copy", b, { uTex: tex, uXf: I3 });
    } else {
      const W = new Float32Array(49);
      W.set(w);
      this._pass("blur", a, { uTex: tex, uDir: [1 / tex.w, 0], uRadius: w.length - 1, uW: W });
      this._pass("blur", b, { uTex: a, uDir: [0, 1 / tex.h], uRadius: w.length - 1, uW: W });
    }
    this._give(a);
    return b;
  }

  // 大きいぼかしは、画を縮めてからぼかし、元の大きさに広げる
  _blurBig(tex, sigma) {
    let k = 0;
    while (sigma / 2 ** k > 6) k++;
    if (k === 0) return this._blur(tex, sigma);
    let cur = tex;
    const tmp = [];
    for (let i = 0; i < k; i++) {
      const o = this._rt(Math.max(1, Math.ceil(cur.w / 2)), Math.max(1, Math.ceil(cur.h / 2)));
      this._pass("copy", o, { uTex: cur, uXf: I3 });
      if (cur !== tex) tmp.push(cur);
      cur = o;
    }
    const bl = this._blur(cur, sigma / 2 ** k);
    tmp.push(cur);
    const up = this._rt(tex.w, tex.h);
    this._pass("copy", up, { uTex: bl, uXf: I3 });
    tmp.push(bl);
    this._release(tmp);
    return up;
  }

  // 粒のもと（場所と大きさが同じなら作り直さない）
  _noise(x0, y0, w, h, sigma) {
    const key = [x0, y0, w, h, sigma.toFixed(4), this.seed].join(",");
    if (this.noiseCache && this.noiseCache.key === key) return this.noiseCache;
    if (this.noiseCache) this._release(this.noiseCache.own);
    const raw = this._rt(w, h);
    this._pass("noise", raw, { uOrigin: [x0, y0], uSize: [w, h], uSeed: this.seed });
    const wts = C.gaussWeights(sigma);
    const s1 = wts.reduce((s, v, i) => s + (i ? 2 : 1) * v * v, 0);
    const tex = this._blur(raw, sigma);
    this._give(raw);
    this.noiseCache = { key, tex, norm: s1, own: [tex] };
    return this.noiseCache;
  }

  // ---------- 明るさの山（ヒストグラム）----------
  _histogram(r) {
    const gl = this.gl, w = 128, h = Math.max(1, Math.round((128 * r.rgb.h) / r.rgb.w));
    const t = this._rt(w, h, true);
    this._final(r, t, I3, false);
    const px = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    this._release([t]);
    const bins = { r: new Uint32Array(64), g: new Uint32Array(64), b: new Uint32Array(64), l: new Uint32Array(64), n: w * h };
    for (let i = 0; i < px.length; i += 4) {
      bins.r[px[i] >> 2]++;
      bins.g[px[i + 1] >> 2]++;
      bins.b[px[i + 2] >> 2]++;
      bins.l[Math.min(63, Math.round(0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]) >> 2)]++;
    }
    return bins;
  }

  // ---------- 書き出し ----------
  // 元の大きさ（maxSide を決めればその長さまで縮める）で描き、JPEG にする
  async exportJpeg({ maxSide = 0, quality = 0.95 } = {}) {
    const gl = this.gl, c = this._cropPx();
    let VW = Math.round(c.w), VH = Math.round(c.h);
    if (maxSide && Math.max(VW, VH) > maxSide) {
      const s = maxSide / Math.max(VW, VH);
      VW = Math.round(VW * s);
      VH = Math.round(VH * s);
    }
    const r = this._renderRegion(VW, VH, 0, 0, VW, VH, {});
    r.reg = { VW, VH, x0: 0, y0: 0, bw: VW, bh: VH, snap: true };
    const t = this._rt(VW, VH, true);
    this._final(r, t, I3, false);
    const px = new Uint8ClampedArray(VW * VH * 4);
    gl.readPixels(0, 0, VW, VH, gl.RGBA, gl.UNSIGNED_BYTE, px);
    this._release([t, ...r.used]);
    this._afterBig();
    const cv = new OffscreenCanvas(VW, VH);
    cv.getContext("2d").putImageData(new ImageData(px, VW, VH), 0, 0);
    return cv.convertToBlob({ type: "image/jpeg", quality });
  }

  // ---------- レンズのぼけ（2026-12-04）----------
  // 距離を読む AI に渡す画: 切り抜く前の全体を、素直な現像で小さく描く（縦横は 14 の倍数。AI の決まり）
  // 本物寄せは距離を粗くしか使わないので、小さい絵で足りる（保存が速くなる）
  depthInput(long = this._isReal() ? 392 : 518) {
    this._depthRect = null;
    if (this._isReal()) {
      // 逆算の写り: 切り抜きの中だけを、見本と同じ明るさで渡す（写真の全体を渡すと、距離の割り振りが変わり、フラッシュの光の落ち方が最大 .5 段ずれる）
      const rect = (this._depthRect = this._cropRect());
      return this._real().depthInput({ ...this.src, rec: this.rec }, this.image, { flash: this._realFlash(), rect, long });
    }
    const gl = this.gl, keep = this.params, a = this.src.w / this.src.h;
    const q = (v) => Math.max(14, Math.round(v / 14) * 14);
    const VW = a >= 1 ? q(long) : q(long * a), VH = a >= 1 ? q(long / a) : q(long);
    this.params = defaultParams();
    try {
      const r = this._renderRegion(VW, VH, 0, 0, VW, VH, { compare: true });
      r.reg = { VW, VH, x0: 0, y0: 0, bw: VW, bh: VH };
      const t = this._rt(VW, VH, true);
      this._final(r, t, I3, false);
      const px = new Uint8Array(VW * VH * 4);
      gl.readPixels(0, 0, VW, VH, gl.RGBA, gl.UNSIGNED_BYTE, px);
      this._release([t, ...r.used]);
      return { width: VW, height: VH, pixels: px };
    } finally {
      this.params = keep;
    }
  }

  hasDepth() {
    if (!this._isReal()) return !!this._fullDepth();
    const q = this.depth && this.depth.rect;
    if (!q) return false;
    const r = this._cropRect(), m = 0.02;
    return r[0] > q[0] - m && r[1] > q[1] - m && r[0] + r[2] < q[0] + q[2] + m && r[1] + r[3] < q[1] + q[3] + m;
  }

  // 距離の地図を受け取る（data は近いほど大きい値。1 行目が上）。下から 2%〜上から 2% を 0〜1 にそろえて持つ
  setDepth(data, w, h) {
    const gl = this.gl, sorted = Float32Array.from(data).sort();
    const lo = sorted[Math.floor(sorted.length * 0.02)], hi = sorted[Math.floor(sorted.length * 0.98)], span = Math.max(1e-6, hi - lo);
    const d = new Float32Array(w * h);
    for (let i = 0; i < d.length; i++) d[i] = C.clamp((data[i] - lo) / span, 0, 1);
    if (this.depth) gl.deleteTexture(this.depth.tex);
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, w, h, 0, gl.RED, gl.FLOAT, d);
    for (const [p, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, p, v);
    this.depth = { tex, w, h, data: d, raw: Float32Array.from(data, (v) => Math.max(v, 0.05)), rect: this._depthRect || null };
    this.bokehCache = null;
    this._dropReal();
    this.requestRender();
  }

  // 画面の上の位置（キャンバスの画素）→ 元の画の上の位置（0〜1）。写真の外なら null
  viewToSrc(px, py) {
    const l = this.layout();
    if (!l) return null;
    const u = (px - l.dx + l.x0) / l.VW, v = (py - l.dy + l.y0) / l.VH;
    if (px < l.dx || py < l.dy || px > l.dx + l.rw || py > l.dy + l.rh) return null;
    const m = this._cropToSrc(), x = m[0] * u + m[1] * v + m[2], y = m[3] * u + m[4] * v + m[5];
    return x < 0 || y < 0 || x > 1 || y > 1 ? null : { x: Math.round(x * 1e4) / 1e4, y: Math.round(y * 1e4) / 1e4 };
  }

  // ぼかした画（元の画の全体。長い辺 1536）。つまみかピントの位置が変わった時だけ作り直す
  _bokeh() {
    const P = this.params, dp = this._fullDepth(), im = this.image;
    if (!(P.bokeh > 0) || !dp || !im) return null;
    const f = P.focus || { x: 0.5, y: 0.5 }, key = [P.bokeh, f.x, f.y].join("|");
    if (this.bokehCache && this.bokehCache.key === key) return this.bokehCache;
    const gl = this.gl, sw = this.src.w, sh = this.src.h, sc = Math.min(1, 1536 / Math.max(sw, sh));
    const w = Math.max(8, Math.round((sw * sc) / 8) * 8), h = Math.max(8, Math.round((sh * sc) / 8) * 8);
    if (!this.bokehBuf || this.bokehBuf.w !== w || this.bokehBuf.h !== h) {
      if (this.bokehBuf) for (const t of [this.bokehBuf.pre, this.bokehBuf.out]) (gl.deleteTexture(t.tex), gl.deleteFramebuffer(t.fb));
      const make = (levels) => {
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA16F, w, h);
        for (const [p, v] of [[gl.TEXTURE_MIN_FILTER, levels > 1 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
          [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, p, v);
        const fb = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        return { tex, fb, w, h };
      };
      this.bokehBuf = { w, h, pre: make(4), out: make(1) };
    }
    const { pre, out } = this.bokehBuf;
    // ピントの距離 = たたいた所のまわりの真ん中の値
    const k = Math.max(2, Math.floor(dp.w / 60)), fx = Math.round(f.x * (dp.w - 1)), fy = Math.round(f.y * (dp.h - 1)), near = [];
    for (let y = Math.max(0, fy - k); y <= Math.min(dp.h - 1, fy + k); y++) for (let x = Math.max(0, fx - k); x <= Math.min(dp.w - 1, fx + k); x++) near.push(dp.data[y * dp.w + x]);
    near.sort((a, b) => a - b);
    const focus = near[near.length >> 1];
    const gain = (0.18 / im.key) * Math.pow(2, this.autoEv("neutral")), maxR = 0.028 * Math.max(w, h), st = P.bokeh / 100;
    this._pass("bokehPre", pre, {
      uSrc: this.src.tex, uDepth: dp.tex, uDpx: [1 / dp.w, 1 / dp.h], uLodD: Math.log2(Math.max(sw, sh) / Math.max(dp.w, dp.h)),
      uGain: gain, uFocus: focus, uK: st * BOKEH_K * maxR, uDead: 0.03, uMaxR: maxR,
    });
    gl.bindTexture(gl.TEXTURE_2D, pre.tex);
    gl.generateMipmap(gl.TEXTURE_2D);
    const t1 = this._rt(w / 8, h / 8), t2 = this._rt(w / 8, h / 8);
    this._pass("bokehTile", t1, { uPre: pre.tex });
    this._pass("bokehDilate", t2, { uTile: t1.tex });
    this._pass("bokeh", out, { uPre: pre.tex, uTile: t2.tex, uPx: [1 / w, 1 / h], uGain: gain, uCat: 0.5 });
    this._release([t1, t2]);
    this.bokehCache = { key, tex: out.tex, sharp: 0.4 * st, focus };
    return this.bokehCache;
  }

  // 確かめ用: 元の大きさ（または幅 width）で描き、画素の値（RGBA、1 行目が上）を返す
  renderPixels(width = 0, { compare = false } = {}) {
    const gl = this.gl, c = this._cropPx();
    const VW = width || Math.round(c.w), VH = Math.round((VW * c.h) / c.w);
    const r = this._renderRegion(VW, VH, 0, 0, VW, VH, { compare });
    r.reg = { VW, VH, x0: 0, y0: 0, bw: VW, bh: VH };
    const t = this._rt(VW, VH, true);
    this._final(r, t, I3, false);
    const px = new Uint8Array(VW * VH * 4);
    gl.readPixels(0, 0, VW, VH, gl.RGBA, gl.UNSIGNED_BYTE, px);
    this._release([t, ...r.used]);
    this._afterBig();
    return { width: VW, height: VH, pixels: px };
  }

  // ---------- 一覧の小さな画（RAW から作った小さな光の量の画に、核だけをかける）----------
  // look は { core, sunLevel }（核の名前だけを渡すと Sun Level 100）
  // params（編集したつまみの値の全部）を渡すと、色と明るさのつまみ・白黒もかける（2026-11-13。一覧の画が編集前のままだった）。
  // 切り抜き・粒・にじみなどは、小さな画ではかけない
  // fx（つまみの値）を渡すと、ピクセルアートとゲームの色味もかける（2026-11-21。撮った直後と一覧の画で、ドットが消えて見えた）
  _thumbFx(fx, w, h) {
    const pixel = C.clamp((fx && fx.pixel) || 0, 0, 100), game = C.clamp((fx && fx.gameColor) || 0, 0, 200) / 100;
    if (!(pixel > 0)) return { uCells: [0, 0], uRegion: [0, 0, 1, 1], uGame: game, uLine: 0 };
    // 小さな画は切り抜く前の全体なので、マスの大きさは、切り抜いたあとの短い辺に合わせる
    const c = (fx && fx.crop) || {}, side = Math.max(1, Math.min(w * (c.w || 1), h * (c.h || 1)) / pixelCells(pixel));
    return { uCells: [w / side, h / side], uRegion: [0, 0, 1, 1], uGame: game, uLine: 0 }; // 小さな画には線を入れない（マスが小さすぎる）
  }

  renderThumb(t, look, canvas, params = null, fx = params) {
    const uts = (typeof look === "string" ? look : look.core) === UT.UTSURUN_CORE;
    const lk = uts ? null : this.lookFor(typeof look === "string" ? { core: look === "weak" ? "aftersun" : look, sunLevel: look === "weak" ? 50 : 100 } : look);
    const gl = this.gl, w = t.tw, h = t.th, used = [];
    const up = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, up);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB32F, w, h, 0, gl.RGB, gl.FLOAT, t.thumb);
    for (const [p, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, p, v);
    const src = { tex: up };
    const { small, key } = t;
    if (uts && UT.usesReal() && this._real()) {
      // 逆算の写り: 小さな画の全体を 1 コマと見て、同じ流れで描く（粒は入れない。t.depth = 前に読んだ距離の控え。無い時は、フラッシュの光の落ち方と空の見分けは入らない）
      const rec = t.rec ? this._recTex(t.rec) : null, s = { tex: up, w, h, mip: false, rec }, im = { kind: t.kind || "raw", meta: t.meta, small, ...(t.info ? { info: t.info } : {}) };
      const b = this.real.base(s, im, I3, w / h, { flash: !!((params && params.flash) || (t.info && t.info.flash)), depth: t.depth || null }), f = this.real.expose(b, s, I3, params ? params.exposure || 0 : 0);
      const r = this.real.render(s, I3, f, w, h, 0, 0, w, h, { grain: false });
      if (UT.filmLook() === "pale") r.rgb = this._paleThumb(r.rgb, up, t, params, w, h); // 色うすめ: 色の差と抜けを足す
      this.real.free(f);
      this.real.freeBase(b);
      const out = this._rt(w, h, true);
      this._pass("final", out, { uRgb: r.rgb, uGlow: r.rgb, uBloomOn: 0, uBloom: 0, uWarm: 0, uXf: I3, uBw: params && params.bw ? 1 : 0, uClip: 0, ...this._thumbFx(fx, w, h) });
      const px = new Uint8ClampedArray(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
      this._release([r.rgb, out]);
      for (const x of [up, rec && rec.map, rec && rec.full]) if (x) gl.deleteTexture(x);
      canvas.width = w;
      canvas.height = h;
      canvas.getContext("2d").putImageData(new ImageData(px, w, h), 0, 0);
      return;
    }
    if (uts) {
      // 写ルンです: 小さな画の全体を 1 コマと見て、同じ流れで描く（粒は入れない）
      const flash = !!(params && params.flash), ano = UT.anoLook(); // ano = あの頃の写り・あの頃＋（uts-ano.js の式で描く）
      ANO.MODE.stable = UT.filmLook() === "ano2";
      ANO.MODE.fade = UT.filmLook() === "ase"; // 色あせ（2026-12-30）
      ANO.MODE.level = UT.fadeLevel();
      const toRgb = UT.toDaylightSrgb(t.meta && t.meta.light, this.ap0ToSrgb, flash ? UT.FLASH_WHITE : undefined);
      const { k, lifted } = UT.exposureOf({ kind: t.kind || "raw", meta: t.meta, key, small }, flash);
      const clip = UT.clipOf(t.meta && t.meta.light, this.ap0ToSrgb, flash);
      const st = ano ? null : UT.frameStats(small, 160, Math.round(small.length / 480), I3, toRgb, k, w / h, params ? params.exposure || 0 : 0, UT.rules(flash, lifted), clip);
      // あの頃の版の小さな画は、センサーのノイズ消しを通していなかった（nr・nrSigma を渡していなかった）。同じにする
      const r = ano ? ANO.anoDraw(this, up, I3, { ...ANO.anoStats({ kind: t.kind || "raw", meta: t.meta, key, small }, I3, this.ap0ToSrgb, w / h, params ? params.exposure || 0 : 0, flash), nr: 0, nrSigma: 0 }, w, h, 0, 0, w, h, { grain: false })
        : this._utsDraw(up, I3, { toRgb, k, clip, ...st }, w, h, 0, 0, w, h, { grain: false });
      const out = this._rt(w, h, true);
      this._pass("final", out, { uRgb: r.rgb, uGlow: r.rgb, uBloomOn: 0, uBloom: 0, uWarm: 0, uXf: I3, uBw: params && params.bw ? 1 : 0, uClip: 0, ...this._thumbFx(fx, w, h) });
      const px = new Uint8ClampedArray(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
      this._release([r.rgb, out]);
      gl.deleteTexture(up);
      canvas.width = w;
      canvas.height = h;
      canvas.getContext("2d").putImageData(new ImageData(px, w, h), 0, 0);
      return;
    }
    const ex = params ? Math.pow(2, params.exposure || 0) : 1;
    const gain = (c) => ex * (0.18 / key) * Math.pow(2, C.coreEv(this._smallFor(c, small, t.meta), key, c, this, null, C.sceneOf(t.meta, key)));
    const gainN = lk.wN > 0 ? ex * (0.18 / key) * Math.pow(2, C.searchEv((e) => C.medianNeutral(small, key, e, this.ap0ToSrgb, this.neutralCurve), this.targetL)) : 1;
    const lab = this._rt(w, h), rgb = this._rt(w, h), out = this._rt(w, h, true);
    used.push(lab, rgb, out);
    this._pass("develop", lab, {
      uSrc: src, uXf: I3, ...this._lookUniforms(lk, gain, t.meta),
      uAp0ToAp1: this.ap0ToAp1, uAp0ToSrgb: this.ap0ToSrgb, uNeutralCurve: this.neutralCurveTex,
      uGainN: gainN, uKnobs: params ? 1 : 0, ...this._knobUniforms(params || this.params),
    });
    this._pass("finish", rgb, { uLab: lab, uNoise: lab, uGrainOn: 0, uGrainAmp: 0, uVignette: 0, uToCrop: I3 });
    this._pass("final", out, { uRgb: rgb, uGlow: rgb, uBloomOn: 0, uBloom: 0, uWarm: 0, uXf: I3, uBw: params && params.bw ? 1 : 0, uClip: 0, ...this._thumbFx(fx, w, h) });
    const px = new Uint8ClampedArray(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    this._release(used);
    gl.deleteTexture(up);
    canvas.width = w;
    canvas.height = h;
    canvas.getContext("2d").putImageData(new ImageData(px, w, h), 0, 0);
  }

  // ---------- GPU の下回り ----------
  _program(vsSrc, fsSrc, name) {
    const gl = this.gl;
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`式 ${name} が組み立てられません: ${gl.getShaderInfoLog(s)}`);
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`式 ${name} をつなげません: ${gl.getProgramInfoLog(p)}`);
    const uniforms = {};
    for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) {
      const u = gl.getActiveUniform(p, i);
      uniforms[u.name.replace(/\[0\]$/, "")] = { loc: gl.getUniformLocation(p, u.name), type: u.type, size: u.size };
    }
    return { p, uniforms };
  }

  _pass(name, target, values) {
    const gl = this.gl, prog = this.progs[name];
    gl.useProgram(prog.p);
    gl.bindVertexArray(this.vao);
    let unit = 0;
    for (const [k, v] of Object.entries(values)) {
      const u = prog.uniforms[k];
      if (!u || v === undefined) continue;
      switch (u.type) {
        case gl.SAMPLER_2D:
        case gl.UNSIGNED_INT_SAMPLER_2D:
        case gl.SAMPLER_3D:
          gl.activeTexture(gl.TEXTURE0 + unit);
          gl.bindTexture(u.type === gl.SAMPLER_3D ? gl.TEXTURE_3D : gl.TEXTURE_2D, v.tex || v);
          gl.uniform1i(u.loc, unit++);
          break;
        case gl.FLOAT:
          if (u.size > 1) gl.uniform1fv(u.loc, v);
          else gl.uniform1f(u.loc, v);
          break;
        case gl.FLOAT_VEC2:
          gl.uniform2fv(u.loc, v);
          break;
        case gl.FLOAT_VEC3:
          gl.uniform3fv(u.loc, v);
          break;
        case gl.FLOAT_VEC4:
          gl.uniform4fv(u.loc, v);
          break;
        case gl.FLOAT_MAT3:
          gl.uniformMatrix3fv(u.loc, true, v);
          break;
        case gl.UNSIGNED_INT:
          gl.uniform1ui(u.loc, v);
          break;
        default:
          gl.uniform1i(u.loc, v);
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fb);
    gl.viewport(target.x || 0, target.y || 0, target.w, target.h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // 描く先の画（浮動小数点。bytes=true なら 8 ビット）。使い回す
  _rt(w, h, bytes = false) {
    const gl = this.gl, key = `${w}x${h}:${bytes ? 8 : 16}`, free = this.pool.get(key);
    if (free && free.length) return free.pop();
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, bytes ? gl.RGBA8 : gl.RGBA16F, w, h);
    for (const [p, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, p, v);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fb, w, h, key };
  }

  _give(t) {
    if (t && t.key) this._release([t]);
  }

  _release(list) {
    for (const t of list) {
      if (!t || !t.key) continue;
      if (!this.pool.has(t.key)) this.pool.set(t.key, []);
      const free = this.pool.get(t.key);
      if (!free.includes(t)) free.push(t);
    }
  }

  // 元の大きさで描いたあと: 粒のもとと、画面より大きい使っていない画を捨てる
  _afterBig() {
    if (this.noiseCache) {
      this._release(this.noiseCache.own);
      this.noiseCache = null;
    }
    const keep = this.canvas.width * this.canvas.height * 1.5;
    for (const [k, free] of this.pool) {
      const [w, h] = k.split(":")[0].split("x").map(Number);
      if (w * h <= keep) continue;
      for (const t of free.splice(0)) {
        this.gl.deleteTexture(t.tex);
        this.gl.deleteFramebuffer(t.fb);
      }
    }
  }
}
