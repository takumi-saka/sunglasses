// RAW を裏で読む係（2026-11-05）。画面を止めないように、別の流れ（Worker）で LibRaw を動かす。
// 受け取る: { id, cmd: "decode", buf: ArrayBuffer, wantThumb: bool, recover: { fw, ev, ap0ToSrgb } }
//   recover（既定は無し）= 明るい所の拾い直し。ある時だけ done に rec が付く: { map, full（飛んだ所が無ければ null）, w, h, toAces, white }（中身は wasm/raw.cpp の recMap の説明）
//   recover.fw = フラッシュの色合わせの設定（フラッシュの写真だけ）。white = その結果（uts-real-white.js）。フラッシュでない時は null
//   cmd が "thumb"（一覧の小さな画）の時の rec.map は、小さな画の大きさに縮めた小数（赤・緑・青の順）
// 返す: { id, stage: "thumb", thumb }（RAW の中の見本の画。先に出すため）
//       { id, stage: "done", pixels, w, h, meta, small, sw, sh, key }
//       { id, stage: "error", error }
import createRaw from "./raw.js";
import { shotInfo, rawSpan } from "./exif.js";
import { roomShare, flashWhite } from "./uts-real-white.js";

const SMALL_W = 160; // 露光量の自動合わせに使う小さな画の幅（パソコンの道具の MATCH_W と同じ）
let M = null;

self.onmessage = async (e) => {
  const { id, cmd } = e.data;
  try {
    if (!M) M = await createRaw();
    if (cmd !== "decode" && cmd !== "thumb") throw new Error("知らない指示: " + cmd);
    const bytes = new Uint8Array(e.data.buf);
    const p = M._malloc(bytes.length);
    M.HEAPU8.set(bytes, p);
    try {
      let r = M._sg_open(p, bytes.length);
      if (r) throw new Error(M.UTF8ToString(M._sg_error(r)));
      if (e.data.wantThumb && M._sg_thumb() === 0) {
        const tp = M._sg_thumb_data(), ts = M._sg_thumb_size();
        const thumb = M.HEAPU8.slice(tp, tp + ts).buffer;
        self.postMessage({ id, stage: "thumb", thumb, flip: M._sg_flip() }, [thumb]);
      }
      const want = e.data.recover || null;
      M._sg_recover(want ? 1 : 0);
      r = M._sg_develop(cmd === "thumb" ? 1 : 0);
      if (r) throw new Error(M.UTF8ToString(M._sg_error(r)));
      const w = M._sg_width(), h = M._sg_height();
      const pixels = new Uint16Array(M.HEAPU16.buffer, M._sg_pixels(), w * h * 3).slice();
      const meta = JSON.parse(M.UTF8ToString(M._sg_meta()));
      // LibRaw が読めなかった ISO・シャッター・絞りを、ファイルから直に読んで補う（夜の明るさの決まりに要る）
      if (!(meta.iso > 0) || !(meta.shutter > 0) || !(meta.aperture > 0)) {
        const s = shotInfo(bytes);
        for (const k of ["iso", "shutter", "aperture"]) if (!(meta[k] > 0) && s[k] > 0) meta[k] = s[k];
      }
      if (want) meta.span = rawSpan(bytes); // 生データの刻みの数（光がほとんど届いていない所の見分けに使う）
      // 緑が上限を超えた量の地図（フラッシュの白い板の陰影を戻すのに使う。無ければ null）
      const op = M._sg_over(), ow = M._sg_over_w(), oh = M._sg_over_h();
      const over = op && cmd !== "thumb" ? M.HEAPU8.slice(op, op + ow * oh) : null;
      const tp2 = M._sg_tint(), tw2 = M._sg_tint_w(), th2 = M._sg_tint_h();
      const tint = over && tp2 ? M.HEAPU8.slice(tp2, tp2 + tw2 * th2 * 2) : null;
      const small1 = makeSmall(pixels, w, h);
      let white = null;
      if (want && M._sg_rec_ready()) {
        if (want.fw && meta.light) white = flashWhite(meta.light, want.fw, roomShare(small1.small, small1.sw, meta.light, want.ap0ToSrgb, meta, want.ev), (a, b) => {
          const q = M._sg_rec_probe(a, b);
          return new Float32Array(M.HEAPU8.buffer, q, M._sg_rec_probe_n() * 3).slice();
        });
        M._sg_rec_make(white ? white.gr : 1, white ? white.gb : 1);
      }
      // 画素が斜めに並ぶ機種（古いフジなど）は、拾い直しの画の縦横が写真と合わないので使わない
      const rw = M._sg_rec_w(), rh = M._sg_rec_h(), rp = Math.abs(rw / w - rh / h) < 0.01 ? M._sg_rec() : 0, rf = M._sg_rec_full(), rm = M._sg_rec_mat();
      const rec = rp && cmd !== "thumb" ? { map: new Uint32Array(M.HEAPU8.buffer, rp, rw * rh).slice(), full: rf ? M.HEAPU8.slice(rf, rf + rw * rh) : null, w: rw, h: rh, toAces: Array.from(new Float32Array(M.HEAPU8.buffer, rm, 9)), white } : null;
      if (cmd === "thumb") {
        // 一覧の小さな画: 長い辺を size に縮めた光の量の画（0〜1 の浮動小数点）と、露光量の自動合わせ用の値
        const size = e.data.size || 384, s = size / Math.max(w, h);
        const tw = Math.max(1, Math.round(w * s)), th = Math.max(1, Math.round(h * s));
        const sr = rp ? { ...shrinkRec(new Uint32Array(M.HEAPU8.buffer, rp, rw * rh), rf ? new Uint8Array(M.HEAPU8.buffer, rf, rw * rh) : null, rw, rh, tw, th), w: tw, h: th, toAces: Array.from(new Float32Array(M.HEAPU8.buffer, rm, 9)), white } : null;
        M._sg_close();
        const thumb = shrink(pixels, w, h, tw, th), { small, key } = small1;
        const msg = { id, stage: "done", thumb, tw, th, small, key, meta }, move = [thumb.buffer, small.buffer];
        if (sr) { msg.rec = sr; move.push(sr.map.buffer); if (sr.full) move.push(sr.full.buffer); }
        self.postMessage(msg, move);
        return;
      }
      M._sg_close();
      const { small, sw, sh, key } = small1;
      const msg = { id, stage: "done", pixels, w, h, meta, small, sw, sh, key, over, ow, oh, tint, tw: tw2, th: th2 };
      const move = over ? [pixels.buffer, small.buffer, over.buffer] : [pixels.buffer, small.buffer];
      if (rec) { msg.rec = rec; move.push(rec.map.buffer); if (rec.full) move.push(rec.full.buffer); }
      self.postMessage(msg, move);
    } finally {
      M._free(p);
    }
  } catch (err) {
    self.postMessage({ id, stage: "error", error: String((err && err.message) || err) });
  }
};

// 面積で平均して縮める（光の量、0〜1）
function shrink(px, w, h, sw, sh) {
  const small = new Float32Array(sw * sh * 3);
  for (let y = 0; y < sh; y++) {
    const y0 = Math.floor((y * h) / sh), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / sh));
    for (let x = 0; x < sw; x++) {
      const x0 = Math.floor((x * w) / sw), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / sw));
      let r = 0, g = 0, b = 0;
      for (let yy = y0; yy < y1; yy++) {
        let i = (yy * w + x0) * 3;
        for (let xx = x0; xx < x1; xx++, i += 3) {
          r += px[i];
          g += px[i + 1];
          b += px[i + 2];
        }
      }
      const n = (y1 - y0) * (x1 - x0) * 65535, o = (y * sw + x) * 3;
      small[o] = r / n;
      small[o + 1] = g / n;
      small[o + 2] = b / n;
    }
  }
  return small;
}

// 拾い直した光の画（1 画素 32 ビット = 赤・緑・青 9 ビットずつ＋桁 5 ビット）と、飛んだ印を、面積で平均して縮める
function shrinkRec(px, full, w, h, sw, sh) {
  const map = new Float32Array(sw * sh * 3), fo = full ? new Uint8Array(sw * sh) : null, P = Float32Array.from({ length: 32 }, (_, i) => 2 ** (i - 24));
  for (let y = 0; y < sh; y++) {
    const y0 = Math.floor((y * h) / sh), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / sh));
    for (let x = 0; x < sw; x++) {
      const x0 = Math.floor((x * w) / sw), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / sw)), n = (y1 - y0) * (x1 - x0), o = y * sw + x;
      let r = 0, g = 0, b = 0, f = 0;
      for (let yy = y0; yy < y1; yy++) for (let i = yy * w + x0, q = yy * w + x1; i < q; i++) {
        const v = px[i], k = P[v >>> 27];
        r += (v & 511) * k;
        g += ((v >>> 9) & 511) * k;
        b += ((v >>> 18) & 511) * k;
        if (full) f += full[i];
      }
      map[o * 3] = r / n;
      map[o * 3 + 1] = g / n;
      map[o * 3 + 2] = b / n;
      if (fo) fo[o] = Math.round(f / n);
    }
  }
  return { map, full: fo };
}

// 露光量の自動合わせに使う小さな画と、光の量の対数平均（key）
function makeSmall(px, w, h) {
  const sw = SMALL_W, sh = Math.max(1, Math.round((h * sw) / w));
  const small = shrink(px, w, h, sw, sh);
  let sl = 0, cnt = 0;
  for (let i = 0; i < small.length; i += 3) {
    const v = 0.3439664543 * small[i] + 0.7281661034 * small[i + 1] - 0.0721325427 * small[i + 2];
    if (v > 0) {
      sl += Math.log(Math.max(v, 1e-6));
      cnt++;
    }
  }
  return { small, sw, sh, key: cnt ? Math.exp(sl / cnt) : 0.18 };
}
