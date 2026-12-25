// 写ルンです「色うすめ」（2026-12-25）。UT.setFilmLook("pale") の時だけ動く。前の写り・本物寄せの描き方には触らない。
// ねらい: 本物の写ルンですのうち、色が薄く写った時の写り（明るく抜けて、白にも影にも色かぶりが小さい。黒は少しだけ浮く）。
// 作り: 本物寄せの絵（粒・輪郭・フラッシュの落ち方はそのまま）を土台にして、
//   1) 前の写りを小さく描いた絵との「色の差」を 6 割のせる。色のはっきりした物の色あいは 3 度までしか回さない（赤い料理を桃色にしない）
//      フラッシュの写真だけ、色のもとの前の写りに「フラッシュの色の直し」（2026-12-21 の物。utsurun.js の P_PALE_FLASH と、下の palePost）をかけてから差を取る。
//      見本はこの色で作ってあった。公開中の前の写りの色のままだと、赤い食べ物・肌・木が桃色へ寄る
//   2) 色の薄い所にのっている緑・黄のかぶりを、その分だけ引く。白い所の桃色も少し引く。色のはっきりした物は触らない
//   3) 写真ごとに決めた量で明るくする。もう明るい写真と、夜のように暗い写真では弱める。フラッシュの写真は 4 割
//   4) 明るくすると黒も一緒に浮くので、ねらいの深さへ戻す（元より深くはしない）
//   5) 明るい所ほど色を薄くする（暗い所と中間の色は残す）
//   6) 粒は強めない（暗い所の持ち上げで強まる分だけを、粒のような小さい差から引く）
// 物の種類は見分けない。写真ごとに使うのは、明るい所の割合・明るさの真ん中・いちばん暗い所・フラッシュをたいたか、の 4 つだけ。
// 強さは、5 段の見本から本人が選んだ 3 番（P = 1.8）で決め打ち。数字と式のもとは、パソコンの試作（132 枚で確かめた物）と同じ。
// Engine（engine.js）の部品（_pass・_rt・_blur）を借りて動く。
import * as S from "./shaders.js";

const P = 1.8; // 抜けの強さ（見本の 1〜5 段 = 0.6／1.2／1.8／2.4／3.0）
const WORK = 1350; // 式を合わせた時の絵の大きさ（長い辺の画素）。ぼかしの大きさは、ここを基準に決める
const CELL = 4; // 色の差をならす広さ（WORK の大きさの絵で、縦横 4 画素）
const W = 0.92; // 白の止まり（これより白くしない）
const KK = 0.8, KFL = 0.4; // 明るくする量と、フラッシュの写真での割合
const LB0 = 5, LB1 = 1.5, VMIN = -0.04, VMAX = 0.08; // 黒のねらい（L = LB0 + LB1·P）と、足し引きの限り
const Y80 = ((80 + 16) / 116) ** 3; // L 80 にあたる光の量
const POST_COL = [0.26, 0.24, 11, 5]; // フラッシュの色の直し: 暖かい色を濃く・緑を薄く・橙を黄へ戻す角度・中間の明るさに足す黄み（2026-12-21 に日本のお手本 51 枚へ寄せた値）

const f1 = (v) => (Number.isInteger(v) ? v.toFixed(1) : String(v));
const arr = (a) => `float[${a.length}](${a.map(f1).join(", ")})`;
const KL = [0, 6, 12, 20, 30, 40, 50, 62, 75, 85, 92, 100]; // 明るさ L の刻み
const GA = [1.2, 2.2, 3.1, 3.2, 2.8, 2.4, 2.0, 1.6, 1.0, 0.3, 0.0, 0.0]; // 緑のかぶりの大きさ
const GB = [0.5, 1.2, 2.9, 3.5, 3.0, 2.2, 1.6, 1.4, 1.0, 0.8, 0.8, 0.8]; // 黄のかぶりの大きさ

export const SHADERS = {
  // フラッシュの色の直し（2026-12-21 に作った「フラッシュの仕上げ」の、色の所だけ。距離で落とす・四隅を落とすは入れない: 明るさは本物寄せの物を使うので要らない）。
  // 前の写りの現像は暖かい色を赤へ回しすぎるので、橙を黄へ戻す（赤は赤のまま）。暖かい色を少し濃く、緑を薄く、緑は青緑へ。暗い所は少し緑へ。
  // 中間の明るさの、色の薄い物にだけ黄みを足す（白い所・濃い色・水色〜青には足さない）
  palePost: `
uniform sampler2D uRgb;
uniform vec4 uCol;
float ss(float x, float a, float b) { float t = clamp((x - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
float bump(float h, float c, float w) { float d = abs(mod(h - c + 180.0, 360.0) - 180.0); float t = clamp(1.0 - d / w, 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
void main() {
  vec3 lab = rgb2lab(l2s(s2l(texture(uRgb, vUv).rgb)));
  float L = lab.x, C = length(lab.yz), H = C > 1e-5 ? mod(degrees(atan(lab.z, lab.y)), 360.0) : 0.0;
  float warm = clamp(bump(H, 28.0, 45.0) + bump(H, 60.0, 45.0) + bump(H, 88.0, 30.0), 0.0, 1.0);
  float keep = ss(C, 5.0, 16.0) * (1.0 - ss(L, 78.0, 92.0));
  float gg = 1.0 + keep * (uCol.x * warm - uCol.y * bump(H, 145.0, 35.0));
  float rot = keep * (uCol.z * ss(H, 26.0, 44.0) * (1.0 - ss(H, 60.0, 110.0)) - 5.0 * bump(H, 26.0, 14.0) - 6.0 * bump(H, 130.0, 16.0) + 14.0 * bump(H, 152.0, 20.0));
  float H2 = radians(H + rot), C2 = C * gg, sh = 1.0 - ss(L, 22.0, 45.0);
  float mid = ss(L, 6.0, 28.0) * (1.0 - ss(L, 60.0, 88.0)) * (1.0 - 0.7 * ss(C, 10.0, 30.0)) * (1.0 - ss(C, 8.0, 20.0) * bump(H, 210.0, 75.0));
  vec3 b = s2l(lab2rgb(vec3(L, C2 * cos(H2) - 1.8 * sh, C2 * sin(H2) + 0.6 * sh + uCol.w * mid)));
  o = vec4(clamp(l2s(b), 0.0, 1.0), 1.0);
}`,
  // 前の写りと本物寄せの、色の差（L*a*b* の a・b）。出す 1 画素の広さの中を uN×uN 点読んで、ならす
  paleDiff: `
uniform sampler2D uReal;
uniform sampler2D uOld;
uniform int uN;     // 縦横に読む点の数（1 = そのまま）
uniform vec2 uFoot; // 出す 1 画素の広さ（絵の全体を 1 として）
void main() {
  vec2 s = vec2(0.0);
  float q = 1.0 / float(uN);
  for (int j = 0; j < uN; j++) {
    for (int i = 0; i < uN; i++) {
      vec2 p = vUv + ((vec2(float(i), float(j)) + 0.5) * q - 0.5) * uFoot;
      s += rgb2lab(clamp(texture(uOld, p).rgb, 0.0, 1.0)).yz - rgb2lab(clamp(texture(uReal, p).rgb, 0.0, 1.0)).yz;
    }
  }
  o = vec4(s * q * q, 0.0, 1.0);
}`,
  // 土台: 本物寄せの絵に、前の写りの色の差を CS の割合でのせる。色のはっきりした物（濃さ 10〜25 で効き始める）は、色あいを 3 度までしか回さない
  paleBase: `
uniform sampler2D uTex;
uniform sampler2D uDiff;
uniform mat3 uToMap; // 描く範囲の中の位置 → コマごとの地図の中の位置
const float CS = 0.6, GC0 = 10.0, GC1 = 25.0, LIM = 0.0523598776;
void main() {
  vec3 R = rgb2lab(clamp(texture(uTex, vUv).rgb, 0.0, 1.0));
  vec2 ab = R.yz + CS * texture(uDiff, clamp((uToMap * vec3(vUv, 1.0)).xy, 0.0, 1.0)).xy;
  float g = smoothstep(GC0, GC1, length(R.yz)), ct = length(ab);
  if (g > 0.0 && ct > 1e-5) {
    float hr = atan(R.z, R.y), dh = mod(atan(ab.y, ab.x) - hr + PI, 2.0 * PI) - PI;
    float dh2 = mix(dh, LIM * tanh(dh / LIM), g);
    ab = ct * vec2(cos(hr + dh2), sin(hr + dh2));
  }
  o = vec4(lab2rgb(vec3(R.x, ab)), 1.0);
}`,
  // 抜け: 色かぶりを引く → 明るくして黒を戻す → 粒を強めない → 明るい所の色を薄く
  paleMix: `
uniform sampler2D uTex;  // 土台
uniform sampler2D uBlur; // 土台を少しぼかした絵（かぶりの量と、粒の見分けに使う）
uniform float uK;        // 明るくする量（1 = そのまま）
uniform float uV;        // 黒の足し引き（正 = 白い光を足す、負 = 引く）
const float W = ${f1(W)}, HK = 0.5, TG = 6.0, SH = ${f1(Math.min(1, 0.6 * P))}, WC0 = 6.0, WC1 = 16.0, KCAPA = 1.6, KCAPB = 1.3;
const float CCP = ${f1(0.12 * P)}, CL0 = 45.0, CL1 = 75.0;
const vec3 LUMA = vec3(0.2126729, 0.7151522, 0.0721750);
const float KL[12] = ${arr(KL)};
const float GA[12] = ${arr(GA)};
const float GB[12] = ${arr(GB)};
float ip12(float x, float ys[12]) {
  if (x <= KL[0]) return ys[0];
  for (int i = 1; i < 12; i++) if (x <= KL[i]) return mix(ys[i - 1], ys[i], (x - KL[i - 1]) / (KL[i] - KL[i - 1]));
  return ys[11];
}
// 黄を残す分（中間の明るさの温かみ）: L 30 までは 0、45〜70 で 1、85 から上は 0
float keepB(float L) { return L < 45.0 ? clamp((L - 30.0) / 15.0, 0.0, 1.0) : 1.0 - clamp((L - 70.0) / 15.0, 0.0, 1.0); }
// 白い所の桃色を引く上限: L 78 までは 0、90 から上で 1.2
float pinkCap(float L) { return 1.2 * clamp((L - 78.0) / 12.0, 0.0, 1.0); }
// なめらかな min（x は 0 以上）。小さい分はそのまま、大きい分は cap で頭打ち
float smin(float x, float cap) {
  if (cap < 1e-4) return 0.0;
  float t = x / cap;
  t *= t;
  return x / sqrt(sqrt(1.0 + t * t));
}
// 色かぶりを引く分（a の差・b の差）。どれも、0（残す分）を超えては引かない
vec2 castOff(vec3 c) {
  float w = SH * (1.0 - smoothstep(WC0, WC1, length(c.yz)));
  float da = smin(max(-c.y, 0.0), KCAPA * ip12(c.x, GA)) * (1.0 - smoothstep(0.0, 6.0, -c.z)); // 緑を引く（青い影ほど弱める）
  float db = smin(max(c.z - keepB(c.x), 0.0), KCAPB * ip12(c.x, GB)) * (1.0 - smoothstep(0.0, 6.0, c.y)); // 黄を引く（赤みのある物ほど弱める）
  float dp = smin(max(c.y, 0.0), pinkCap(c.x)); // 白い所の桃色を引く
  return vec2(w * (da - dp), -w * db);
}
// 明るくして、黒を戻す（線形の光で）。明るい所の色は、色ごとの形と、明るさだけを上げた形を半々に混ぜて、白へ飛ばしきらない
vec3 tone(vec3 rgb) {
  vec3 x = s2l(rgb) / W, f = uK * x / (1.0 + (uK - 1.0) * x);
  float r = uK / (1.0 + (uK - 1.0) * dot(x, LUMA));
  f = mix(f, min(x * r, vec3(1.0 / W)), HK);
  return l2s(clamp(W * (uV + (1.0 - uV) * f), 0.0, 1.0));
}
// 色の無い物の明るさ L が、tone でどこへ行くか
float greyL(float L) {
  float x = (L > 8.0 ? pow((L + 16.0) / 116.0, 3.0) : L / 903.3) / W;
  float y = clamp(W * (uV + (1.0 - uV) * (uK * x / (1.0 + (uK - 1.0) * x))), 0.0, 1.0);
  return y > 0.008856 ? 116.0 * pow(y, 1.0 / 3.0) - 16.0 : 903.3 * y;
}
void main() {
  vec3 R = rgb2lab(clamp(texture(uTex, vUv).rgb, 0.0, 1.0)), B = rgb2lab(clamp(texture(uBlur, vUv).rgb, 0.0, 1.0));
  vec3 res = R - B; // 粒と細かい模様（と、ふちの差）
  vec3 c = R;
  c.yz += castOff(B);
  c = rgb2lab(tone(lab2rgb(c)));
  // 持ち上げで細かい差が強まる所（明るさの伸びが 1 を超えた分）だけ、粒のような小さい差を引く。強いふちの差は引かない（縁取りを作らない）
  vec3 q = res / TG, small = res * exp(-0.5 * q * q);
  float l0 = max(B.x - 0.25, 0.0), l1 = min(B.x + 0.25, 100.0), amp = max((greyL(l1) - greyL(l0)) / (l1 - l0) - 1.0, 0.0);
  c.x = clamp(c.x - amp * small.x, 0.0, 100.0);
  c.yz -= amp * small.yz;
  c.yz *= 1.0 - CCP * smoothstep(CL0, CL1, c.x); // 明るい所ほど色を薄く
  o = vec4(lab2rgb(c), 1.0);
}`,
};

const I3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const mul = (a, b) => {
  const o = new Array(9);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  return o;
};
const inv = (m) => {
  const [a, b, c, d, e, f, g, h, i] = m, A = e * i - f * h, B = f * g - d * i, D = d * h - e * g, k = 1 / (a * A + b * B + c * D);
  return [A * k, (c * h - b * i) * k, (b * f - c * e) * k, B * k, (a * i - c * g) * k, (c * d - a * f) * k, D * k, (b * g - a * h) * k, (a * e - b * d) * k];
};
const ss = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const S2L = new Float32Array(256).map((_, i) => (i / 255 <= 0.04045 ? i / 255 / 12.92 : ((i / 255 + 0.055) / 1.055) ** 2.4));
const y2l = (y) => (y > 0.008856 ? 116 * Math.cbrt(y) - 16 : 903.3 * y), l2y = (l) => (l > 8 ? ((l + 16) / 116) ** 3 : l / 903.3);

// 土台の小さな絵（RGBA の 0〜255。n 画素）から、明るい所（L 80 超）の割合・明るさ L の真ん中・いちばん暗い所（光の量の下から 1% の点）
export function statsOf(px, n) {
  const Y = new Float32Array(n);
  let hi = 0;
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const y = 0.2126729 * S2L[px[j]] + 0.7151522 * S2L[px[j + 1]] + 0.072175 * S2L[px[j + 2]];
    Y[i] = y;
    if (y > Y80) hi++;
  }
  Y.sort();
  const at = (q) => {
    const p = q * (n - 1), i = Math.floor(p), t = p - i;
    return Y[i] + (Y[Math.min(i + 1, n - 1)] - Y[i]) * t;
  };
  return { a80: hi / n, lmed: y2l(at(0.5)), y01: at(0.01) };
}

// 写真ごとの量: k = 明るくする量、v = 黒の足し引き
export function amounts({ a80, lmed, y01 }, flash) {
  const k = 1 + KK * (flash ? KFL : 1) * P * (1 - ss(0.15, 0.45, a80)) * ss(22, 42, lmed);
  const x = y01 / W, y1 = (W * k * x) / (1 + (k - 1) * x); // 明るくした後の、いちばん暗い所
  const goal = Math.max(l2y(LB0 + LB1 * P), y01); // ねらいの黒。元より深くはしない
  return { k, v: Math.min(VMAX, Math.max(VMIN, (goal - y1) / (W - y1))) };
}

export class PaleLook {
  constructor(e) {
    this.e = e;
    for (const [k, v] of Object.entries(SHADERS)) e.progs[k] = e._program(S.VS, S.fragment(v), k);
  }

  // フラッシュの写真の、色のもと（前の写りの絵）にかける色の直し。O = 前の写りの絵（ここで返す）。直した絵を返す
  post(O) {
    const e = this.e, out = e._rt(O.w, O.h);
    e._pass("palePost", out, { uRgb: O, uCol: POST_COL });
    e._release([O]);
    return out;
  }

  // コマごとに 1 回だけ決める量。real・old = 本物寄せと前の写りを、同じ範囲・同じ大きさで描いた絵（粒なし）。
  // 絵は、式を合わせた大きさ（長い辺 WORK）で描いた物を渡す。小さく描いた絵どうしの差だと、物のふちで 2 つの写りの描き方がずれて、ふちに色の線が出る（2026-12-25 に確かめた）。
  // 色の差は CELL 画素ぶんの平均にならして、小さな地図にする。thumb = 一覧の小さな画（小さく描くしかないので、ふちのずれを広めにならす）
  // 返す D（色の差の地図）は、使い終わったら e._release([D]) で返す
  frame(real, old, flash, { thumb = false } = {}) {
    const e = this.e, gl = e.gl, W0 = real.w, H0 = real.h, n = Math.min(CELL, Math.max(1, Math.round((CELL * Math.max(W0, H0)) / WORK)));
    const w = Math.max(1, Math.round(W0 / n)), h = Math.max(1, Math.round(H0 / n));
    let D = e._rt(w, h);
    e._pass("paleDiff", D, { uReal: real, uOld: old, uN: n, uFoot: [1 / w, 1 / h] });
    if (thumb) {
      const b = e._blur(D, 1.2);
      e._release([D]);
      D = b;
    }
    // 土台を同じ大きさで作り、地図と同じ大きさに縮めて読む
    let X = e._rt(W0, H0);
    e._pass("paleBase", X, { uTex: real, uDiff: D, uToMap: I3 });
    if (n > 2) {
      const half = e._rt(Math.ceil(W0 / 2), Math.ceil(H0 / 2));
      e._pass("copy", half, { uTex: X, uXf: I3 });
      e._release([X]);
      X = half;
    }
    const B = e._rt(w, h, true);
    e._pass("copy", B, { uTex: X, uXf: I3 });
    e._release([X]);
    const px = new Uint8Array(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, B.fb);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    e._release([B]);
    const st = statsOf(px, w * h);
    return { D, ...st, ...amounts(st, flash) };
  }

  // 描く。R = 本物寄せの絵（使い終わったら、ここで返す）。pf = frame の結果（m0 = その時の切り抜き）、xf = 描く範囲の中の位置 → 元の画の位置、
  // k1 = 画の全体の長い辺 ÷ WORK
  draw(R, pf, xf, k1) {
    const e = this.e, X = e._rt(R.w, R.h);
    e._pass("paleBase", X, { uTex: R, uDiff: pf.D, uToMap: pf.m0 ? mul(inv(pf.m0), xf) : I3 });
    e._release([R]);
    const b = e._blur(X, Math.max(1.5 * k1, 0.3)), out = e._rt(X.w, X.h);
    e._pass("paleMix", out, { uTex: X, uBlur: b, uK: pf.k, uV: pf.v });
    e._release([X, b]);
    return out;
  }
}
export const paleK1 = (VW, VH) => Math.max(VW, VH) / WORK;
