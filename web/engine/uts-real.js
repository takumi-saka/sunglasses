// 写ルンです「逆算の写り」（2026-12-23・下書き。UT.setFilmLook("real") の時だけ動く。ほかの写りには触らない）
//
// 見本の式: _work/写ルンです/逆算_20261222/proto4.py（設定 fs19＝フラッシュ・rj8＝フラッシュなしの RAW・hj4＝JPEG）。
// 数字は uts-real-data.js（同じ所の export_app.py が書き出す）。式を直す時は、見本を直してから書き出し直す。
//
// 流れ
//   1. 光の量（端末の白 → 明るい所の拾い直し → 全体の明るさ）……… GPU
//   2. コマごとの量（この file の analyze）……………………………………… CPU。長い辺 1350（k1 = 1）を基準にした大きさで測る
//        明るさの山・ざらつきの大きさ・部屋の明かりの割合・光の量の地図・店の機械の焼き加減・ぼけの大きさ・にじみ・紺の地図
//   3. 描く（uts-real-gl.js）……………………………………………………………… GPU。どの大きさで描いても、画の長い辺に対する割合は同じ
//
// 大きなぼかしが要る量は 2 で小さな地図にしておき、3 では「係数 × 細かい明るさ ＋ 係数」の形で当てる（縁を残すぼかしの性質）。
// だから、細かく描いても縁がにじまない。

const LR = 0.2126, LG = 0.7152, LB = 0.0722;
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const ss = (x, a, b) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
export function interp(x, xs, ys) {
  const n = xs.length - 1;
  if (x <= xs[0]) return ys[0];
  if (x >= xs[n]) return ys[n];
  let i = 0;
  while (xs[i + 1] < x) i++;
  return ys[i] + ((ys[i + 1] - ys[i]) * (x - xs[i])) / (xs[i + 1] - xs[i]);
}
const s2l = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const l2s = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);

// ---------- 地図の道具 ----------
const refl101 = (i, n) => (n === 1 ? 0 : i < 0 ? Math.min(-i, n - 1) : i >= n ? Math.max(2 * n - 2 - i, 0) : i);
const refl = (i, n) => (i < 0 ? Math.min(-i - 1, n - 1) : i >= n ? Math.max(2 * n - 1 - i, 0) : i);

// ぼかし（ガウス）。広いぼかしは、縮めてからぼかして広げる
export function gauss(src, w, h, sg) {
  if (sg < 0.05) return Float32Array.from(src);
  if (sg > 7) {
    const f = Math.max(2, Math.floor(sg / 3.5)), s = shrink(src, w, h, f), g = gauss(s.v, s.w, s.h, Math.sqrt(Math.max((sg * sg - (f * f - 1) / 12) / (f * f), 0.01)));
    return enlarge(g, s.w, s.h, w, h, f);
  }
  const r = Math.max(1, Math.round(sg * 4)), k = new Float32Array(r + 1);
  let s = 0;
  for (let i = 0; i <= r; i++) (k[i] = Math.exp((-0.5 * i * i) / (sg * sg))), (s += i ? 2 * k[i] : k[i]);
  for (let i = 0; i <= r; i++) k[i] /= s;
  const t = new Float32Array(w * h), o = new Float32Array(w * h), pad = new Float32Array(w + 2 * r);
  for (let y = 0; y < h; y++) {
    const b = y * w;
    for (let x = -r; x < w + r; x++) pad[x + r] = src[b + refl101(x, w)];
    for (let x = 0; x < w; x++) {
      let v = k[0] * pad[x + r];
      for (let i = 1; i <= r; i++) v += k[i] * (pad[x + r - i] + pad[x + r + i]);
      t[b + x] = v;
    }
  }
  for (let y = 0; y < h; y++) {
    const b = y * w;
    for (let x = 0; x < w; x++) o[b + x] = k[0] * t[b + x];
    for (let i = 1; i <= r; i++) {
      const u = refl101(y - i, h) * w, d = refl101(y + i, h) * w, q = k[i];
      for (let x = 0; x < w; x++) o[b + x] += q * (t[u + x] + t[d + x]);
    }
  }
  return o;
}

// f×f 画素の平均で縮める（端の余りは、ある分だけで平均）
export function shrink(src, w, h, f) {
  const W = Math.ceil(w / f), H = Math.ceil(h / f), v = new Float32Array(W * H), c = new Float32Array(W * H);
  for (let y = 0; y < h; y++) {
    const Y = ((y / f) | 0) * W, b = y * w;
    for (let x = 0; x < w; x++) (v[Y + ((x / f) | 0)] += src[b + x]), c[Y + ((x / f) | 0)]++;
  }
  for (let i = 0; i < v.length; i++) v[i] /= c[i];
  return { v, w: W, h: H };
}
export function enlarge(src, W, H, w, h, f) {
  const o = new Float32Array(w * h), xi = new Int32Array(w), xf = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    const p = clamp((x + 0.5) / f - 0.5, 0, W - 1);
    xi[x] = Math.min(p | 0, Math.max(W - 2, 0));
    xf[x] = p - xi[x];
  }
  const dx = W > 1 ? 1 : 0;
  for (let y = 0; y < h; y++) {
    const p = clamp((y + 0.5) / f - 0.5, 0, H - 1), y0 = Math.min(p | 0, Math.max(H - 2, 0)), t = p - y0, a = y0 * W, c = Math.min(y0 + 1, H - 1) * W, b = y * w;
    for (let x = 0; x < w; x++) {
      const i = xi[x], u = xf[x];
      o[b + x] = (src[a + i] * (1 - u) + src[a + i + dx] * u) * (1 - t) + (src[c + i] * (1 - u) + src[c + i + dx] * u) * t;
    }
  }
  return o;
}

// 四角い平均（半径 r）。足し引きで回すので、広さによらず同じ速さ
export function box(src, w, h, r) {
  r = Math.min(r, Math.min(w, h) - 1);
  const t = new Float32Array(w * h), o = new Float32Array(w * h), q = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) {
    const b = y * w;
    let s = 0;
    for (let i = -r; i <= r; i++) s += src[b + refl(i, w)];
    for (let x = 0; x < w; x++) {
      t[b + x] = s * q;
      s += src[b + (x + r + 1 < w ? x + r + 1 : refl(x + r + 1, w))] - src[b + (x - r >= 0 ? x - r : refl(x - r, w))];
    }
  }
  const s = new Float64Array(w);
  for (let i = -r; i <= r; i++) {
    const b = refl(i, h) * w;
    for (let x = 0; x < w; x++) s[x] += t[b + x];
  }
  for (let y = 0; y < h; y++) {
    const b = y * w, a = (y + r + 1 < h ? y + r + 1 : refl(y + r + 1, h)) * w, c = (y - r >= 0 ? y - r : refl(y - r, h)) * w;
    for (let x = 0; x < w; x++) {
      o[b + x] = s[x] * q;
      s[x] += t[a + x] - t[c + x];
    }
  }
  return o;
}

// 縁を残すぼかし（guided filter）の係数。仕上がり = k × 元 ＋ m
export function guide(x, w, h, r, eps) {
  const n = w * h, m = box(x, w, h, r), q = new Float32Array(n);
  for (let i = 0; i < n; i++) q[i] = x[i] * x[i];
  const v = box(q, w, h, r), k = new Float32Array(n), c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const s = Math.max(v[i] - m[i] * m[i], 0);
    k[i] = s / (s + eps);
    c[i] = m[i] - k[i] * m[i];
  }
  return { k: box(k, w, h, r), m: box(c, w, h, r) };
}
const applyGuide = (g, x) => {
  const o = new Float32Array(x.length);
  for (let i = 0; i < o.length; i++) o[i] = g.k[i] * x[i] + g.m[i];
  return o;
};

// 下から p% の値（細かい目盛りで数える。目盛りは 1/200 段）。mask があれば、1 の所だけ
const mix = (a, b, t) => a + (b - a) * t;
export class Hist {
  constructor(a, mask = null, lo = -16, hi = 8, n = 4800) {
    const c = new Uint32Array(n), s = (n - 1) / (hi - lo);
    let t = 0;
    for (let i = 0; i < a.length; i++) {
      if (mask && !mask[i]) continue;
      c[Math.max(0, Math.min(n - 1, ((a[i] - lo) * s + 0.5) | 0))]++;
      t++;
    }
    Object.assign(this, { c, lo, s, n: t, k: n });
  }
  pct(p) {
    const T = (p / 100) * (this.n - 1);
    let u = 0;
    for (let i = 0; i < this.k; i++) {
      const v = u + this.c[i];
      if (v > T) return this.lo + (i + (this.c[i] > 1 ? (T - u) / this.c[i] - 0.5 : 0)) / this.s;
      u = v;
    }
    return this.lo + (this.k - 1) / this.s;
  }
}
// ふつうの値（0 から始まる量）の下から p%
export function pctLin(a, p, mask = null) {
  let mx = 0;
  for (let i = 0; i < a.length; i++) if ((!mask || mask[i]) && a[i] > mx) mx = a[i];
  return mx > 0 ? new Hist(a, mask, 0, mx, 8192).pct(p) : 0;
}

// ---------- フィルムと店の機械の色（GPU の式と同じ物。店の機械の焼き加減を決める計算だけに使う）----------
const LUTN = 4096;
export function lab(r, g, b, o, i = 0) {
  const R = s2l(r), G = s2l(g), B = s2l(b);
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((0.412453 * R + 0.35758 * G + 0.180423 * B) / 0.950456), y = f(0.212671 * R + 0.71516 * G + 0.072169 * B), z = f((0.019334 * R + 0.119193 * G + 0.950227 * B) / 1.088754);
  o[i] = 116 * y - 16;
  o[i + 1] = 500 * (x - y);
  o[i + 2] = 200 * (y - z);
}
export function unlab(L, a, b, o, i = 0) {
  const f = (t) => (t > 0.2068966 ? t * t * t : (t - 16 / 116) / 7.787);
  const y = (L + 16) / 116, X = f(y + a / 500) * 0.950456, Y = f(y), Z = f(y - b / 200) * 1.088754;
  o[i] = clamp(l2s(Math.max(3.240479 * X - 1.53715 * Y - 0.498535 * Z, 0)), 0, 1);
  o[i + 1] = clamp(l2s(Math.max(-0.969256 * X + 1.875991 * Y + 0.041556 * Z, 0)), 0, 1);
  o[i + 2] = clamp(l2s(Math.max(0.055648 * X - 0.204043 * Y + 1.057311 * Z, 0)), 0, 1);
}

export class Film {
  constructor(P) {
    this.P = P;
    // 3 色の曲線（光の段 → 値）を等間隔の細かい表に
    const n = P.V.length;
    this.V = [0, 1, 2].map((c) => Float32Array.from({ length: LUTN }, (_, i) => {
      const p = (i / (LUTN - 1)) * (n - 1), j = Math.min(n - 2, p | 0);
      return P.V[j][c] + (P.V[j + 1][c] - P.V[j][c]) * (p - j);
    }));
    this.vs = (LUTN - 1) / (P.hi - P.lo);
    // 店の機械の目（明るさの決め方）が使う曲線。仕上げの白の止め方（jx の上端）を変えても、焼き加減は動かさない
    const jx = P.jo || P.jx;
    this.jx = [1, 2, 3].map((c) => Float32Array.from({ length: LUTN }, (_, i) => interp(i / (LUTN - 1), jx[0], jx[c])));
  }
  // 層ごとの光の段（3 色）→ 値 0〜1
  tone(l0, l1, l2, o, i = 0) {
    const { V, vs, P } = this, C = P.C, m = LUTN - 1;
    const f = (t, l) => {
      const p = clamp((l - P.lo) * vs, 0, m), j = Math.min(m - 1, p | 0);
      return t[j] + (t[j + 1] - t[j]) * (p - j);
    };
    const r = f(V[0], l0), g = f(V[1], l1), b = f(V[2], l2);
    for (let c = 0; c < 3; c++) o[i + c] = clamp(C[c][0] * r + C[c][1] * g + C[c][2] * b, 0, 1);
  }
  squash(l, i = 0) {
    const { sm, sd } = this.P, [x, s, K, w] = sm;
    let m = l[i] * w[0] + l[i + 1] * w[1] + l[i + 2] * w[2];
    const d0 = l[i] - m, d1 = l[i + 1] - m, d2 = l[i + 2] - m;
    const p = (d0 - d1) * 0.70711, q = (d0 + d1 - 2 * d2) * 0.40825, r = Math.sqrt(p * p + q * q + 1e-6);
    m -= ((r * r) / (r + 0.6)) * (sd[0] + (sd[1] * p + sd[2] * q) / r + (sd[3] * (p * p - q * q) + sd[4] * 2 * p * q) / (r * r));
    const k = interp(m, x, s) * K;
    l[i] = m + k * Math.tanh(d0 / K);
    l[i + 1] = m + k * Math.tanh(d1 / K);
    l[i + 2] = m + k * Math.tanh(d2 / K);
  }
  // 店の色の段（ab・lm・hc・hs・hv・jx）。値 0〜1 の 3 色を、その場で書き換える
  shop(o, i = 0) {
    const P = this.P, q = this._q || (this._q = new Float64Array(3));
    lab(o[i], o[i + 1], o[i + 2], q);
    const L = q[0], a = q[1] + interp(L, P.ab[0], P.ab[1]), b = q[2] + interp(L, P.ab[0], P.ab[2]);
    const [ab] = shopShift(P, L, a, b);
    unlab(L, ab[0], ab[1], o, i);
    const m = LUTN - 1;
    for (let c = 0; c < 3; c++) {
      const p = o[i + c] * m, j = Math.min(m - 1, p | 0), t = this.jx[c];
      o[i + c] = t[j] + (t[j + 1] - t[j]) * (p - j);
    }
  }
  // 店の機械が見る 2 つの値（仕上がりの明るさ L・いちばん強い色の値）を、曲線の後の 3 色から引く表。
  // 1 画素ずつ店の色を計算すると重いので、先に JN³ の表にしておく（段への変換は曲がりが強いので、引いた後で掛ける）
  judge() {
    if (this.J) return this.J;
    const t = new Float32Array(JN * JN * JN * 2), o = [0, 0, 0], q = [0, 0, 0], v = Float32Array.from({ length: JN }, (_, i) => i / (JN - 1));
    for (let b = 0, i = 0; b < JN; b++) for (let g = 0; g < JN; g++) for (let r = 0; r < JN; r++, i += 2) {
      (o[0] = v[r]), (o[1] = v[g]), (o[2] = v[b]);
      this.shop(o);
      lab(o[0], o[1], o[2], q);
      t[i] = q[0];
      t[i + 1] = Math.max(o[0], o[1], o[2]);
    }
    return (this.J = t);
  }
}
const JN = 65;
// 色の濃さと向きの表（明るさ × 向き）。wrap = 向きは 1 周でつながる
function tab(M, hx, row) {
  const n = M[0].length, r = clamp(row, 0, M.length - 1), r0 = Math.min(M.length - 1, Math.floor(r)), r1 = Math.min(M.length - 1, r0 + 1), i = Math.floor(hx), u = hx - i, v = r - r0;
  const a = ((i % n) + n) % n, b = (a + 1) % n;
  return (M[r0][a] * (1 - u) + M[r0][b] * u) * (1 - v) + (M[r1][a] * (1 - u) + M[r1][b] * u) * v;
}
const D2R = Math.PI / 180;
export function shopShift(P, L, cr, sr) {
  const k = P.lm.slice(1).map((v) => interp(L, P.lm[0], v)), ca = k[0] * cr + k[1] * sr, sb = k[2] * cr + k[3] * sr;
  const c = Math.hypot(ca, sb);
  let H = Math.atan2(sb, ca) / D2R;
  if (H < 0) H += 360;
  const mp = interp(L, [25, 55, 82], [0, 1, 2]), hx = H / 30 - 0.5, w1 = ss(c, 5, 20), w2 = ss(c, 12, 28);
  let m = 1 + (tab(P.hc[0], hx, mp) - 1) * w1 + (tab(P.hs[0], hx, mp) - 1) * w2, d = H + tab(P.hc[1], hx, mp) * w1 + tab(P.hs[1], hx, mp) * w2;
  const w3 = ss(Math.hypot(cr, sr), 22, 52);
  if (w3 > 0) {
    const m3 = interp(L, [20, 40, 60, 82], [0, 1, 2, 3]), h3 = H / 15 - 0.5;
    m += (tab(P.hv[0], h3, m3) - 1) * w3;
    d += tab(P.hv[1], h3, m3) * w3;
  }
  return [[c * m * Math.cos(d * D2R), c * m * Math.sin(d * D2R)], c, H];
}

const MTL = [0, 0.5, 2, 8, 19, 27, 36, 46, 56, 66, 75, 84, 92, 97, 99, 100], MTS = [-9, -6, -5, -4, -3, -2.5, -2, -1.5, -1, -0.5, 0, 0.5, 1, 1.5, 2, 3]; // 仕上がりの明るさ L → 光の段
const MSL = Float32Array.from({ length: 4096 }, (_, i) => interp(i / 40.95, MTL, MTS)); // L（0〜100 を 4096 に）→ 段
const MST = (() => { // 灰色の値（0〜1 を 1025 に）→ 段
  const q = [0, 0, 0];
  return Float32Array.from({ length: 1025 }, (_, i) => (lab(i / 1024, i / 1024, i / 1024, q), interp(q[0], MTL, MTS)));
})();

// センサーのざらつきの大きさ（光の平方根の上で。赤 − 青の、となりとの差から。暗いほうの 6 割の画素で測る）
export function noiseOf(R, G, B, w, h, p97 = 1) {
  const n = w * h, d = new Float32Array(n), l = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.sqrt(R[i] / p97), g = Math.sqrt(G[i] / p97), b = Math.sqrt(B[i] / p97);
    d[i] = a - b;
    l[i] = (a + g + b) / 3;
  }
  const m = box(d, w, h, 1), t = pctLin(l, 60), hp = new Float32Array(n), k = new Uint8Array(n);
  for (let i = 0; i < n; i++) (hp[i] = Math.abs(d[i] - m[i])), (k[i] = l[i] < t ? 1 : 0);
  return Math.max((1.4826 * pctLin(hp, 50, k)) / 0.943 / 1.41421, 1e-4);
}

// ---------- コマごとの量 ----------
// prepare = 写真と切り抜きごとに 1 回（重い）、finish = 露出のつまみごと。analyze は両方を続けて行う
// I = { r, g, b: 光の量（sRGB の原色。0 で切った物。1 = 緑が飛ぶ高さ）, full: 3 色とも飛んだ印（0〜1）か null, w, h,
//       depth: 距離の地図（AI の値。近いほど大きい。同じ w×h）か null, z: 画面の主役までの距離（m）か 0, rho: 部屋の明かりの割合か 0,
//       lv: 場の明るさ（EV100）, P: 設定, jpeg: JPEG か}
export function analyze(I) {
  return finish(prepare(I), I.exposure || 0);
}
export function prepare(I) {
  const { w, h, P } = I, n = w * h, k1 = Math.max(w, h) / 1350, kw = Math.max(w, h) / 720, F = I.film || new Film(P), jpeg = !!I.jpeg, T = (I.time = I.time || {});
  const tick = (() => {
    let t = performance.now();
    return (k) => ((T[k] = (T[k] || 0) + performance.now() - t), (t = performance.now()));
  })();
  const { r: R, g: G, b: B } = I, Y = new Float32Array(n), log2 = Math.log2;
  let mx = 1e-3;
  // 四隅の補正が飛んだ所にもかかるので、真ん中で飛ぶ高さより上は、なめらかに頭打ちにする
  const cap = P.hr && !jpeg ? P.hr.cap : null;
  for (let i = 0; i < n; i++) {
    let y = LR * R[i] + LG * G[i] + LB * B[i];
    if (cap && y > cap[0]) y = cap[0] + (cap[1] - cap[0]) * (1 - Math.exp(-(y - cap[0]) / (cap[1] - cap[0])));
    Y[i] = y;
    if (R[i] > mx) mx = R[i];
    if (G[i] > mx) mx = G[i];
    if (B[i] > mx) mx = B[i];
  }
  // 飛んだ所の内側ほど、なめらかに明るくする量（段）
  let HX = null, SAT = null;
  if (P.hx > 0) {
    let q = null;
    if (cap) {
      if (I.full) {
        let any = 0;
        for (let i = 0; i < n; i += 7) any = Math.max(any, I.full[i]);
        if (any > 0.02) {
          q = gauss(I.full, w, h, 1.5 * k1);
          for (let i = 0; i < n; i++) q[i] = ss(q[i], 0.2, 0.9);
        }
      }
    } else {
      const m = new Float32Array(n);
      let any = 0;
      for (let i = 0; i < n; i++) any = Math.max(any, (m[i] = Math.min(R[i], G[i], B[i]) / mx));
      if (any > 0.72) {
        q = gauss(m, w, h, 1.5 * k1);
        for (let i = 0; i < n; i++) (q[i] = ss(q[i], 0.72, 0.96)), (m[i] = ss(m[i], 0.8, 0.97));
        SAT = gauss(m, w, h, 2 * k1);
      }
    }
    if (q) {
      const b1 = gauss(q, w, h, 7 * k1), b2 = gauss(q, w, h, 26 * k1);
      HX = new Float32Array(n);
      for (let i = 0; i < n; i++) HX[i] = P.hx * (0.55 * ss(b1[i], 0.35, 1) + 0.45 * ss(b2[i], 0.3, 1));
    }
  }
  tick("飛び");
  const Y4 = gauss(Y, w, h, 4 * k1), ly4 = new Float32Array(n);
  for (let i = 0; i < n; i++) ly4[i] = log2(Math.max(Y4[i], 1e-7));
  const p97 = Math.max(Math.pow(2, new Hist(ly4, null, -20, 4, 9600).pct(97)), 1e-4), dk = jpeg ? P.jf : P.pf;
  let DK = dk ? dk[1] * Math.max(0, log2(dk[0] / p97)) * (P.pn && !jpeg ? interp(I.lv, P.pn[1], [P.pn[0], 1]) : 1) : 0;
  if (P.nk && I.span > 0) {
    // 生データの刻みの数段ぶんしか光が届いていない所は、黒として扱う（持ち上げると、黒いテレビの画面が灰色の霧になる）。四隅は、落ちの補正で持ち上げた分だけ広く
    HX = HX || new Float32Array(n);
    for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
      const t = ((Y4[i] * I.span) / (P.nk[0] * (1 + P.nk[1] * (((x / w - 0.5) * 2) ** 2 + ((y / h - 0.5) * 2) ** 2) / 2))) ** 2;
      HX[i] += log2(Math.max(t / (t + 1), 1e-3));
    }
  }
  tick("明るさの山");

  const noise = I.noise ?? (jpeg ? 0 : noiseOf(R, G, B, w, h, p97));
  tick("ざらつき");

  // 橋: 色の濃さと、生データ → スマホの絵の明暗。ここからの明るさは Yb（橋の後）
  const Yb = new Float32Array(n), e = new Float32Array(n), r2 = new Float32Array(n), br = P.br, bx = P.bx || 0, jc = jpeg && P.jc ? interp(I.lv, P.jc[0], P.jc[1]) : 0, yc = cap ? Math.max(1, 1 / p97) : Infinity;
  const pix = (i, o) => {
    // 1 画素の、橋の後の 3 色（e = フラッシュの光だけを残す量も掛ける）
    const f = Y[i] / Math.max(LR * R[i] + LG * G[i] + LB * B[i], 1e-9) / p97, r = R[i] * f, g = G[i] * f, b = B[i] * f;
    if (jpeg) {
      // 暗い部屋: スマホは影を持ち上げて JPEG にするので、その分だけ明暗の差を戻す（白は動かさない）
      const y = Y[i] / p97, s = SAT ? 0.85 * SAT[i] : 0, q = jc ? Math.pow(clamp(y, 1e-4, 1), jc) : 1;
      (o[0] = (r + s * (y - r)) * q), (o[1] = (g + s * (y - g)) * q), (o[2] = (b + s * (y - b)) * q);
      return;
    }
    const y = Math.max(LR * r + LG * g + LB * b, 1e-5), m = y * 0.02, q = Math.pow(Math.min(y, yc), bx) * Math.pow(2, e[i]);
    o[0] = Math.max(y + br * (r - y), m) * q;
    o[1] = Math.max(y + br * (g - y), m) * q;
    o[2] = Math.max(y + br * (b - y), m) * q;
  };
  for (let y = 0, i = 0; y < h; y++) {
    const v = ((y / h - 0.5) * 2) ** 2 * 0.3;
    for (let x = 0; x < w; x++, i++) r2[i] = ((x / w - 0.5) * 2) ** 2 * 0.7 + v;
  }

  // 距離の地図（95% の値を 1 にそろえる）
  let dd = null;
  if (I.depth) {
    const t = Math.max(pctLin(I.depth, 95), 1e-3);
    dd = new Float32Array(n);
    for (let i = 0; i < n; i++) dd[i] = Math.max(I.depth[i] / t, 0.01);
    I.d95 = t;
  }
  // フラッシュ: 写っている光 = 物の明るさ ×（部屋の明かり ＋ フラッシュ ÷ 距離²）。部屋の明かりの割合に合うフラッシュの強さを解き、
  // フラッシュの分だけを残す（写ルンですは 1/140 秒なので、部屋の明かりはほとんど写らない）
  let um = null;
  if (P.um && I.rho > 0) {
    const s = P.um.s, rho = clamp(I.rho, 0.02, 0.9), W = new Float64Array(n), D = new Float32Array(n);
    let t = 0;
    for (let i = 0; i < n; i++) {
      D[i] = dd ? ((dd[i] + s) / (1 + s)) ** 2 : 1;
      t += W[i] = (Y[i] / p97) * Math.exp(-r2[i] / 0.5);
    }
    let lo = -8, hi = 8;
    for (let it = 0; it < 22; it++) {
      const m = 2 ** ((lo + hi) / 2);
      let f = 0;
      for (let i = 0; i < n; i++) f += W[i] / (1 + m * D[i]);
      if (f / t > rho) lo = (lo + hi) / 2;
      else hi = (lo + hi) / 2;
    }
    const kp = 2 ** ((lo + hi) / 2), n0 = log2(kp / (1 + kp)), l = P.um.lo;
    um = { k: kp, s, n0, lo: l };
    for (let i = 0; i < n; i++) {
      const x = kp * D[i], v = log2(x / (1 + x)) - n0;
      e[i] = P.ux * (v < 0 ? -l * Math.tanh(-v / l) : v);
    }
    let q = 1;
    if (P.um.r) {
      // フラッシュの光がほとんど入っていない写真（明るい部屋など）: 奥の白が暗くなった分を店の機械が焼き増しで取り戻すと、手前の暗い物まで明るく浮く。
      // 白の落ちが r[2] 段に収まるまでだけ弱める（白が落ちない写真は、そのまま）
      const a = new Float32Array(n), b = new Float32Array(n);
      for (let i = 0; i < n; i++) (a[i] = log2(Math.max(Y[i] / p97, 1e-4))), (b[i] = a[i] + e[i]);
      q = 1 - ss(I.rho, P.um.r[0], P.um.r[1]) * (1 - clamp(P.um.r[2] / Math.max(new Hist(a).pct(97) - new Hist(b).pct(97), 1e-3), 0, 1));
      um.q = q;
    }
    for (let i = 0; i < n; i++) e[i] = q * e[i] + (P.kb || 0) * r2[i];
  } else if (P.kb && I.flash) for (let i = 0; i < n; i++) e[i] = P.kb * r2[i];
  const px = [0, 0, 0];
  for (let i = 0; i < n; i++) pix(i, px), (Yb[i] = LR * px[0] + LG * px[1] + LB * px[2]);
  tick("橋と明かり");
  // 部屋の明かり: 灰色に近い物に残っている色の偏り（層の段）。現像機の自動の色合わせに使う
  let gray = null;
  if (P.wl && P.wl.auto && !I.flash && I.lv < P.wl.auto.lv[1]) {
    const W = P.sm[3], c = P.wl.auto, D = [], z = [0, 0, 0];
    for (let i = 0; i < n; i += 3) {
      if (Yb[i] < 0.03 || Yb[i] > 1.4) continue;
      pix(i, px);
      for (let k = 0; k < 3; k++) z[k] = log2(Math.max(P.A[k][0] * px[0] + P.A[k][1] * px[1] + P.A[k][2] * px[2], 1e-3));
      const l = P.B.map((q) => q[0] * z[0] + q[1] * z[1] + q[2] * z[2]), m = l[0] * W[0] + l[1] * W[1] + l[2] * W[2];
      D.push([Math.max(...l) - Math.min(...l), l[0] - m, l[1] - m, l[2] - m]);
    }
    if (D.length > 200) {
      D.sort((x, y) => x[0] - y[0]);
      const K = Math.round(D.length * c.p);
      gray = [0, 0, 0];
      for (let i = 0; i < K; i++) for (let k = 0; k < 3; k++) gray[k] += D[i][k + 1] / K;
    }
  }
  tick("色の偏り");

  // ---- 光の量（スマホの自動の補正を戻し、大きな明暗をフィルムの幅に合わせる）----
  const q = P.tm, ly = new Float32Array(n), fl = q.fl || 1e-3;
  for (let i = 0; i < n; i++) ly[i] = log2(Math.max(Yb[i], fl));
  const g1 = guide(ly, w, h, Math.trunc((q.r1 || 8) * k1), q.e1 || 0.05), f1 = applyGuide(g1, ly), g2 = guide(f1, w, h, Math.trunc((q.r2 || 110) * k1), q.e2 || 1), ba = applyGuide(g2, f1);
  tick("大きな明暗");
  const E = new Float32Array(n), vh = P.vh, tb = q.b, tl = q.bl ?? q.b; // bl = 暗い側だけの縮める割合（影は深く、明るい所は粘る）
  for (let i = 0; i < n; i++) E[i] = (P.vg ? 0 : P.rd * r2[i] * (1 - vh[0] * ss(ba[i], vh[1], vh[2]))) + (ba[i] + 2.5 < 0 ? tl : tb) * clamp(ba[i] + 2.5, -3.5, 3) - q.m * (f1[i] - ba[i]);
  const Yb4 = gauss(Yb, w, h, 4 * k1), Lp0 = new Float32Array(n), Lp = new Float32Array(n);
  for (let i = 0; i < n; i++) Lp0[i] = log2(Math.max(Yb4[i], 1e-4));

  // 空（奥行きの地図でいちばん遠く、暗くない所）
  let sky = null, skyF = 0, skyW = 0;
  if (P.xr && I.depth) {
    const t = Math.max(0.0505, 0.01 * I.d95), y0 = 2 ** -2.5;
    sky = new Uint8Array(n);
    let c = 0;
    for (let i = 0; i < n; i++) if (I.depth[i] < t && Y4[i] / p97 > y0) (sky[i] = 1), c++;
    skyF = c / n;
    skyW = clamp((skyF - P.xr.f[0]) / (P.xr.f[1] - P.xr.f[0]), 0, 1) * ss(I.lv, 5.5, 7);
  }
  // 夜・夕暮れの空（いちばん遠い所。暗くてもよい）
  let farF = 0, far = null;
  if (P.nt && !I.flash && I.depth && I.lv < P.nt.lv[P.nt.lv.length - 1]) {
    const t = Math.max(0.0505, 0.01 * I.d95);
    far = new Uint8Array(n);
    let c = 0;
    for (let i = 0; i < n; i++) if (I.depth[i] < t) (far[i] = 1), c++;
    farF = c / n;
  }
  const mean = (x) => {
    let s = 0;
    for (let i = 0; i < n; i++) s += clamp(Lp[i] + x, -4, 1);
    return s / n;
  };
  const solveMean = (t, a, b) => {
    // 平均の明るさが t になる足し分（a〜b の間で）
    for (let it = 0; it < 12; it++) {
      const m = (a + b) / 2;
      if (mean(m) > t) b = m;
      else a = m;
    }
    return (a + b) / 2;
  };
  // 焼き加減（店の機械の役）: 何段足すか
  const burn = () => {
    let sun = 0;
    for (let i = 0; i < n; i++) Lp[i] = Lp0[i] + E[i];
    const H = new Hist(Lp);
    let v = P.T0 - H.pct(97);
    if (P.mr) v = machine(v);
    if (sky && skyF > 0.002 && 1 - skyF > 0.05) {
      const c = P.xr, inv = sky.map((s) => 1 - s), Hs = new Hist(Lp, sky), Hn = new Hist(Lp, inv);
      const o = [0, 0, 0], q3 = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
      for (let i = 0; i < n; i++) if (sky[i]) pix(i, o), (q3[0][i] = o[0]), (q3[1][i] = o[1]), (q3[2][i] = o[2]);
      const m = q3.map((z) => pctLin(z, 50, sky)), cc = 1 - Math.min(...m) / Math.max(...m, 1e-4);
      let [sk, top, fl2] = c.sc.slice(1).map((z) => interp(cc, c.sc[0], z));
      // 夕焼け（空が赤い）: 空の色を守る。手前は影になってよい
      if (c.sun) {
        const rg = new Float32Array(n);
        for (let i = 0; i < n; i++) if (sky[i]) rg[i] = log2(Math.max(q3[0][i], 1e-4) / Math.max(q3[1][i], 1e-4)) + 8;
        const x = pctLin(rg, c.sun[4], sky) - 8;
        sun = ss(x, c.sun[0], c.sun[1]);
        sk = mix(sk, Math.min(sk, c.sun[2]), sun), top = mix(top, Math.min(top, c.sun[3]), sun), fl2 = mix(fl2, Math.min(fl2, c.sun[2]), sun);
      }
      const sm = Hs.pct(50), nm = Hn.pct(50), cp = Math.max(top - H.pct(90), 0), v0 = v;
      const b = Math.max(v, Math.min(P.T0 - Hn.pct(97), v + 1.2, cp)), u = Math.min((1 - c.w) * (c.ns - nm) + c.w * (sk - sm), Math.max(cp, v - 0.3));
      v = b + skyW * (clamp(u - v, c.lim[0], c.lim[1]) + v - b);
      v = Math.max(v, v + skyW * (Math.min(fl2 - sm, (c.nx ?? -0.35) - nm, v0 + c.lim[1]) - v));
    }
    if (P.av) {
      const m0 = mean(v);
      if (m0 < P.av[0]) {
        let a = solveMean(P.av[0] + P.av[1] * (m0 - P.av[0]), v, v + 3) - v;
        const c = P.ac;
        if (c) {
          // 日なたの人と暗い背景: 真ん中の手前（近い所ほど、真ん中ほど重く数える）が白く飛びはじめる手前で止める
          const H = new Float64Array(2401);
          let W = 0;
          for (let i = 0; i < n; i++) {
            const k = (I.depth ? clamp(I.depth[i] / I.d95, 0, 1) : 1) * Math.exp(-r2[i] / c.kr);
            W += k;
            H[clamp(((Lp[i] + 16) * 100) | 0, 0, 2399)] += k;
          }
          for (let i = 2399; i > 0; i--) H[i - 1] += H[i];
          const up = (x) => H[clamp(((c.s - v - x + 16) * 100) | 0, 0, 2399)] / W, u0 = up(0), lim = Math.max(u0 + c.g, interp(I.lv, c.lv, c.cap));
          while (a > 0 && up(a) > lim) a -= 0.05;
          a = Math.max(a, 0);
        }
        v += a;
      }
    }
    if (P.au) {
      const m0 = mean(v), a0 = P.au.length < 3 ? P.au[0] : interp(skyF, [0.03, 0.25], [P.au[0], P.au[2]]);
      if (m0 > a0) v += solveMean(a0 + P.au[1] * (m0 - a0), v - 2, v) - v;
    }
    if (P.dv && v < P.emax) {
      // 逆光で手前が沈みすぎない決まり: 明るく焼くと「黒くつぶれる面」が減る分と、「白く飛ぶ面」が増える分を秤にかけ、得になる所まで明るくする。
      // 奥の空や窓が飛ぶのはかまわない。画面の真ん中の手前が飛ぶのは、重く数える。夜の写真には効かせない
      const c = P.dv, [kn, kr] = c.k, cum = (f) => {
        const a = new Float64Array(2401);
        for (let i = 0; i < n; i++) a[1 + clamp(((Lp[i] + 16) * 100) | 0, 0, 2399)] += f(i) / n;
        for (let i = 0; i < 2400; i++) a[i + 1] += a[i];
        return (x) => { const u = clamp((x + 16) * 100, 0, 2399.999), i = u | 0; return a[i] + (a[i + 1] - a[i]) * (u - i); };
      };
      const F = cum(() => 1), G = cum((i) => 1 + (I.depth ? kn * clamp(I.depth[i] / I.d95, 0, 1) * Math.exp(-r2[i] / kr) : 0));
      const d0 = interp(1 - F(c.s[1] - v), c.b, c.d), w0 = G(c.s[2] - v), top = Math.min(c.up, P.emax - v);
      let best = Math.max(F(c.s[0] - v) - d0, 0), add = 0;
      for (let x = 0.05; best > 0 && x <= top; x += 0.05) {
        const j = Math.max(F(c.s[0] - v - x) - d0, 0) + c.w * (w0 - G(c.s[2] - v - x)) + c.g * x * x;
        if (j < best) (best = j), (add = x);
      }
      v += add * ss(I.lv, c.lv[0], c.lv[1]) * (1 - sun * (P.xr && P.xr.sun ? P.xr.sun[5] : 0));
    }
    if (far && farF > P.nt.f[0]) {
      // 夜や夕暮れの空は、暗いまま残す（一番明るい所を白まで上げると、夜道が真昼のように写る）
      const c = P.nt, m = new Hist(Lp, far).pct(c.p), x = interp(I.lv, c.lv, c.x) - m + DK, k = clamp((farF - c.f[0]) / (c.f[1] - c.f[0]), 0, 1);
      if (v > x) v += k * Math.max(x - v, -c.dn);
    }
    return clamp(v, -2, P.emax);
  };
  // 店の機械の決まり: 「3 色のうちいちばん強い色の、上から k% の平均」と「写真全体の平均」を混ぜた値が t になる段を解く
  function machine(x97) {
    const c = P.mr, f = Math.max(1, Math.round(Math.max(w, h) / 450)), W = Math.floor(w / f), H2 = Math.floor(h / f), N = W * H2, l = new Float32Array(N * 3), o = [0, 0, 0], A = P.A, M = P.B, q3 = [0, 0, 0];
    // 小さな画の上で、層ごとの光の段を作る（f×f 画素の、光の平均）
    const ex = new Float32Array(N), ac = new Float64Array(N * 3);
    for (let y = 0; y < H2 * f; y++) {
      const b = ((y / f) | 0) * W;
      for (let x = 0; x < W * f; x++) {
        const i = y * w + x, j = b + ((x / f) | 0);
        pix(i, o);
        const z = 2 ** (E[i] + (HX ? HX[i] : 0));
        ac[j * 3] += o[0] * z;
        ac[j * 3 + 1] += o[1] * z;
        ac[j * 3 + 2] += o[2] * z;
      }
    }
    for (let j = 0; j < N; j++) {
      const s = 1 / (f * f), a = ac[j * 3] * s, g = ac[j * 3 + 1] * s, b = ac[j * 3 + 2] * s;
      for (let k = 0; k < 3; k++) q3[k] = log2(Math.max(A[k][0] * a + A[k][1] * g + A[k][2] * b, 1e-3));
      for (let k = 0; k < 3; k++) l[j * 3 + k] = M[k][0] * q3[0] + M[k][1] * q3[1] + M[k][2] * q3[2];
    }
    const sg = (2 * Math.max(W, H2)) / 720, t = c.t + (c.tz && I.z > 0 ? interp(log2(I.z), c.tz[0], c.tz[1]) : 0), K = Math.max(1, Math.trunc((N * c.k) / 100)), pl = [0, 1, 2].map(() => new Float32Array(N));
    const J = F.judge(), hc = new Uint32Array(2048), hv = new Float64Array(2048), h0 = -9.5, hs = 2047 / (c.cap - h0);
    const val = (x) => {
      for (let j = 0; j < N; j++) F.tone(l[j * 3] + x, l[j * 3 + 1] + x, l[j * 3 + 2] + x, o), (pl[0][j] = o[0]), (pl[1][j] = o[1]), (pl[2][j] = o[2]);
      const b = pl.map((z) => gauss(z, W, H2, sg));
      let av = 0;
      hc.fill(0);
      hv.fill(0);
      for (let j = 0; j < N; j++) {
        const r = b[0][j] * (JN - 1), g = b[1][j] * (JN - 1), v = b[2][j] * (JN - 1), r0 = Math.min(JN - 2, r | 0), g0 = Math.min(JN - 2, g | 0), v0 = Math.min(JN - 2, v | 0), fr = r - r0, fg = g - g0, fv = v - v0;
        let i = ((v0 * JN + g0) * JN + r0) * 2, s = 0, m = 0;
        for (let q = 0; q < 4; q++) {
          const k = (q & 1 ? fg : 1 - fg) * (q & 2 ? fv : 1 - fv), u = i + ((q & 1 ? JN : 0) + (q & 2 ? JN * JN : 0)) * 2;
          s += k * (J[u] * (1 - fr) + J[u + 2] * fr);
          m += k * (J[u + 1] * (1 - fr) + J[u + 3] * fr);
        }
        s = clamp(s, 0, 100) * 40.95;
        const a = Math.min(4094, s | 0), p = clamp(m, 0, 1) * 1024, u = Math.min(1023, p | 0);
        av += clamp(MSL[a] + (MSL[a + 1] - MSL[a]) * (s - a), c.lo, 1.5);
        m = Math.min(MST[u] + (MST[u + 1] - MST[u]) * (p - u), c.cap);
        i = Math.max(0, ((m - h0) * hs) | 0);
        hc[i]++;
        hv[i] += m;
      }
      // 上から K 個の平均
      let s = 0, k = K;
      for (let i = 2047; i >= 0 && k > 0; i--) if (hc[i]) {
        const u = Math.min(k, hc[i]);
        s += (hv[i] * u) / hc[i];
        k -= u;
      }
      return (1 - c.c) * (s / K) + (c.c * av) / N;
    };
    let lo = x97 - (c.dn ?? 2.5), hi = x97 + (c.up || 0), x = hi;
    if (val(hi) > t) {
      for (let it = 0; it < 7; it++) {
        const m = (lo + hi) / 2;
        if (val(m) > t) hi = m;
        else lo = m;
      }
      x = (lo + hi) / 2;
    }
    if (c.rh && I.rho > 0) x = x97 + (x - x97) * (1 - ss(I.rho, c.rh[0], c.rh[1]));
    return x;
  }
  tick("空");
  // 四隅の落ち。落ちる量は、焼いた後の明るさで変わる（白い所と影では弱い）
  let VG = null;
  if (P.vg) {
    const c = P.vg, b = burn(), v0 = new Float32Array(n);
    for (let i = 0; i < n; i++) v0[i] = ba[i] + E[i] + b;
    const v = gauss(v0, w, h, 45 * k1);
    VG = new Float32Array(n);
    for (let i = 0; i < n; i++) E[i] += VG[i] = c.rd * r2[i] * (1 - c.hi[0] * ss(v[i], c.hi[1], c.hi[2])) * (1 - c.lo[0] * (1 - ss(v[i], c.lo[1], c.lo[2])));
  }
  let eb = burn() - DK, wk = 0, mc = null;
  if (P.wd && !I.flash) {
    // 室内・夕方（フラッシュなし）は、光が足りない分だけ少し重く焼く。もともと暗い写真（夜道など）は、それ以上は沈めない
    wk = ss(mean(eb), P.wd[2], P.wd[3]);
    if (P.wd[4]) {
      // 真ん中の手前の物（近い所ほど、真ん中ほど重く数える）が暗い写真では、沈めない。人の顔や料理が黒くならないように
      let s = 0, W = 0;
      for (let i = 0; i < n; i++) {
        const k = (I.depth ? clamp(I.depth[i] / I.d95, 0, 1) : 1) * Math.exp(-r2[i] / 0.3);
        s += k * clamp(Lp[i] + eb, -5, 1);
        W += k;
      }
      mc = s / Math.max(W, 1e-6);
      wk *= ss(mc, P.wd[4][0], P.wd[4][1]);
    }
    eb -= wk * interp(I.lv, P.wd[0], P.wd[1]);
  }
  tick("焼き加減");

  // レンズと機械の甘さを通した後の明るさ（ここから先の細かい明暗は、この明るさの上で決める）
  const s0 = Math.max(P.soft, 0.05), s1 = P.rs, bl = [s0, (s0 + s1) / 2, s1].map((s) => gauss(Yb, w, h, s * k1)), Ys = new Float32Array(n);
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      const c = (((x / w - 0.5) * 2) ** 2 + ((y / h - 0.5) * 2) ** 2) / 2, t = Math.min(c / 0.8, 1) * 2;
      Ys[i] = bl[0][i] * clamp(1 - t, 0, 1) + bl[1][i] * (1 - Math.abs(t - 1)) + bl[2][i] * clamp(t - 1, 0, 1);
    }
  }
  tick("ぼけ");
  return { w, h, P, T, k1, kw, p97, jc, DK, noise, eb, wk, mc, E, e: um || (P.kb && I.flash) ? e : null, HX, SAT, um, dd, g1, g2, ba, f1, VG, sky: skyF, skyW, yc, Yb, Ys, farF, gray };
}
// Q = prepare の結果、ex = 露出のつまみ（段）
export function finish(Q, ex) {
  const { w, h, P, T, k1, kw, HX, Ys } = Q, n = w * h, e0 = Q.eb + ex, E = new Float32Array(n), ly = new Float32Array(n), log2 = Math.log2;
  let t0 = performance.now();
  const tick = (k) => ((T[k] = performance.now() - t0), (t0 = performance.now()));
  for (let i = 0; i < n; i++) E[i] = Q.E[i] + e0 + (HX ? HX[i] : 0);
  // にじみ（明るい所の光が、まわりの暗い所へ回り込む）
  const W0 = 2 ** 1.33, hl = P.hl, M = new Float32Array(n);
  let any = 0;
  for (let i = 0; i < n; i++) any = Math.max(any, (M[i] = ss((Ys[i] * 2 ** E[i]) / W0, P.hz[0], P.hz[1])));
  let GLW = null;
  if (any > 0) {
    const a = gauss(M, w, h, hl[1] * kw), b = gauss(M, w, h, hl[3] * kw);
    GLW = new Float32Array(n);
    for (let i = 0; i < n; i++) GLW[i] = hl[0] * a[i] + hl[2] * b[i];
  }
  tick("にじみ");
  // 細かい明暗を立てる量の係数
  for (let i = 0; i < n; i++) ly[i] = log2(Math.max(Ys[i] + (GLW ? (W0 * GLW[i] * (1 - ss((Ys[i] * 2 ** E[i]) / W0, 0.3, 0.95))) / 2 ** E[i] : 0), 1e-4));
  let gl = null, gh = null, wn = null;
  if (P.lc) {
    const c = P.lc[0];
    gl = guide(ly, w, h, Math.trunc(c[1] * k1), c[2]);
    // ざらつきの所では立てない: 細かい明暗の大きさが、同じ明るさの所の「いちばん静かな所」と同じくらいなら、ノイズとみなす
    const cn = P.lcn[0], d2 = new Float32Array(n);
    for (let i = 0; i < n; i++) d2[i] = (ly[i] - gl.k[i] * ly[i] - gl.m[i]) ** 2;
    const s2 = box(d2, w, h, Math.trunc(3.5 * k1)), lb = gauss(ly, w, h, 4 * k1), hb = new Hist(lb), bn = Array.from({ length: 13 }, (_, i) => hb.pct(1 + (98 * i) / 12));
    // 明るさの帯 12 個ごとの、下から 10%
    const at = [], hz = new Uint32Array(12 * 2200), hn = new Uint32Array(12);
    for (let i = 0; i < n; i++) {
      s2[i] = log2(s2[i] + 1e-12);
      const v = lb[i];
      if (v < bn[0] || v > bn[12]) continue;
      let j = 0;
      while (j < 11 && v > bn[j + 1]) j++;
      hz[j * 2200 + (clamp((s2[i] + 40) * 50, 0, 2199) | 0)]++;
      hn[j]++;
    }
    let mn = Infinity;
    for (let i = 0; i < 12; i++) {
      let v = 1;
      if (hn[i]) for (let j = 0, u = 0, t = 0.1 * (hn[i] - 1); j < 2200; j++) {
        const c = hz[i * 2200 + j];
        if (u + c > t) { v = 2 ** (-40 + (j + (t - u + 0.5) / c) / 50); break; }
        u += c;
      }
      at.push((mn = Math.min(mn, v)));
    }
    const ct = at.map((_, i) => (bn[i] + bn[i + 1]) / 2);
    wn = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const v = 2 ** s2[i];
      wn[i] = v / (v + cn * cn * interp(lb[i], ct, at) + 1e-9);
    }
  }
  if (P.hq) gh = guide(ly, w, h, Math.trunc(P.hq[3] * k1), P.hq[4]);
  tick("細かい明暗");
  return { ...Q, e0, E, GLW, gl, gh, wn };
}

