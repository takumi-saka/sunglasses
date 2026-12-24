// 写ルンです「逆算の写り」の、フラッシュの色合わせ（2026-12-23・下書き）。RAW を読む係（raw-worker.js）と、描く側（uts-real-gl.js）の両方で使う。
// フィルムの色合わせは、いつも同じ（昼の光とフラッシュの光に合う）。端末の自動の色合わせは、同じ壁でも写真ごとに .3〜.5 段ずれる。
// そこで、フラッシュの写真は固定の色合わせにする。部屋の明かりの色がはっきり違う時（電球・青い窓の光）だけ、
// 「写真の中の白・灰色らしい所が、いちばん中立にそろう所」まで、端末の色合わせに寄せる。
const ss = (x, a, b) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const inv = (m) => {
  const [a, b, c, d, e, f, g, h, i] = m, A = e * i - f * h, B = f * g - d * i, D = d * h - e * g, k = 1 / (a * A + b * B + c * D);
  return [A * k, (c * h - b * i) * k, (b * f - c * e) * k, B * k, (a * i - c * g) * k, (c * d - a * f) * k, D * k, (b * g - a * h) * k, (a * e - b * d) * k];
};
const mul = (a, b) => a.map((_, i) => a[i - (i % 3)] * b[i % 3] + a[i - (i % 3) + 1] * b[(i % 3) + 3] + a[i - (i % 3) + 2] * b[(i % 3) + 6]);

// 部屋の明かりの割合: 撮る直前の部屋の明るさ（ev）・感度・秒数から、部屋の明かりだけで写るはずの量を出し、実際の写真と比べる。
// small = 小さな画（ACES の光。横 w）、cam = カメラの色 → sRGB の行列。分からない時は 0
export function roomShare(small, w, light, ap0ToSrgb, meta, ev) {
  if (!small || !light || !light.cam || ev === null || ev === undefined || !(meta.iso > 0) || !(meta.shutter > 0)) return 0;
  const h = Math.round(small.length / 3 / w), N = mul(inv(light.cam), ap0ToSrgb);
  let s = 0, t = 0;
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 3) {
    const g = Math.exp(-((((x + 0.5) / w - 0.5) * 2) ** 2 + (((y + 0.5) / h - 0.5) * 2) ** 2) / 0.5);
    s += g * Math.min(1, Math.max(0, N[3] * small[i] + N[4] * small[i + 1] + N[5] * small[i + 2]));
    t += g;
  }
  return (0.16 * meta.iso * meta.shutter * 2 ** ev) / (1.67 ** 2 * 100) / Math.max(s / t, 1e-4);
}

// 端末の色合わせに掛ける、赤・青の倍率。light = { ratio: 昼の基準 ÷ 端末, cam }、q = 設定の fw、rho = 部屋の明かりの割合、
// probe(赤, 青) = 写真の真ん中 72% の小さな画（カメラの 3 色。端末の色合わせに、この倍率を掛けて、1 で切った物）
export function flashWhite(light, q, rho, probe) {
  if (!light || !light.ratio || !light.cam) return { gr: 1, gb: 1, k: 1, rho };
  const e0 = [0, 2].map((k, i) => -Math.log2(light.ratio[k]) - Math.log2(q[i])), t = q[4], m = (e0[1] - e0[0]) / 2, e1 = [-m * (1 - t) + e0[0] * t, m * (1 - t) + e0[1] * t];
  let k = ss(Math.abs(e0[1] - e0[0]) * 0.70711, q[2], q[3]), nu = 1;
  if (k > 0) {
    nu = neutral(probe(2 ** -e0[0], 2 ** -e0[1]), light.cam, e1, q[5]);
    k *= nu + (1 - nu) * (q[6] ? ss(rho, q[6][0], q[6][1]) : 0);
  }
  return { gr: 2 ** (-e0[0] + k * e1[0]), gb: 2 ** (-e0[1] + k * e1[1]), k, nu, rho };
}

// 固定（0）と端末（1）の間の 5 か所で、「白・灰色らしい所」がどれだけ中立に集まるかを見て、割合を決める
function neutral(cam, M, e1, mid) {
  const n = cam.length / 3, K = [0, 0.25, 0.5, 0.75, 1], ok = new Uint8Array(n);
  let top = 0;
  for (let i = 0; i < n * 3; i++) top = Math.max(top, cam[i]);
  for (let i = 0; i < n; i++) ok[i] = Math.max(cam[i * 3], cam[i * 3 + 1], cam[i * 3 + 2]) < 0.9 * top ? 1 : 0;
  const T = K.map((kk) => {
    const a = 2 ** (kk * e1[0]), b = 2 ** (kk * e1[1]), ly = new Float32Array(n), uv = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const r = cam[i * 3] * a, g = cam[i * 3 + 1], v = cam[i * 3 + 2] * b;
      const x = Math.max(M[0] * r + M[1] * g + M[2] * v, 1e-5), y = Math.max(M[3] * r + M[4] * g + M[5] * v, 1e-5), z = Math.max(M[6] * r + M[7] * g + M[8] * v, 1e-5);
      const u = Math.log2(x / y), w = Math.log2(z / y);
      ly[i] = Math.log2(0.2126 * x + 0.7152 * y + 0.0722 * z);
      uv[i] = Math.exp(-(u * u + w * w) / (2 * 0.13 * 0.13));
    }
    const p = Float32Array.from(ly).sort()[Math.round(0.97 * (n - 1))];
    let A = 0, B = 0;
    for (let i = 0; i < n; i++) if (ok[i]) {
      const z = Math.min(3, Math.max(0, ly[i] - p + 3.5));
      A += z * uv[i];
      B += z;
    }
    return A / Math.max(B, 1e-6);
  });
  const W = T.map((v, i) => (v + 0.03) ** 3 * Math.exp(-(((K[i] - mid) / 0.5) ** 2) / 2));
  return W.reduce((s, v, i) => s + v * K[i], 0) / W.reduce((s, v) => s + v, 0);
}

// フラッシュなしの写真の、部屋の明かりの色。写ルンですのフィルムは昼の光に合わせて作られている。電灯の黄色は、店の機械が写真の中身を見て
// 色を合わせた後も、少しだけ残る。本物（日本で焼いた室内 42 枚）: 電灯の部屋の白い物は a +2・b +7、灰色に近い物は a −5・b +4。暗い所はどの光でも緑（a −5・b +3）。
// q = 設定の wl、meta = 写真の情報、A・B = 層の行列、W = 明るさの重み、lv = 場の明るさ（EV100）、far = いちばん遠い所の広さ（夜空の見える外かどうか）、
// gray = 灰色に近い物に残っている色の偏り（層の段）。
// 現像機は写真ごとに黒の色もそろえるので、電灯の部屋でも影は茶色くならない: shg = [灰色の偏りを影で抜く割合, 抜く量の上限（段）]
// 返す物（足す量は、どれも 3 色の層の段）: hi = 明るい所、sk = 肌のような濃い暖かい色の物、sh = 暗い所、fog = 黒の底、mud = 暗い所の濁り、u = 暗さ（0〜1）
export function roomCast(q, meta, A, B, W, lv, far = 0, gray = null) {
  const lt = meta && meta.light, c = q.auto, no = q.no, u = 1 - ss(lv, q.lv[0], q.lv[1]);
  const out = no ? Math.min(Math.max((far - no.f[0]) / (no.f[1] - no.f[0]), 0), 1) : 0, ui = c ? (1 - ss(lv, c.lv[0], c.lv[1])) * (1 - out) : 1;
  let d = [0, 0, 0];
  if (lt && lt.ratio && lt.cam) {
    // 端末の白の基準のずれは、機種で違う（昼の外で撮った写真の比のまん中）
    const k = Object.keys(q.ref).find((n) => n && String(meta.model || "").includes(n)) || "", r = q.ref[k], M = lt.cam;
    let x = Math.log2(lt.ratio[0]) - r[0], y = Math.log2(lt.ratio[2]) - r[1];
    if (!k) x = (x - y) / 2, y = -x; // 基準の分からない機種は、暖かい⇔冷たい の向きだけを使う（緑・赤紫の向きは、機種のずれと見分けられない）
    const w = [2 ** x, 1, 2 ** y];
    // その光の下の白い物が、昼の光に合わせたフィルムに写る色 → 層ごとの段
    const v = [0, 3, 6].map((i) => Math.max(M[i] * w[0] + M[i + 1] * w[1] + M[i + 2] * w[2], 0.02)), l = A.map((a) => Math.log2(a[0] * v[0] + a[1] * v[1] + a[2] * v[2]));
    d = B.map((b) => b[0] * l[0] + b[1] * l[1] + b[2] * l[2]);
    const m = d[0] * W[0] + d[1] * W[1] + d[2] * W[2];
    d = d.map((z) => z - m);
    const n = Math.hypot(...d), g = n > 0 ? (ss(n, q.dz[0], q.dz[1]) * Math.min(n, q.max)) / n : 0;
    d = d.map((z) => z * g);
  }
  // 窓の光（昼の光より青い）は、店の機械がほとんど直す。電灯の色は、部屋の中では少し、外（夕焼け・夜の街）では多めに残す
  const cool = d[0] < d[2] && q.cool !== undefined ? q.cool : 1;
  let hi = d.map((z, i) => z * (q.keepO ? q.keepO[i] + (q.keep[i] - q.keepO[i]) * ui : q.keep[i]) * cool);
  // 電灯の光か（0 = 窓の光 〜 1 = 電灯）。暗い所の緑は、電灯の部屋と、暗い部屋（dm。光が届かずネガが薄い）で深い。窓ぎわの明るい所では薄い。
  // 暗い部屋で深くした分は、色の無い物だけに効かせる（fogD・mudD = 肌や木で引き戻す量）
  const el = c && gray ? ss(d[0] - d[2] + gray[0] - gray[2], c.on[0], c.on[1]) : 1, dm = q.dim ? 1 - ss(lv, q.dim[0], q.dim[1]) : 0, w0 = (q.win || [1, 1]).map((v) => v + (1 - v) * el), win = w0.map((v) => (v + (1 - v) * dm) * (1 + (q.dim ? q.dim[2] : 0) * dm));
  if (c && gray) {
    // 店の機械の、写真の中身を見た色合わせ: 灰色に近い物にまだ残る黄色を、本物の室内に残る分まで減らす（窓の光の部屋と、夜空の見える外では働かない）。
    // 赤みは、減らした黄色の一部までしか減らさない（赤い物の多い写真が緑に転ばないように）
    const on = el * ui * c.s;
    const y = Math.min(Math.max(c.to[1] - (gray[2] + hi[2]), 0), c.max) * on, r = Math.min(Math.max(gray[0] + hi[0] - c.to[0], 0), y * c.r), k = y * W[2] - r * W[0];
    hi = [hi[0] - r - k, hi[1] - k, hi[2] + y - k];
  }
  // 肌や木のような濃い暖かい色の物は、電灯の色を多めに残す側へ寄せる
  const sk = q.keepO ? hi.map((z, i) => z + (d[i] * q.keepO[i] * cool - z) * (q.skin || 0)) : hi, warm = Math.max(d[0] - d[2], 0) / 3;
  return {
    hi, sk, u, sh: q.sh.map((z, i) => z * warm + d[i] * (q.shk || 0) - (q.shg && gray ? gray[i] * q.shg[0] * el * ui * Math.min(1, q.shg[1] / Math.max(Math.hypot(...gray), 1e-3)) : 0)),
    fog: q.fog[1].map((z, i) => ((v) => v + q.fog[0] + (no ? (no.fog[1][i] + no.fog[0] - v - q.fog[0]) * out : 0) - 6 * (1 - u))(z * win[1])),
    mud: q.mud ? [...q.mud[1].map((v) => v * win[0]), q.mud[0] * u * (1 - out)] : [0, 0, 0, 0],
    fogD: q.fog[1].map((z) => z * (w0[1] - win[1])),
    mudD: q.mud ? q.mud[1].map((v) => v * (w0[0] - win[0])) : [0, 0, 0],
  };
}
