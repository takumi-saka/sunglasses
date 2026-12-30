// 写ルンです「あの頃の写り」（2026-12-27）。UT.setFilmLook("ano") の時だけ動く。ほかの写り（前の写り・本物寄せ・色うすめ）の描き方には触らない。
// 中身は、2026-11-15 夜の版（コミット 7c2f5f4）の写ルンですの式を、1 字も変えずに持ってきた物（utsurun.js の決まりの値と統計、shaders.js の FS_UTS_* の 5 つ、engine.js の描く順）。
// 本人が気に入っていた頃の写り（黒と暗い所が緑へ寄り、真ん中の明るさが黄色く、赤は濃く残る）。あとの版の直し（あふれた所の直し・フラッシュの色の直し・本物の数字への寄せ直し）は入っていない。
// Engine（engine.js）の部品（_pass・_rt・_give・_blur・_release）を借りて動く。作り直す時は _work/写ルンです/あの頃_20261227/tsukuru_ano.py
import * as C from "./color.js";
import { fragment as fs } from "./shaders.js";

// ---------- ここから、あの頃の utsurun.js のまま ----------
export const CAM = { t: 1 / 140, N: 10, focal: 32 };
// 富士 SUPERIA X-TRA 400 の公式の線から読んだ値（仮の土台。中のフィルムの銘柄は公表が無い）
export const FILM = { gamma: [0.645, 0.69, 0.715], x0: -2.73, toe: 0.25, dmax: 2.7, xgray: -1.6, rms: 0.004 };
export const GRAY = Math.pow(10, FILM.xgray); // 18% の灰色がちょうどよく写る光の量（lux 秒）

// 決まり v7（_work/写ルンです/決まり_v7.json。お手本の写真の数字に合わせて決めた値）
export const P = {
  cal: 0.0, vig: 0.34, flare: 0.05899944388504911, blur: [0.55, 2.2],
  mix: 0.033778077048339177, gb: 0.04, rg: 0.0, bg: 0.0, sharp: 0.5,
  grain: 2.35, grain_rho: 0.5, toe_d: [-0.04151081452044375, -0.08614265828803996],
  wm: 0.5, hi_off: 0.45, kd: 0.9, lift_max: 0.8744212962962958, dark_max: 1.2, bias: -0.0004220561119493123,
  kc: 0.45, kc_max: 0.2, crange: 0.6, cmax: 1.6,
  range: 2.6, s: 1.2729885029297487, e0: -0.1103631455373254, nu: 0.21525091350431153,
  rng_rb: [0.0035504287350343233, 0.4932813362833631], sat: 0.7115008110329925,
  warm: [-0.023125444165213636, -0.010393906437545702], hi_cap: [0.5, 0.65],
  // 色の研究（2026-11-15）。今のお手本とは別の出どころの本物 167 枚（18 サイト）を主に、場面ごとの色の数字に合わせた値
  // （_work/写ルンです/色の研究_20261115/合わせた記録/値_主はほかの出どころ_p0.json）
  // sep: ネガの上での色の分かれ方の倍率。fin: 印画紙のあとの色の仕上げ（shaders.js の finishColor）。並びは
  //   [0-5] 色のない物に足す色（Oklab の a, b。0.004 倍して足す）: 暗い所 a, b／中くらい a, b／明るい所 a, b
  //   [6-8] 鮮やかさの倍率: 暗い所／中くらい／明るい所　[9] 明るい青の色あいの回し（度）　[10] 明るい青の鮮やかさ
  //   [11] 明るい橙の回し　[12] 暗い橙の回し　[13] 緑の回し　[14] 緑の鮮やかさ
  sep: 1.3, fin: [-3.43, -2.95, -2.02, -3.24, 3.35, -2.46, 1.135, 0.927, 0.555, 5.65, 0.622, 7.1, 19.41, 4.18, 1.252],
};
// ネガの濃さごとの粒の強さ（濃さ 0〜2.4 を 0.05 刻みにした 49 点。薄い所ほど強く、濃い所（明るい所）は弱い）
export const GRAIN_SHAPE = Float32Array.of(1.35, 1.3167, 1.2833, 1.25, 1.3429, 1.4357, 1.5286, 1.6214, 1.7143, 1.8071, 1.9, 2.0, 2.1, 2.2, 2.3, 2.4, 2.5, 2.225, 1.95, 1.675, 1.4, 1.2433, 1.0867, 0.93, 0.8845, 0.8391, 0.6833, 0.5, 0.3722, 0.2625, 0.225, 0.1875, 0.15, 0.1481, 0.1462, 0.1444, 0.1425, 0.1406, 0.1388, 0.1369, 0.135, 0.1331, 0.1312, 0.1294, 0.1275, 0.1256, 0.1237, 0.1219, 0.12);

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const mul3 = (m, r, g, b) => [m[0] * r + m[1] * g + m[2] * b, m[3] * r + m[4] * g + m[5] * b, m[6] * r + m[7] * g + m[8] * b];
const mm3 = (x, y) => {
  const o = new Array(9);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = x[r * 3] * y[c] + x[r * 3 + 1] * y[3 + c] + x[r * 3 + 2] * y[6 + c];
  return o;
};
const inv3 = (m) => {
  const [a, b, c, d, e, f, g, h, i] = m, A = e * i - f * h, B = f * g - d * i, Cc = d * h - e * g, det = a * A + b * B + c * Cc;
  if (!(Math.abs(det) > 1e-9)) return null;
  return [A / det, (c * h - b * i) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, (c * d - a * f) / det, Cc / det, (b * g - a * h) / det, (a * e - b * d) / det];
};

// 層の色の混ざりの行列（行 = 層）
export function mixMatrix(Q = P) {
  const m = Q.mix, M = [1 + 2 * m, -m, -m, -m, 1 + 2 * m, -m, -m, -m, 1 + 2 * m];
  M[4] -= Q.gb; M[5] += Q.gb; M[0] -= Q.rg; M[1] += Q.rg; M[8] -= Q.bg; M[7] += Q.bg;
  return M;
}

// 元の画（ACES AP0、端末が決めた白）→ 昼の光の白の sRGB の原色（光の量に比例）。
// フィルムは昼の光に合わせて作ってあり、撮る時に白を合わせない。電球の下は橙に、日かげは青く写る
// white: 白として扱う光（昼の光を 1 とした、センサーの色ごとの比）。省くと昼の光
export function toDaylightSrgb(light, ap0ToSrgb, white = [1, 1, 1]) {
  if (!light || !Array.isArray(light.ratio) || !Array.isArray(light.cam) || light.cam.length !== 9) return ap0ToSrgb;
  const r = light.ratio.map((v, i) => v / white[i]), camInv = inv3(light.cam);
  if (!camInv || !(r[0] > 0 && r[1] > 0 && r[2] > 0)) return ap0ToSrgb;
  const m = mm3(mm3(mm3(light.cam, [r[0], 0, 0, 0, r[1], 0, 0, 0, r[2]]), camInv), ap0ToSrgb);
  return m.some((v) => !Number.isFinite(v)) ? ap0ToSrgb : m;
}

// 元の画の値（センサーがあふれる量 = 1）→ フィルムに当たる光の量（lux 秒）の倍率。
// 写ルンですは明るさを合わせないので、場面の本当の明るさで決まる。
// 撮った時の感度・シャッター・絞りが分からない写真（JPEG など）は、画面の平均が灰色に写る量と置く。
// 暗い場面（DARK）: 本物は暗い室内でフラッシュ無しだとほぼ写らない（緑がかった黒いコマになる）。
// アプリでは写真にならないので、画面の平均が「ちょうどよく写る量の floor 倍」より少ない時は、そこまで光を足したことにする
// （スマホが明るさを合わせて撮った画を、そのままフィルムに当てる）。明るい外は、本当の光の量のほうが多いので変わらない。
// floor は、粒の細かさで決めた（2026-11-15）: 光が少ないとネガが薄くなり、粒が粗く出る。明るい外のコマは平均が 6 倍くらい。
// print = 光を足したコマを、写真屋の機械が暗めに焼く量（log10。足す前と同じ明るさの仕上がりにそろえる）
export const DARK = { floor: 3, print: 0.1 };
// フラッシュをたいた写真（2026-11-15）: 明るい所（フラッシュが当たった所）を基準に光の量を決め、届かない所は黒いまま残す。
// hi = 元の画の明るい所（上から 5%）を、ちょうどよく写る量の何倍に置くか。
// lift = 元の画の値をどこまで持ち上げてよいか（元の画の 18% の灰色が、ちょうどよく写る量の何倍までか）。
// liftMax = 写真屋の機械が、薄いネガを明るく焼く量の上限（log10。ふつうのコマは P.lift_max）。print は DARK と同じ意味
export const FLASH = { hi: 16, lift: 32, liftMax: 0.3, print: 0.2 };
// スマホのフラッシュ（白い LED）の光の色。昼の光を 1 とした、センサーの色ごとの比（赤・緑・青）。
// フラッシュの写真は、この光を白として写す（昼の光を白にすると緑がかる）。周りの明かり（電球など）は、その色のまま写る。
// 端末が決めた白（撮る前の周りの明かりに合っていることがある）にはよらない。値は Xiaomi 17 Ultra のフラッシュの写真 6 枚のまん中
export const FLASH_WHITE = [0.873, 1, 0.938];
// 確かめ用（dev/check.html から値を差し替える。アプリでは空のまま）
export const TUNE = {};
const dark = () => ({ ...DARK, ...(TUNE.dark || {}) }), flashOf = () => ({ ...FLASH, ...(TUNE.flash || {}) });

// 元の画の明るい所（上から 5% の所の明るさ）。小さな画（幅 160）から出す
export function brightOf(small) {
  if (!small || !small.length) return 0;
  const n = small.length / 3, y = new Float32Array(n);
  for (let i = 0; i < n; i++) y[i] = 0.3439664498 * small[i * 3] + 0.7281660966 * small[i * 3 + 1] - 0.0721325464 * small[i * 3 + 2];
  return percentile(y.sort(), 95);
}

// k = 光の量の倍率。lifted = 光を足した度合い（0 = 本当の光の量のまま。本当の光の量の 6 倍より多く足したコマで 1）
export function exposureOf(image, flash = false, Q = P) {
  const m = image.meta || {}, even = GRAY / Math.max(image.key || 0.18, 1e-6);
  if (!(image.kind === "raw" && m.iso > 0 && m.shutter > 0 && m.aperture > 0)) return { k: even, lifted: 0 };
  const real = (78 / m.iso) * (CAM.t / m.shutter) * Math.pow(m.aperture / CAM.N, 2) * Math.pow(10, Q.cal);
  const F = flashOf(), hi = flash ? brightOf(image.small) : 0;
  const floor = hi > 0 ? Math.min((GRAY * F.hi) / hi, (GRAY / 0.18) * F.lift) : even * dark().floor;
  return { k: Math.max(real, floor), lifted: clamp(Math.log(floor / real) / Math.log(6), 0, 1) };
}

// 写真屋の機械の決まり。光を足したコマだけ、足した度合いに応じて焼きの明るさを変える（境目で仕上がりが急に変わらない）
export function rules(flash, lifted, Q = P) {
  if (!(lifted > 0)) return Q;
  const F = flashOf(), print = (flash ? F.print : dark().print) * lifted;
  return { ...Q, bias: Q.bias - print / Q.kd, lift_max: flash ? Q.lift_max + (Math.min(Q.lift_max, F.liftMax) - Q.lift_max) * lifted : Q.lift_max };
}

// センサーのノイズを消す強さ（0〜1）。撮った時の感度で決める。明るい外（感度が低い）は 0 で、何も変えない
// sigma = ノイズの大きさの見積もり（光の量の平方根の上で）。感度と、持ち上げた量の平方根に比例する
export const NR = { from: 300, full: 2400, c: 0.03, max: 0.3 };
export function noiseSigma(meta, k) {
  return clamp(NR.c * Math.sqrt((k / GRAY) * ((meta && meta.iso) || 100) / 100), 0.02, NR.max);
}
export function noiseAmount(meta) {
  const iso = meta && meta.iso;
  if (!(iso > NR.from)) return 0;
  return clamp(Math.log(iso / NR.from) / Math.log(NR.full / NR.from), 0, 1);
}

// 写ルンですの画角（32mm 相当・3:2）の切り抜き。ratio = 撮ったレンズの焦点距離 ÷ 32（メインの 23mm なら 23/32。1 なら縦横の比だけ）
export function frameCrop(w, h, ratio = 1) {
  const k = clamp(ratio, 0.05, 1), cw = w * k, ch = h * k;
  let nw, nh;
  if (cw >= ch) {
    nh = Math.min(ch, (cw * 2) / 3);
    nw = Math.min(cw, (nh * 3) / 2);
  } else {
    nw = Math.min(cw, (ch * 2) / 3);
    nh = Math.min(ch, (nw * 3) / 2);
  }
  return { cx: 0.5, cy: 0.5, w: nw / w, h: nh / h, angle: 0 };
}

// ネガの濃さ（素の濃さより上の分）。h = 光の量（灰色 = 1）を層の混ざりに通したあとの 3 つ
function density(h, Q) {
  const d = [0, 0, 0], td = [Q.toe_d[0], 0, Q.toe_d[1]];
  for (let c = 0; c < 3; c++) {
    const x = Math.log10(Math.max(h[c] * GRAY, 1e-7));
    const t = (x - FILM.x0 - td[c]) / FILM.toe;
    const v = FILM.gamma[c] * FILM.toe * (Math.max(t, 0) + Math.log10(1 + Math.pow(10, -Math.abs(t))));
    d[c] = v / Math.cbrt(1 + Math.pow(v / FILM.dmax, 3));
  }
  return d;
}

function percentile(sorted, q) {
  const p = (q / 100) * (sorted.length - 1), i = Math.floor(p), j = Math.min(i + 1, sorted.length - 1);
  return sorted[i] + (sorted[j] - sorted[i]) * (p - i);
}

// コマごとの統計（写真屋の機械が、コマ全体を見て決める量）。
// small: 元の画を小さくした物（AP0、光の量に比例、sw×sh）。cropToSrc: 切り抜きの中の位置 → 元の画の位置。
// toRgb・k: toDaylightSrgb と exposureScale の値。aspect: 切り抜きの横 ÷ 縦。exposure: 露出のつまみ（段。プリントを明るく・暗く焼く）
// 返す物: flare（かぶりとして全体に足す光の量、灰色 = 1）、gain（薄いネガの明暗を引き伸ばす倍率）、
//         offset（明るさと色の合わせ。log10、3 色）、shift・col・key（確かめ用）
export function frameStats(small, sw, sh, cropToSrc, toRgb, k, aspect, exposure = 0, Q = P) {
  const GW = aspect >= 1 ? 96 : 64, GH = aspect >= 1 ? 64 : 96, n = GW * GH;
  const H = new Float32Array(n * 3), M = mixMatrix(Q), kk = k / GRAY;
  const r2den = (aspect * aspect) / 4 + 0.25;
  const sum = [0, 0, 0];
  for (let j = 0; j < GH; j++) {
    for (let i = 0; i < GW; i++) {
      const u = (i + 0.5) / GW, v = (j + 0.5) / GH;
      const sx = clamp((cropToSrc[0] * u + cropToSrc[1] * v + cropToSrc[2]) * sw - 0.5, 0, sw - 1);
      const sy = clamp((cropToSrc[3] * u + cropToSrc[4] * v + cropToSrc[5]) * sh - 0.5, 0, sh - 1);
      const xa = Math.floor(sx), ya = Math.floor(sy), xb = Math.min(xa + 1, sw - 1), yb = Math.min(ya + 1, sh - 1), fx = sx - xa, fy = sy - ya;
      const at = (x, y, c) => small[(y * sw + x) * 3 + c];
      const ap0 = [0, 1, 2].map((c) => (at(xa, ya, c) * (1 - fx) + at(xb, ya, c) * fx) * (1 - fy) + (at(xa, yb, c) * (1 - fx) + at(xb, yb, c) * fx) * fy);
      const rgb = mul3(toRgb, ap0[0], ap0[1], ap0[2]);
      // zf（安定版だけ）: 青い層の床。橙の光では sRGB の青がマイナスに振れるが、フィルムの層にマイナスは無いので、目で見た青の量（XYZ の Z）の zf 倍より下にしない
      if (Q.zf) rgb[2] = Math.max(rgb[2], Q.zf * (0.01773 * rgb[0] + 0.10948 * rgb[1] + 0.87296 * rgb[2]));
      const r2 = ((u - 0.5) * (u - 0.5) * aspect * aspect + (v - 0.5) * (v - 0.5)) / r2den;
      const f = kk / Math.pow(1 + Q.vig * r2, 2);
      for (let c = 0; c < 3; c++) {
        const hv = Math.max(rgb[c], 0) * f;
        H[(j * GW + i) * 3 + c] = hv;
        sum[c] += hv;
      }
    }
  }
  const flare = sum.map((s) => (Q.flare * s) / n);
  // 18% の灰色がちょうどよく写った時を 0 とした、光の量の見積もり（log10）
  const lum = new Float32Array(n), td = [Q.toe_d[0], 0, Q.toe_d[1]], chan = [0, 0, 0];
  let ws = 0, wl = 0;
  for (let j = 0; j < GH; j++) {
    for (let i = 0; i < GW; i++) {
      const p = j * GW + i, h = [H[p * 3] + flare[0], H[p * 3 + 1] + flare[1], H[p * 3 + 2] + flare[2]];
      const mh = mul3(M, h[0], h[1], h[2]);
      // mg（安定版だけ）: 層の混ざりで引く量の守り。その層に当たった光の mg 倍より下にしない
      if (Q.mg) for (let c = 0; c < 3; c++) mh[c] = Math.max(mh[c], Q.mg * h[c]);
      const d = density(mh, Q), e3 = [0, 0, 0];
      let l = 0;
      for (let c = 0; c < 3; c++) {
        const e = d[c] / FILM.gamma[c] + FILM.x0 + td[c] - FILM.xgray;
        chan[c] += e;
        l += e / 3;
        e3[c] = e;
      }
      // lum_spread（安定版だけ）: 明るさの見積もりで、いちばん多い色からこの値（log10）より下の色は、そこまで有るものとして数える。
      // 青がほとんど写らない電球色のコマを「暗いコマ」と見誤って、赤を焼きすぎるのを止める
      if (Q.lum_spread != null) {
        const top = Math.max(e3[0], e3[1], e3[2]) - Q.lum_spread;
        l += ((Math.max(e3[0], top) + Math.max(e3[1], top) + Math.max(e3[2], top)) / 3 - l) * (Q.lum_w ?? 1); // lum_w = 効かせる割合（anoStats が決める）
      }
      lum[p] = l;
      const wt = Math.exp(-(Math.pow((i - GW / 2) / (GW / 2), 2) + Math.pow((j - GH / 2) / (GH / 2), 2)) * 0.8); // まん中を重く見る
      ws += wt;
      wl += wt * l;
    }
  }
  const sorted = Float32Array.from(lum).sort();
  const mean = wl / ws, p5 = percentile(sorted, 5), p95 = percentile(sorted, 95), p99 = percentile(sorted, 99);
  // 暗い背景（ほぼ光が当たっていない所）が画面に占める度合い（3 割で 1。夜のフラッシュのコマで 1 になる）
  const floor = FILM.x0 - FILM.xgray;
  let dark = 0;
  for (let p = 0; p < n; p++) if (lum[p] < floor + 0.3) dark++;
  const dk = Math.min(dark / n / 0.3, 1);
  let key = Q.wm * mean + (1 - Q.wm) * (p95 - Q.hi_off);
  // hi_knee（安定版だけ）: [明るい所が平均をどれだけ上回るまで、今までどおりに見るか（log10）, それを超えた分に掛ける割合]。
  // 空や窓が明るく、手前が暗いコマ（明暗の幅が広いコマ）を、明るい所に合わせて暗く焼きすぎるのを止める。
  // 明暗の幅がふつうのコマ（焼肉など）・全体が明るい外のコマは変わらない。暗い背景のコマ（夜のフラッシュ）は、背景の度合いに応じて今までどおりに戻す
  // hi_mid（安定版だけ）: [ここまでは変えない, ここから今までどおり]。画面のまん中（縦横とも中央の 1/3）が明るい物で占められている割合 cb で決める。
  // 映画館のスクリーン・近くの手・白い皿のように、明るい物が主役のコマ（まん中に写る）は、今までどおり明るい所に合わせて焼く。窓や空は端に写るので、ここには掛からない（中央重点の測り方）
  let cb = 0, keep = dk;
  if (Q.hi_knee) {
    const thr = mean + Q.hi_off + Q.hi_knee[0];
    let m = 0, c = 0;
    for (let j = Math.floor(GH / 3); j < Math.ceil((GH * 2) / 3); j++) {
      for (let i = Math.floor(GW / 3); i < Math.ceil((GW * 2) / 3); i++) {
        m++;
        if (lum[j * GW + i] > thr) c++;
      }
    }
    cb = c / m;
    if (Q.hi_mid) keep = Math.max(dk, clamp((cb - Q.hi_mid[0]) / (Q.hi_mid[1] - Q.hi_mid[0]), 0, 1));
  }
  if (Q.hi_knee) {
    const ex = p95 - Q.hi_off - mean, e0 = Q.hi_knee[0], r = 1 + (Q.hi_knee[1] - 1) * (1 - keep);
    if (ex > e0) key = mean + (1 - Q.wm) * (e0 + (ex - e0) * r);
  }
  let shift = clamp(Q.kd * (key - Q.bias), -Q.lift_max, Q.dark_max);
  if (Q.hi_cap) {
    // 白飛びの守り: いちばん明るい所（上位 1%）が決めた値より明るく仕上がらないように、コマ全体を暗くする。
    // 暗い背景（ほぼ光が当たっていない所）が画面の 3 割を超えたコマ（夜のフラッシュ）では、強く守る
    const cap = Q.hi_cap[1] + (Q.hi_cap[0] - Q.hi_cap[1]) * dk;
    // hi_cap_w（安定版だけ）: 白飛びの守りを効かせる割合（1 で今までどおり、全部守る）。空や窓まで守ろうとして、手前の物が黒く沈むのを止める。
    // 暗い背景のコマ（夜のフラッシュ。白い皿が飛びやすい）は、背景の度合いに応じて 1 に戻し、今までどおり守る
    const need = p99 - cap;
    if (Q.hi_cap_w == null) shift = Math.max(shift, need);
    else if (need > shift) shift += (need - shift) * (Q.hi_cap_w + (1 - Q.hi_cap_w) * keep);
  }
  const all = (chan[0] + chan[1] + chan[2]) / 3 / n;
  let col = chan.map((s) => clamp(Q.kc * (s / n - all), -Q.kc_max, Q.kc_max)), ov = 0;
  // kc_over・kc_gate・sep_cast・rot_cast（安定版だけ）: 色の片寄りが、機械の合わせの上限（kc_max / kc）を超えたコマだけに効く直し。
  // kc_over = 超えた分を直す強さ [多すぎる色を引く, 足りない色を足す]。kc_gate = 赤（青）が多すぎる分は、緑と反対側の色の差がこの値より大きい時だけ直す
  // sep_cast = [色かぶりの強いコマでの色の分かれ方, そこまで下がり切る「超えた分」, 下げた分だけ暗くなるのを焼きで戻す量]。rot_cast = 暗い所〜中くらいの赤茶色を黄の方へ回す [角度, 暗い側, 明るい側]
  if (Q.kc_over) {
    const dv = chan.map((s) => s / n - all), lim = Q.kc_max / Q.kc, ko = Q.kc_over;
    col = dv.map((d, c) => {
      // kc_free: 上限を超えても、味として残す色かぶりの量（焼肉の部屋の明かりで 0.16、トマトの夜で 0.09。これより強い色かぶりだけを直す）
      let over = Math.max(Math.abs(d) - lim - (Q.kc_free || 0), 0);
      if (d > 0 && c !== 1 && Q.kc_gate != null) over = Math.min(over, Math.max(Math.abs(dv[1] - dv[2 - c]) - Q.kc_gate, 0));
      ov = Math.max(ov, over);
      return clamp(Q.kc * d, -Q.kc_max, Q.kc_max) + (d > 0 ? ko[0] : -ko[1]) * over;
    });
  }
  const sc = Q.sep_cast, cast = sc ? clamp(ov / sc[1], 0, 1) : 0;
  // 薄いネガ（暗いコマ）は、フィルムの素の濃さを黒の床にして、明暗を引き伸ばす
  const gain = 1 + (clamp(Q.crange / Math.max(p95 - p5, 1e-3), 1, Q.cmax) - 1) * clamp(-shift / 0.5, 0, 1);
  const warm = [Q.warm[0] / 2 - Q.warm[1] / 2, Q.warm[1], -Q.warm[0] / 2 - Q.warm[1] / 2];
  const print = shift - exposure * Math.log10(2) - (sc ? (sc[2] || 0) * cast : 0);
  const st = { flare, gain, offset: [0, 1, 2].map((c) => -print - col[c] + warm[c]), shift, col, key, mean, p5, p95, p99 };
  if (sc) st.sep = Q.sep - (Q.sep - sc[0]) * cast;
  if (Q.rot_cast) st.crot = Q.rot_cast[0] * cast;
  if (Q.kc_over) st.ov = ov;
  st.cast = cast;
  st.dk = dk;
  st.cb = cb;
  return st;
}

// ---------- ここから、あの頃の shaders.js（写ルンですの 5 つ）のまま ----------
// 元の画（AP0、端末が決めた白）→ フィルムに当たる光の量（昼の光の白の sRGB の原色。18% の灰色がちょうどよく写る量 = 1）
const SRC_EXPOSE = `
uniform sampler2D uSrc;
uniform mat3 uXf;
uniform mat3 uToRgb;
uniform float uK;
void main() {
  vec3 ap0 = texture(uSrc, (uXf * vec3(vUv, 1.0)).xy).rgb;
  o = vec4(max(uToRgb * ap0, 0.0) * uK, 1.0);
}`;
export const FS_UTS_EXPOSE = fs(SRC_EXPOSE);

// センサーのノイズを消す（光の量の平方根の上で。ノイズの大きさが明るさによらず、ほぼそろう）。
// 明るさ: 近くの似た明るさの所だけでならす（輪郭は残る）。色: もっと広くならす（色の点々を消す）。uAmt = 0〜1
export const FS_UTS_NR = fs(`
uniform sampler2D uH;
uniform vec2 uTexel;
uniform float uStep;
uniform float uAmt;
uniform float uLum;   // 明るさのざらつきを消す割合（uAmt に掛ける。ふつうは 0.5、色だけならすときは 0）
uniform float uSigma;
void main() {
  vec3 c = sqrt(max(texture(uH, vUv).rgb, 0.0));
  float cl = (c.r + c.g + c.b) / 3.0;
  float sr = uSigma * 0.6;
  float wl = 0.0, sl = 0.0, wc = 0.0;
  vec3 sc = vec3(0.0);
  for (int y = -3; y <= 3; y++) {
    for (int x = -3; x <= 3; x++) {
      vec2 off = vec2(float(x), float(y));
      vec3 n = sqrt(max(texture(uH, vUv + off * uTexel * uStep).rgb, 0.0));
      float nl = (n.r + n.g + n.b) / 3.0, dl = nl - cl, r2 = dot(off, off);
      float w = exp(-r2 / 8.0 - dl * dl / (2.0 * sr * sr));
      wl += w;
      sl += w * nl;
      float w2 = exp(-r2 / 18.0 - dl * dl / (50.0 * sr * sr));
      wc += w2;
      sc += w2 * (n - nl);
    }
  }
  // 明るさのざらつきは半分だけ消す（細かい所を残す）。色の点々は全部消す
  vec3 v = max(mix(cl, sl / wl, uAmt * uLum) + mix(c - cl, sc / wc, uAmt), 0.0);
  o = vec4(v * v, 1.0);
}`);

// 粒のもと 4 つ（rgb = フィルムの層ごと、a = 3 つの層で共通）。位置ごとに決まる、正規分布の白いノイズ
export const FS_NOISE4 = fs(`
uniform vec2 uOrigin;
uniform vec2 uSize;
uniform uint uSeed;
uint hash(uint x) {
  x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16;
  return x;
}
float gauss(uint h) {
  float u1 = (float(h & 0xffffu) + 0.5) / 65536.0;
  float u2 = (float(hash(h) & 0xffffu) + 0.5) / 65536.0;
  return sqrt(-2.0 * log(u1)) * cos(2.0 * PI * u2);
}
void main() {
  ivec2 p = ivec2(floor(uOrigin + vUv * uSize));
  uint h = hash(uint(p.x) * 1973u + hash(uint(p.y) * 9277u + uSeed * 26699u));
  o = vec4(gauss(hash(h + 0x9e3779b9u)), gauss(hash(h + 0x3c6ef372u)), gauss(hash(h + 0xdaa66d2bu)), gauss(hash(h + 0x78dde6e4u)));
}`);

// レンズ（にじみ・四隅・かぶり）→ ネガの濃さ → 粒 → 写真屋の機械（明るさと色の合わせ → 印画紙の線）→ sRGB
const SRC_FILM = `
uniform sampler2D uBlurA; // 光の量を、まん中のにじみの分だけぼかした物
uniform sampler2D uBlurB; // 角のにじみの分だけぼかした物
uniform sampler2D uNoise;
uniform mat3 uToCrop;
uniform vec2 uR2;         // 画面のまん中からの離れ方（角で 1）を出す係数
uniform float uVig;
uniform vec3 uFlare;
uniform mat3 uMix;
uniform vec3 uGamma;
uniform vec3 uToeD;
uniform vec4 uFilm;       // x0, toe, dmax, xgray
uniform int uGrainOn;
uniform vec3 uGrain;      // 粒の強さ（濃さの単位）, 層ごとの分の重み, 共通の分の重み
uniform float uGrainShape[49]; // ネガの濃さごとの粒の強さ（濃さ 0〜2.4 を 0.05 刻み）
uniform float uGain;
uniform vec3 uOffset;
uniform vec3 uRange;
uniform vec3 uPaper;      // s, e0, nu
uniform float uSat;
uniform float uSep;       // ネガの上での色の分かれ方の倍率（1 でそのまま）
uniform int uFinOn;
uniform float uFin[15];   // 色の仕上げの値（並びは utsurun.js の P.fin の説明）
const float LN10 = 2.302585092994046;
// Oklab（線形 sRGB との行き来）
const mat3 OK_M1 = mat3(0.4122214708, 0.2119034982, 0.0883024619, 0.5363325363, 0.6806995451, 0.2817188376, 0.0514459929, 0.1073969566, 0.6299787005);
const mat3 OK_M2 = mat3(0.2104542553, 1.9779984951, 0.0259040371, 0.7936177850, -2.4285922050, 0.7827717662, -0.0040720468, 0.4505937099, -0.8086757660);
const mat3 OK_M2I = mat3(1.0, 1.0, 1.0, 0.3963377774, -0.1055613458, -0.0894841775, 0.2158037573, -0.0638541728, -1.2914855480);
const mat3 OK_M1I = mat3(4.0767416621, -1.2684380046, -0.0041960863, -3.3077115913, 2.6097574011, -0.7034186147, 0.2309699292, -0.3413193965, 1.7076147010);
float sst(float a, float b, float x) { float t = clamp((x - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
float hwin(float h, float a, float b, float c, float d) { return sst(a, b, h) * (1.0 - sst(c, d, h)); }
// 色の仕上げ: 本物の写ルンですの写真の集まりに合わせた、印画紙のあとの色の癖（色の研究 2026-11-15）
// (1) 色のない物の色を明るさ 3 段でずらす (2) 明るい青・明るい橙・暗い橙・緑の色あいを回す (3) 明るさごとの鮮やかさと、青・緑の鮮やかさ
vec3 finishColor(vec3 lin) {
  vec3 lab = OK_M2 * pow(max(OK_M1 * lin, 0.0), vec3(1.0 / 3.0));
  float L = lab.x;
  float wd = clamp((0.55 - L) / 0.3, 0.0, 1.0), wb = clamp((L - 0.65) / 0.25, 0.0, 1.0), wm = 1.0 - wd - wb;
  float guard = sst(0.0, 0.12, L);
  float a = lab.y + (uFin[0] * wd + uFin[2] * wm + uFin[4] * wb) * 0.004 * guard;
  float b = lab.z + (uFin[1] * wd + uFin[3] * wm + uFin[5] * wb) * 0.004 * guard;
  float C = length(vec2(a, b));
  float h = C > 1e-7 ? degrees(atan(b, a)) : 0.0;
  if (h < 0.0) h += 360.0;
  float bright = sst(0.55, 0.8, L), dark = 1.0 - sst(0.3, 0.55, L);
  float wblue = hwin(h, 185.0, 215.0, 255.0, 285.0), wwarm = hwin(h, 25.0, 50.0, 90.0, 115.0), wgreen = hwin(h, 105.0, 125.0, 150.0, 175.0);
  float h2 = radians(h + uFin[9] * wblue * bright + uFin[11] * wwarm * bright + uFin[12] * wwarm * dark + uFin[13] * wgreen);
  float k = uFin[6] * wd + uFin[7] * wm + uFin[8] * wb;
  float C2 = C * k * (1.0 + (uFin[10] - 1.0) * wblue * sst(0.45, 0.75, L)) * (1.0 + (uFin[14] - 1.0) * wgreen);
  vec3 lms = OK_M2I * vec3(L, C2 * cos(h2), C2 * sin(h2));
  return clamp(OK_M1I * (lms * lms * lms), 0.0, 1.0);
}
void main() {
  vec2 c = (uToCrop * vec3(vUv, 1.0)).xy - 0.5;
  float r2 = dot(c * c, uR2);
  vec3 H = mix(texture(uBlurA, vUv).rgb, texture(uBlurB, vUv).rgb, clamp(r2, 0.0, 1.0));
  float v = 1.0 + uVig * r2;
  H = H / (v * v) + uFlare;
  // ネガの濃さ（素の濃さより上の分）
  vec3 x = log(max(uMix * H, 3.98e-6)) / LN10 + uFilm.w;
  vec3 t = (x - uFilm.x - uToeD) / uFilm.y;
  vec3 d = uGamma * uFilm.y * (max(t, 0.0) + log(1.0 + exp(-abs(t) * LN10)) / LN10);
  d = d / pow(1.0 + pow(d / uFilm.z, vec3(3.0)), vec3(1.0 / 3.0));
  if (uGrainOn == 1) {
    vec4 n = texture(uNoise, vUv);
    // 薄い所（暗い所）ほど強く、濃い所（明るい所）は弱い。層ごとに、その濃さの値を表から引く
    vec3 g = clamp(d, 0.0, 2.4) * 20.0;
    ivec3 gi = min(ivec3(g), ivec3(47));
    vec3 gf = g - vec3(gi);
    vec3 shape = mix(vec3(uGrainShape[gi.r], uGrainShape[gi.g], uGrainShape[gi.b]), vec3(uGrainShape[gi.r + 1], uGrainShape[gi.g + 1], uGrainShape[gi.b + 1]), gf);
    d += (n.rgb * uGrain.y + n.a * uGrain.z) * uGrain.x * shape;
  }
  // 写真屋の機械: 光の量の見積もり（灰色 = 0、log10）→ 薄いネガの引き伸ばし → 明るさと色の合わせ → 印画紙
  float floorE = uFilm.x - uFilm.w;
  vec3 e = d / uGamma + uFilm.x + uToeD - uFilm.w;
  e = floorE + (e - floorE) * uGain + uOffset;
  float em = (e.r + e.g + e.b) / 3.0;
  e = em + (e - em) * uSep;
  vec3 Dp = uRange * pow(1.0 + uPaper.z * exp(uPaper.x * (e - uPaper.y) * LN10), vec3(-1.0 / uPaper.z));
  vec3 R = exp(-Dp * LN10);
  float Y = dot(R, vec3(0.2126, 0.7152, 0.0722));
  R = clamp(Y + (R - Y) * uSat, 0.0, 1.0);
  if (uFinOn == 1) R = finishColor(R);
  o = vec4(l2s(R), 1.0);
}`;
export const FS_UTS_FILM = fs(SRC_FILM);

// 写真屋の機械の輪郭強調（sRGB の値のまま）
export const FS_UTS_SHARP = fs(`
uniform sampler2D uRgb;
uniform sampler2D uBlur;
uniform float uAmt;
void main() {
  vec3 c = texture(uRgb, vUv).rgb;
  o = vec4(clamp(c + uAmt * (c - texture(uBlur, vUv).rgb), 0.0, 1.0), 1.0);
}`);

// 色あせ（2026-12-30）: 焼き上がったプリントが年月であせた色。染料が抜ける形で描く（値はお手本 1 枚から決める。何枚かを平均しない）
//   1) 色の濃さを uSat 倍（光の量で。明るさはそのまま）
//   2) 濃度 D から染料を抜く D2 = D - uD * (1 - exp(-D / uD0)) * (uK + (1 - uK) * exp(-D / uD1))
//      明るい所の傾き（1 - uD / uD0）は 0 より上に保つ（白い物の陰影が残る。明るさが逆転しない）。深い影では抜ける量が uK 倍まで減る（黒が浮かない）
//   3) 紙の色 uHi を掛ける
//   薄い所は紙の白（クリーム色）へ寄り、濃い影は青紫で残る。作り直す時は _work/色あせ_20261228/fit_nukeru2.py
export const FS_UTS_FADE = fs(`
uniform sampler2D uRgb;
uniform float uSat; // 色の濃さ（1 でそのまま）
uniform vec3 uD;    // 染料が抜ける量（濃度）
uniform vec3 uD0;   // 抜け方の曲がり
uniform vec3 uK;    // 深い影で残る抜けの割合
uniform vec3 uD1;   // 深い影へ向けて抜けが減る速さ
uniform vec3 uHi;   // 紙の色（光の量）
void main() {
  vec3 c = s2l(clamp(texture(uRgb, vUv).rgb, 0.0, 1.0));
  float y = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = clamp(vec3(y) + uSat * (c - vec3(y)), 1e-4, 1.0);
  vec3 D = -log(c) / 2.302585093;
  vec3 D2 = D - uD * (1.0 - exp(-D / uD0)) * (uK + (1.0 - uK) * exp(-D / uD1));
  o = vec4(l2s(clamp(uHi * exp(-2.302585093 * D2), 0.0, 1.0)), 1.0);
}`);

// ---------- ここから、あの頃の engine.js の描く順（this を eng に替えただけ）----------
// 安定版のシェーダー: 上の「あの頃」の文を、書き替える所だけ差し替えて作る（上の文そのものには触らない。差し替える所が見つからなければ止まる）
const patch = (src, list) => list.reduce((s, [from, to]) => {
  if (!s.includes(from)) throw new Error("uts-ano: 差し替える所が無い: " + from.slice(0, 40));
  return s.replace(from, to);
}, src);
const FS_PLUS_EXPOSE = fs(patch(SRC_EXPOSE, [
  ["uniform float uK;", `uniform float uK;
uniform float uZf;          // 青い層の床（0 で何もしない）
uniform float uOver;        // フラッシュの写真で、センサーがあふれた所の光を戻す強さ（0 で何もしない）
uniform float uOverTint;    // 戻す時に、その場所の本当の色あいをどれだけ戻すか（0 = 無色のまま）
uniform sampler2D uOverMap; // 赤・青が上限を何倍超えたか（値 = log2(倍率) ÷ 2）
uniform mat3 uOverCam;      // 元の画 → センサーの色`],
  ["  vec3 ap0 = texture(uSrc, (uXf * vec3(vUv, 1.0)).xy).rgb;", "  vec2 uv = (uXf * vec3(vUv, 1.0)).xy;\n  vec4 s4 = texture(uSrc, uv);\n  vec3 ap0 = s4.rgb;"],
  ["  o = vec4(max(uToRgb * ap0, 0.0) * uK, 1.0);", `  vec3 v = uToRgb * ap0;
  if (uZf > 0.0) v.b = max(v.b, uZf * dot(v, vec3(0.01773, 0.10948, 0.87296)));
  if (uOver > 0.0) {
    // 前の写りの「あふれた所の戻し」と同じ式（shaders.js の FS_UTS_EXPOSE）。あふれていない画素は何も変わらない
    float over = s4.a;
    vec2 rb = uOverTint > 0.0 ? exp2(2.0 * texture(uOverMap, uv).rg) : vec2(1.0);
    if (over > 1.0 || rb.x > 1.0 || rb.y > 1.0) {
      float e = pow(over, uOver);
      if (uOverTint > 0.0) {
        vec3 cam = uOverCam * ap0;
        vec2 f = e * pow(max(pow(rb, vec2(uOver)) / e, vec2(1e-3)), vec2(uOverTint));
        vec3 cam2 = cam * vec3(max(f.x, 1.0), e, max(f.y, 1.0));
        v = uToRgb * (ap0 + inverse(uOverCam) * (cam2 - cam));
        if (uZf > 0.0) v.b = max(v.b, uZf * dot(v, vec3(0.01773, 0.10948, 0.87296)));
      } else v *= e;
    }
  }
  o = vec4(max(v, 0.0) * uK, 1.0);`],
]));
const FS_PLUS_FILM = fs(patch(SRC_FILM, [
  ["const float LN10", `uniform float uMg;        // 層の混ざりで引く量の守り（0 で何もしない）
uniform vec3 uCastRot;    // 色かぶりの強いコマで、暗い所〜中くらいの赤茶色を黄の方へ回す [角度（度）, 暗い側, 明るい側]（角度 0 で何もしない）
uniform float uHueKeep;   // 色あいを、印画紙の曲線を通る前の色から取る割合（試し。0 で何もしない）
const float LN10`],
  ["  float h2 = radians(h + uFin[9] * wblue * bright + uFin[11] * wwarm * bright + uFin[12] * wwarm * dark + uFin[13] * wgreen);", `  float hh = h > 180.0 ? h - 360.0 : h;
  float wcast = uCastRot.x * sst(10.0, 35.0, hh) * (1.0 - sst(70.0, 110.0, hh)) * (1.0 - sst(uCastRot.y, uCastRot.z, L));
  float h2 = radians(h + uFin[9] * wblue * bright + uFin[11] * wwarm * bright + uFin[12] * wwarm * dark + uFin[13] * wgreen + wcast);`],
  ["void main() {", `vec3 keepHue(vec3 lin, vec3 de) {
  vec3 lab = OK_M2 * pow(max(OK_M1 * lin, 0.0), vec3(1.0 / 3.0));
  vec3 lr = OK_M2 * pow(max(OK_M1 * exp(LN10 * de), 0.0), vec3(1.0 / 3.0));
  float C = length(lab.yz), Cr = length(lr.yz);
  if (C < 1e-6 || Cr < 1e-6) return lin;
  vec2 d0 = lab.yz / C, d1 = lr.yz / Cr;
  if (dot(d0, d1) < -0.8) return lin;
  vec2 d = normalize(mix(d0, d1, uHueKeep * sst(0.0, 0.02, Cr)));
  vec3 lms = OK_M2I * vec3(lab.x, C * d);
  return clamp(OK_M1I * (lms * lms * lms), 0.0, 1.0);
}
void main() {`],
  ["  vec3 x = log(max(uMix * H, 3.98e-6)) / LN10 + uFilm.w;", "  vec3 x = log(max(max(uMix * H, uMg * H), 3.98e-6)) / LN10 + uFilm.w;"],
  ["  if (uFinOn == 1) R = finishColor(R);", `  if (uHueKeep > 0.0) {
    vec3 xr = x + uOffset / uGain;
    R = keepHue(R, xr - (xr.r + xr.g + xr.b) / 3.0);
  }
  if (uFinOn == 1) R = finishColor(R);`],
]));
export const PROGRAMS = { anoExpose: FS_UTS_EXPOSE, anoNr: FS_UTS_NR, anoNoise4: FS_NOISE4, anoFilm: FS_UTS_FILM, anoSharp: FS_UTS_SHARP, anoExposeP: FS_PLUS_EXPOSE, anoFilmP: FS_PLUS_FILM, anoFade: FS_UTS_FADE };

// ---------- 安定版「あの頃＋」（2026-12-28）。MODE.stable（写りの選びが "ano2"）の時だけ動く。「あの頃」（"ano"）は、上の式のまま（1 画素も変わらない）----------
// 「あの頃」の味（白を合わせない・赤が濃く残る・影が緑に寄る・明るい所がクリーム色）はそのままに、崩れる場面だけを直す:
//   (1) 窓や空のある写真で、手前が黒く沈む → 明るい所に合わせて暗く焼きすぎない（hi_knee・hi_cap_w）。フラッシュの写真と、暗い背景のコマは今までどおり
//   (2) 電球色の強い店で、赤とクリーム色の 2 色に潰れる → 焼肉の部屋の明かりより強い光・強い色かぶりの分だけ直す（cast・kc_free ほか）
// 焼肉・トマト・パスタ・青空など、もともと良く写るコマは「あの頃」と同じ絵になる（実際の写真で確かめた）
export const PLUS = {
  cast: [-0.12, 0.26, -0.48, 0.02],
  over: { gain: 1, tint: 0.6 }, // フラッシュの写真だけ: センサーがあふれた所（近くの白い皿・手）の光を、残った色の陰影から戻す。値は前の写りの OVER と同じ
  p: {
    hi_knee: [0.1, 0], hi_cap_w: 0.3, hi_mid: [0.25, 0.5], // hi_mid: まん中の 1/4 までが明るい物なら変えない、半分を超えたら今までどおり（映画館のスクリーン・近くの手を飛ばさない）
    kc_over: [1.0, 0.7], kc_gate: 0.25, kc_free: 0.2, sep_cast: [1.0, 0.1, 0.1], rot_cast: [25, 0.55, 0.8], lum_spread: 0.9, cast_gate: true,
  },
};
// ---------- 色あせ（2026-12-30。写りの選びが "ase"）。「あの頃＋」の描き方を土台に、年月であせたプリントの色をのせる ----------
// 土台: 色のない物に足す色（fin の頭 6 個＝影の緑・明るい所のクリーム色）は足さない。あせた色は、最後の段（FS_UTS_FADE）で付ける。赤の濃さなど、ほかの仕上げはそのまま
// fade: お手本（色あせた特急のプリント 1 枚）の、明るさごとの色に合わせた値。
//   d = 抜ける量, D0 = 抜け方の曲がり, k = 深い影で残る抜けの割合, D1 = 深い影へ向けて抜けが減る速さ, hi = 紙の色（光の量）
//   m = 明るい所に残す傾き（強くしても、白い物の陰影をこれだけは残す）, p = 強い側（t > 1）で、抜けが影まで広がる速さ
//   steps = 強さの目盛り 1〜5 の [t（抜ける強さ。1 でお手本と同じ）, s（色の濃さ）]。選んだ目盛りは MODE.level（utsurun.js の fadeLevel）
export const ASE = {
  ...PLUS,
  p: { ...PLUS.p, fin: [0, 0, 0, 0, 0, 0, ...P.fin.slice(6)] },
  fade: { d: [3.4, 3.4, 3.257494], D0: [4, 4, 4], k: [0, 0, 0.363587], D1: [1.253445, 1.353176, 4], hi: [0.781294, 0.721985, 0.528896], m: 0.15, p: 2,
    steps: [[0.6, 0.82], [0.8, 0.76], [1.0, 0.7], [1.2, 0.64], [1.4, 0.58]] },
};
export const MODE = { stable: false, fade: false, level: 3 }; // engine.js が、描く前に写りの選びから入れる
const plusOf = () => TUNE.plus || (MODE.fade ? ASE : MODE.stable ? PLUS : null); // TUNE.plus は確かめ用（dev/check.html）
// cast: 光の色の上限 [赤寄りの下限, 赤寄りの上限, 青寄りの下限, 青寄りの上限]（端末が決めた白の、緑に対する赤・青の比の自然対数）。
//       この枠の中の光（昼の外・焼肉の部屋の明かり）は、そのまま写す。枠より強い光（居酒屋の電球など）は、枠の端の色の光として写す
function castWhite(light, lim) {
  if (!light || !Array.isArray(light.ratio) || !(light.ratio[0] > 0 && light.ratio[1] > 0 && light.ratio[2] > 0)) return undefined;
  const r = light.ratio, a = Math.log(r[0] / r[1]), b = Math.log(r[2] / r[1]), a2 = clamp(a, lim[0], lim[1]), b2 = clamp(b, lim[2], lim[3]);
  return a2 === a && b2 === b ? undefined : [Math.exp(a - a2), 1, Math.exp(b - b2)];
}

// コマごとに 1 回だけ決める量（光の量の倍率・白の直し・写真屋の機械の合わせ）
export function anoStats(im, cropToSrc, ap0ToSrgb, aspect, exposure, flash, ov = null) {
  const S = plusOf(), Q = S && S.p ? { ...P, ...S.p } : P;
  // フラッシュの写真で、あふれた所の光を戻す（安定版だけ）。ov = あふれの地図を持つ画か（{ tint: 赤・青の地図もあるか }。一覧の小さい絵は地図が無いので null）。
  // 明るさの決め方（下の frameStats）は、戻す前の値のまま（暗い所は変わらない）
  let over = null;
  if (flash && ov && S && S.over && S.over.gain > 0) {
    const light = ov.tint ? im.meta && im.meta.light : null;
    const camInv = light && Array.isArray(light.cam) && light.cam.length === 9 ? inv3(light.cam) : null;
    const toCam = camInv ? mm3(camInv, ap0ToSrgb) : null;
    over = { ...S.over, toCam: toCam && toCam.every(Number.isFinite) ? toCam : null };
  }
  const white = flash ? FLASH_WHITE : S && S.cast ? castWhite(im.meta && im.meta.light, S.cast) : undefined;
  const toRgb = toDaylightSrgb(im.meta && im.meta.light, ap0ToSrgb, white), { k, lifted } = exposureOf(im, flash, Q);
  // フラッシュをたいた写真の明るさの決め方は、安定版でも今までどおり（近くの白い物を守る）
  const R = rules(flash, lifted, Q), Rf = flash && (R.hi_knee || R.hi_cap_w != null) ? { ...R, hi_knee: null, hi_cap_w: null } : R;
  const stats = (q) => frameStats(im.small, 160, Math.round(im.small.length / 480), cropToSrc, toRgb, k, aspect, exposure, q);
  let st;
  if (Rf.cast_gate) {
    // cast_gate: 色かぶりの直し（lum_spread・zf・mg）を、強い色かぶりのコマだけに効かせる。
    // まず直しなしで色の片寄りを測り、味として残す量（kc_free）を超えた度合い w（0〜1）を出す。w = 0 のコマ（焼肉・トマトなど）は、色も明るさも「あの頃」のまま
    const st1 = stats({ ...Rf, zf: 0, mg: 0, lum_spread: null }), w = st1.cast || 0, zf = (Rf.zf || 0) * w, mg = (Rf.mg || 0) * w;
    st = w > 0 ? { ...stats({ ...Rf, zf, mg, lum_w: w }), zf, mg } : { ...st1, zf: 0, mg: 0 };
  } else st = stats(Rf);
  return { toRgb, k, lifted, nr: noiseAmount(im.meta), nrSigma: noiseSigma(im.meta, k), ...st, Q, over };
}

// 切り抜きと露出のつまみが同じなら作り直さない（写真が替わったら作り直す）
export function anoFrame(eng, aspect) {
  const Pm = eng.params, im = eng.image, flash = !!Pm.flash, key = JSON.stringify([Pm.crop, Pm.exposure, aspect.toFixed(4), flash, plusOf() || 0]);
  if (eng.anoCache && eng.anoCache.key === key && eng.anoCache.im === im) return eng.anoCache;
  eng.anoCache = { key, im, ...anoStats(im, eng._cropToSrc(), eng.ap0ToSrgb, aspect, Pm.exposure, flash, im.kind === "raw" ? { tint: !!eng.overTint } : null) };
  return eng.anoCache;
}

// src: 元の画（AP0）。xf: 描く範囲の中の位置 → 元の画の位置。f: コマごとに決める量（anoStats の形）
export function anoDraw(eng, src, xf, f, VW, VH, x0, y0, bw, bh, { grain = true } = {}) {
  const Q = f.Q || P, F = FILM;
  const rt = () => eng._rt(bw, bh);
  const toCrop = [bw / VW, 0, x0 / VW, 0, bh / VH, y0 / VH, 0, 0, 1];
  let H = rt();
  const plus = Q !== P; // 安定版の時だけ、差し替えたシェーダーを使う（あの頃は、元のシェーダーのまま）
  eng._pass(plus ? "anoExposeP" : "anoExpose", H, { uSrc: src, uXf: xf, uToRgb: f.toRgb, uK: f.k / GRAY, ...(plus ? { uZf: f.zf ?? Q.zf ?? 0, uOver: f.over ? f.over.gain : 0, uOverTint: f.over && f.over.toCam ? f.over.tint : 0, uOverMap: (f.over && f.over.toCam && eng.overTint) || src, uOverCam: f.over && f.over.toCam ? f.over.toCam : [1, 0, 0, 0, 1, 0, 0, 0, 1] } : {}) });
  const scale = Math.max(VW, VH) / 1500;
  if (f.nr > 0) {
    const o = rt();
    eng._pass("anoNr", o, { uH: H, uTexel: [1 / bw, 1 / bh], uStep: Math.max(1, scale), uAmt: f.nr, uLum: 0.5, uSigma: f.nrSigma });
    eng._give(H);
    H = o;
  }
  const gc = (Q.sep ?? 1) * (Q.fin ? Q.fin[6] : 1);
  if (gc > 1 && f.nrSigma) {
    const o = rt();
    eng._pass("anoNr", o, { uH: H, uTexel: [1 / bw, 1 / bh], uStep: Math.max(1, scale) * 2, uAmt: 1 - 1 / gc, uLum: 0, uSigma: f.nrSigma });
    eng._give(H);
    H = o;
  }
  const A = eng._blur(H, Math.max(Q.blur[0] * scale, 0.3)), B = eng._blur(H, Math.max(Q.blur[1] * scale, 0.3));
  eng._give(H);
  const px = 36000 / Math.max(VW, VH), sigma = F.rms * Math.sqrt(1810 / (px * px)) * Q.grain;
  let noise = null, norm = 1;
  if (grain && sigma > 0) {
    const raw = rt(), wts = C.gaussWeights(0.55);
    eng._pass("anoNoise4", raw, { uOrigin: [x0, y0], uSize: [bw, bh], uSeed: eng.seed });
    norm = wts.reduce((s, v, i) => s + (i ? 2 : 1) * v * v, 0);
    noise = eng._blur(raw, 0.55);
    eng._give(raw);
  }
  const gy = (1 - Q.grain_rho) / (gc * gc), gz = Q.grain_rho + (1 - Q.grain_rho - gy) / 3;
  const film = rt(), den = (VW * VW + VH * VH) / 4;
  eng._pass(plus ? "anoFilmP" : "anoFilm", film, {
    ...(plus ? { uMg: f.mg ?? Q.mg ?? 0, uCastRot: [f.crot || 0, Q.rot_cast ? Q.rot_cast[1] : 0.55, Q.rot_cast ? Q.rot_cast[2] : 0.8], uHueKeep: Q.hue_keep || 0 } : {}),
    uBlurA: A, uBlurB: B, uNoise: noise || A, uToCrop: toCrop, uR2: [(VW * VW) / den, (VH * VH) / den],
    uVig: Q.vig, uFlare: f.flare, uMix: mixMatrix(Q), uGamma: F.gamma, uToeD: [Q.toe_d[0], 0, Q.toe_d[1]],
    uFilm: [F.x0, F.toe, F.dmax, F.xgray], uGrainOn: noise ? 1 : 0,
    uGrain: [sigma, Math.sqrt(gy) / norm, Math.sqrt(Math.max(gz, 0)) / norm], uGrainShape: GRAIN_SHAPE,
    uGain: f.gain, uOffset: f.offset, uRange: [Q.range + Q.rng_rb[0], Q.range, Q.range + Q.rng_rb[1]],
    uPaper: [Q.s, Q.e0, Q.nu], uSat: Q.sat, uSep: f.sep ?? Q.sep ?? 1,
    uFinOn: Q.fin ? 1 : 0, uFin: Q.fin || [0, 0, 0, 0, 0, 0, 1, 1, 1, 0, 1, 0, 0, 0, 1],
  });
  eng._release([A, B, noise]);
  let rgb = film;
  if (Q.sharp > 0) {
    const bl = eng._blur(film, scale);
    rgb = rt();
    eng._pass("anoSharp", rgb, { uRgb: film, uBlur: bl, uAmt: Q.sharp });
    eng._release([film, bl]);
  }
  const S = plusOf(), fd = S && S.fade;
  // 色あせ: 焼き上がった絵の色を、あせたプリントの色へ（輪郭強調のあと。粒もいっしょにあせる）。強さは目盛り（steps）から。確かめ用は t・s をじかに渡せる
  const [ft, fs2] = !fd ? [0, 1] : fd.steps ? fd.steps[Math.min(fd.steps.length, Math.max(1, Math.round(MODE.level) || 3)) - 1] : [fd.t || 0, fd.s || 1];
  if (fd && ft > 0) {
    // 強くしても、明るい所の傾き m は保つ（D0 を広げる）。強い側（t > 1）は、抜けを影のほうまで広げる（D1 を伸ばす）
    const o = rt(), d = fd.d.map((v) => v * ft), wide = Math.pow(Math.max(1, ft), fd.p || 0);
    eng._pass("anoFade", o, { uRgb: rgb, uSat: fs2, uD: d, uD0: fd.D0.map((v, i) => Math.max(v, d[i] / (1 - (fd.m || 0)))), uK: fd.k, uD1: fd.D1.map((v) => v * wide), uHi: fd.hi.map((v) => Math.pow(v, ft)) });
    eng._give(rgb);
    rgb = o;
  }
  return { rgb, glow: null, bloom: 0, warm: 0, used: [rgb] };
}
