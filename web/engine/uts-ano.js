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
      const d = density(mul3(M, h[0], h[1], h[2]), Q);
      let l = 0;
      for (let c = 0; c < 3; c++) {
        const e = d[c] / FILM.gamma[c] + FILM.x0 + td[c] - FILM.xgray;
        chan[c] += e;
        l += e / 3;
      }
      lum[p] = l;
      const wt = Math.exp(-(Math.pow((i - GW / 2) / (GW / 2), 2) + Math.pow((j - GH / 2) / (GH / 2), 2)) * 0.8); // まん中を重く見る
      ws += wt;
      wl += wt * l;
    }
  }
  const sorted = Float32Array.from(lum).sort();
  const mean = wl / ws, p5 = percentile(sorted, 5), p95 = percentile(sorted, 95), p99 = percentile(sorted, 99);
  const key = Q.wm * mean + (1 - Q.wm) * (p95 - Q.hi_off);
  let shift = clamp(Q.kd * (key - Q.bias), -Q.lift_max, Q.dark_max);
  const floor = FILM.x0 - FILM.xgray;
  if (Q.hi_cap) {
    // 白飛びの守り: いちばん明るい所（上位 1%）が決めた値より明るく仕上がらないように、コマ全体を暗くする。
    // 暗い背景（ほぼ光が当たっていない所）が画面の 3 割を超えたコマ（夜のフラッシュ）では、強く守る
    let dark = 0;
    for (let p = 0; p < n; p++) if (lum[p] < floor + 0.3) dark++;
    const cap = Q.hi_cap[1] + (Q.hi_cap[0] - Q.hi_cap[1]) * Math.min(dark / n / 0.3, 1);
    shift = Math.max(shift, p99 - cap);
  }
  const all = (chan[0] + chan[1] + chan[2]) / 3 / n;
  const col = chan.map((s) => clamp(Q.kc * (s / n - all), -Q.kc_max, Q.kc_max));
  // 薄いネガ（暗いコマ）は、フィルムの素の濃さを黒の床にして、明暗を引き伸ばす
  const gain = 1 + (clamp(Q.crange / Math.max(p95 - p5, 1e-3), 1, Q.cmax) - 1) * clamp(-shift / 0.5, 0, 1);
  const warm = [Q.warm[0] / 2 - Q.warm[1] / 2, Q.warm[1], -Q.warm[0] / 2 - Q.warm[1] / 2];
  const print = shift - exposure * Math.log10(2);
  return { flare, gain, offset: [0, 1, 2].map((c) => -print - col[c] + warm[c]), shift, col, key, mean, p5, p95, p99 };
}

// ---------- ここから、あの頃の shaders.js（写ルンですの 5 つ）のまま ----------
// 元の画（AP0、端末が決めた白）→ フィルムに当たる光の量（昼の光の白の sRGB の原色。18% の灰色がちょうどよく写る量 = 1）
export const FS_UTS_EXPOSE = fs(`
uniform sampler2D uSrc;
uniform mat3 uXf;
uniform mat3 uToRgb;
uniform float uK;
void main() {
  vec3 ap0 = texture(uSrc, (uXf * vec3(vUv, 1.0)).xy).rgb;
  o = vec4(max(uToRgb * ap0, 0.0) * uK, 1.0);
}`);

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
export const FS_UTS_FILM = fs(`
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
}`);

// 写真屋の機械の輪郭強調（sRGB の値のまま）
export const FS_UTS_SHARP = fs(`
uniform sampler2D uRgb;
uniform sampler2D uBlur;
uniform float uAmt;
void main() {
  vec3 c = texture(uRgb, vUv).rgb;
  o = vec4(clamp(c + uAmt * (c - texture(uBlur, vUv).rgb), 0.0, 1.0), 1.0);
}`);

// ---------- ここから、あの頃の engine.js の描く順（this を eng に替えただけ）----------
export const PROGRAMS = { anoExpose: FS_UTS_EXPOSE, anoNr: FS_UTS_NR, anoNoise4: FS_NOISE4, anoFilm: FS_UTS_FILM, anoSharp: FS_UTS_SHARP };

// コマごとに 1 回だけ決める量（光の量の倍率・白の直し・写真屋の機械の合わせ）
export function anoStats(im, cropToSrc, ap0ToSrgb, aspect, exposure, flash) {
  const toRgb = toDaylightSrgb(im.meta && im.meta.light, ap0ToSrgb, flash ? FLASH_WHITE : undefined), { k, lifted } = exposureOf(im, flash);
  const st = frameStats(im.small, 160, Math.round(im.small.length / 480), cropToSrc, toRgb, k, aspect, exposure, rules(flash, lifted));
  return { toRgb, k, lifted, nr: noiseAmount(im.meta), nrSigma: noiseSigma(im.meta, k), ...st };
}

// 切り抜きと露出のつまみが同じなら作り直さない（写真が替わったら作り直す）
export function anoFrame(eng, aspect) {
  const Pm = eng.params, im = eng.image, flash = !!Pm.flash, key = JSON.stringify([Pm.crop, Pm.exposure, aspect.toFixed(4), flash]);
  if (eng.anoCache && eng.anoCache.key === key && eng.anoCache.im === im) return eng.anoCache;
  eng.anoCache = { key, im, ...anoStats(im, eng._cropToSrc(), eng.ap0ToSrgb, aspect, Pm.exposure, flash) };
  return eng.anoCache;
}

// src: 元の画（AP0）。xf: 描く範囲の中の位置 → 元の画の位置。f: コマごとに決める量（anoStats の形）
export function anoDraw(eng, src, xf, f, VW, VH, x0, y0, bw, bh, { grain = true } = {}) {
  const Q = P, F = FILM;
  const rt = () => eng._rt(bw, bh);
  const toCrop = [bw / VW, 0, x0 / VW, 0, bh / VH, y0 / VH, 0, 0, 1];
  let H = rt();
  eng._pass("anoExpose", H, { uSrc: src, uXf: xf, uToRgb: f.toRgb, uK: f.k / GRAY });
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
  eng._pass("anoFilm", film, {
    uBlurA: A, uBlurB: B, uNoise: noise || A, uToCrop: toCrop, uR2: [(VW * VW) / den, (VH * VH) / den],
    uVig: Q.vig, uFlare: f.flare, uMix: mixMatrix(Q), uGamma: F.gamma, uToeD: [Q.toe_d[0], 0, Q.toe_d[1]],
    uFilm: [F.x0, F.toe, F.dmax, F.xgray], uGrainOn: noise ? 1 : 0,
    uGrain: [sigma, Math.sqrt(gy) / norm, Math.sqrt(Math.max(gz, 0)) / norm], uGrainShape: GRAIN_SHAPE,
    uGain: f.gain, uOffset: f.offset, uRange: [Q.range + Q.rng_rb[0], Q.range, Q.range + Q.rng_rb[1]],
    uPaper: [Q.s, Q.e0, Q.nu], uSat: Q.sat, uSep: Q.sep ?? 1,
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
  return { rgb, glow: null, bloom: 0, warm: 0, used: [rgb] };
}
