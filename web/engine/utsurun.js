// 2026-11-15 写ルンですの模型（フィルムと写真屋の処理）。Mac 上の試作（_work/写ルンです/scripts/utsurun.py）と同じ式。
// 流れ: RAW（光の量）→ 写ルンですがフィルムに当てる光の量（32mm・F10・1/140 秒・感度 400 で固定）→ レンズ（四隅・にじみ・かぶり）
//       → フィルム（ネガの濃さ）→ 粒 → 写真屋の機械（コマごとの明るさと色の自動補正 → 印画紙の線）→ 輪郭強調
// このファイルは、決まりの値と、1 コマにつき 1 回だけ CPU で計算する物（光の量の倍率・白の直し・コマごとの統計）を持つ。
// 1 画素ずつの計算は shaders.js の FS_UTS_*、描く順は engine.js の _renderUtsurun

export const UTSURUN_CORE = "utsurun";

export const CAM = { t: 1 / 140, N: 10, focal: 32 };
// 富士 SUPERIA X-TRA 400 の公式の線から読んだ値（仮の土台。中のフィルムの銘柄は公表が無い）
export const FILM = { gamma: [0.645, 0.69, 0.715], x0: -2.73, toe: 0.25, dmax: 2.7, xgray: -1.6, rms: 0.004 };
export const GRAY = Math.pow(10, FILM.xgray); // 18% の灰色がちょうどよく写る光の量（lux 秒）

// 決まり v7（_work/写ルンです/決まり_v7.json。お手本の写真の数字に合わせて決めた値）
export const P = {
  cal: 0.0, vig: 0.34, flare: 0.05899944388504911, blur: [0.55, 2.2],
  mix: 0.033778077048339177, gb: 0.04, rg: 0.0, bg: 0.0, sharp: 0.5,
  grain: 2.35, grain_rho: 0.5, toe_d: [-0.04151081452044375, -0.08614265828803996],
  wm: 0.5, hi_off: 0.45, kd: 0.9, lift_max: 0.8744212962962958, dark_max: 1.2, bias: 0.08,   // 2026-12-14 本物（Lomography 1,345 枚）の明るさに合わせて上げた（前は -0.00042）
  // 色かぶりの強いコマ（電球の室内など）の扱い（2026-12-01。本物のフラッシュなし・暖色の室内 19 枚と、281 枚の確かめで決めた）
  // kc_over: 色の片寄りが線（kc_max / kc）を超えた分を直す強さ [多すぎる色を引く, 足りない色を足す]。
  // kc_gate: 赤（青）が多すぎる分は、緑と反対側の色の差がこの値より大きい時だけ直す。
  //          電球の光は緑が中間で青が大きく足りない。赤い物が大きく写っただけのコマは緑と青が同じくらい少ないので、直さない。
  // zf: 青い層の床。sRGB の青は橙の光でマイナスに振れるが、フィルムの層にマイナスはないので、目の感度（XYZ の Z）で見た量の zf 倍より下にしない。
  // mg: 層の混ざり（mix）で引く量の守り。その層に当たった光の mg 倍より下にしない。
  // sep_cast: [色かぶりの強いコマでの色の分かれ方, そこまで下がり切る「線を超えた分」, 下げた分だけ暗くなるのを焼きで戻す量（log10）]。
  //          sep（1.3）は昼の写真から決めた値で、本物の電球の室内は色の差がもっと小さい。
  // rot_cast: 色かぶりの強いコマで、暗い所〜中くらいの所の赤茶色を黄の方へ回す（shaders.js の finishColor）。[角度（度）, ここより暗い所は全部回す明るさ, ここより明るい所は回さない明るさ]（明るさは Oklab の L）。
  //          色かぶりの強いコマは、回さないと暗い物ほど赤へ寄る（奥の唐揚げや木が赤紫の茶色になる）。本物の木のカウンターは黄みの茶色（Lab で赤み +16・黄み +33）。
  //          明るい所は回さない（回すと唐揚げやピザの生地がカーキ色、肌が黄色になる）。赤そのもの（飲み物・服の赤）も回さない（境目は shaders.js の wcast）。
  kc: 0.45, kc_max: 0.2, kc_over: [1.0, 0.7], kc_gate: 0.25, lum_spread: 0.9, zf: 1, mg: 0.8, sep_cast: [1.0, 0.1, 0.1], rot_cast: [25, 0.55, 0.8], crange: 0.6, cmax: 1.6,
  range: 2.6, s: 1.2729885029297487, e0: -0.1103631455373254, nu: 0.21525091350431153,
  rng_rb: [0.0035504287350343233, 0.4932813362833631], sat: 0.75,
  warm: [-0.023125444165213636, -0.010393906437545702], hi_cap: [0.5, 0.65],
  // 色の研究（2026-11-15）。今のお手本とは別の出どころの本物 167 枚（18 サイト）を主に、場面ごとの色の数字に合わせた値
  // （_work/写ルンです/色の研究_20261115/合わせた記録/値_主はほかの出どころ_p0.json）
  // sep: ネガの上での色の分かれ方の倍率。fin: 印画紙のあとの色の仕上げ（shaders.js の finishColor）。並びは
  //   [0-5] 色のない物に足す色（Oklab の a, b。0.004 倍して足す）: 暗い所 a, b／中くらい a, b／明るい所 a, b
  //   [6-8] 鮮やかさの倍率: 暗い所／中くらい／明るい所　[9] 明るい青の色あいの回し（度）　[10] 明るい青の鮮やかさ
  //   [11] 明るい橙の回し　[12] 暗い橙の回し　[13] 緑の回し　[14] 緑の鮮やかさ
  sep: 1.3, // 2026-12-14 全場面を本物の数字に寄せ直した: 暗い所の緑・青寄りを戻す（頭 3 つ）、明るい所の黄み、明るい青を水色寄りに、緑の濃さ、
  // [15] 赤〜朱色の回し（度）、[16] 白の上限（紙の白より上を縮める係数。1 で何もしない）、[17] 青の鮮やかさの上限（0 で何もしない）
  fin: [-0.8, -2.0, -1.8, -3.24, 3.35, -1.5, 1.135, 0.927, 0.555, -8, 0.622, 7.1, 19.41, 4.18, 1.18, -6, 0.55, 0.063],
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
// p = フラッシュの写真だけに使う決まり（2026-12-15。本当にフラッシュをたいた生データ 22 枚を、本物のフラッシュ 92 枚の数字に寄せ直した）:
//     当たった所とそれ以外の差を少し広げる（flash_g。大きいと実機の近いフラッシュで黒つぶれと濃い赤になる）、色の差は広げない（flash_cs）、
//     隅を落とす（vig）、影・明るい所の色かぶりを本物のまん中に合わせる（fin の 1・4・5 番）、
//     色あいを明るさで割らない（hue_keep。木目の赤い段々を防ぐ）、赤の鮮やかな物だけ色を濃くする（vivid。本物の赤の濃さに合わせる。効かせる色あいは vivid_band の窓。緑・青・紫・木や肌の橙には足さない）、センサーがあふれる手前からは色あいの取り直しをやめる（hue_fade。あふれた白に桃色を戻さない）、影を少し緑へ（fin の 0 番）
export const FLASH = { hi: 16, lift: 32, liftMax: 0.3, print: 0.2,
  p: { bias: -0.0004220561119493123, flash_g: 1.7, flash_span: 1.05, flash_cs: 0, flash_up: 0.02, vig: 1.2, sat: 0.6, hue_keep: 1, hue_fade: [0.6, 0.25], vivid: [0.6, 0.11, 0.2], vivid_band: [-30, -10, 35, 50],
    fin: [-3, -0.5, -3.8, -3.24, -0.5, 0, 1.135, 0.85, 1.0, -8, 0.622, 0, 0, 4.18, 1.18, 0, 0.55, 0.063] } };
// スマホのフラッシュ（白い LED）の光の色。昼の光を 1 とした、センサーの色ごとの比（赤・緑・青）。
// フラッシュの写真は、この光を白として写す（昼の光を白にすると緑がかる）。周りの明かり（電球など）は、その色のまま写る。
// 端末が決めた白（撮る前の周りの明かりに合っていることがある）にはよらない。値は Xiaomi 17 Ultra のフラッシュの写真 6 枚のまん中
export const FLASH_WHITE = [0.873, 1, 0.938];
// センサーがあふれた所の直し（2026-12-13。フラッシュの写真だけ）: 近い物にフラッシュが当たると、センサーがあふれて値が頭打ちになる。
// あふれた所は本当の色も明るさも分からない（色ごとにあふれる順が違うので、境目は緑や桃色に化ける。端末が決めた白とフラッシュの白がずれていると、面がクリーム色になる）。
// 直すのは色のにごりだけ。明るさは足さない（足すと、白一色の穴と砂のような縁ができ、写ルンですの色から外れる。2026-12-14 に実物で確かめた）。
// あふれていない所と、フラッシュでない写真は、直す前と同じに仕上がる。
// from〜to = 色を引き継ぎ始める量〜引き継ぎ切る量（センサーの色のうち、いちばん大きい色。あふれ = 1）。「本当にあふれた画素」だけに絞る（明るいだけの面は触らない）
// あふれた所は無色の白にせず、同じコマの「あふれる手前の明るい所」の色（tint）を引き継ぐ（本人：白い車体が白黒のようになった。写ルンですの色味が第一）
// near = tint を取る明るさの下限（センサーの値）、tintMin = tint のいちばん弱い色の下限（色が濃くなりすぎない）
// white・max = 光の量を足す仕組みの名残。max = 1 で「足さない」。上げない
// 2026-12-14 切ってある（from: 0）。試しの途中で、写ルンですの色に合うかをまだ確かめ切れていない。確かめ用に dev から from を入れた時だけ動く
export const CLIP = { from: 0, to: 0.985, white: 0.68, max: 1, near: 0.4, tintMin: 0.75 };
// 確かめ用（dev/check.html から値を差し替える。アプリでは空のまま）
// 前の写り = 2026-12-04〜12-13 に動いていた写り（08885de）。アプリで「前の写り」を選んだ時だけ使う。フラッシュありもなしも、この決まりに戻す
// （12-14 に変えた全体の決まり 3 つを元の値にし、フラッシュだけの決まり FLASH.p は使わない。フラッシュの色だけは下の P_OLD_FLASH。fin は 15 個で、足りない 3 つは「何もしない」値になる）
export const P_OLD = { bias: -0.0004220561119493123, sat: 0.7115008110329925,
  fin: [-3.43, -2.95, -2.02, -3.24, 3.35, -2.46, 1.135, 0.927, 0.555, 5.65, 0.622, 7.1, 19.41, 4.18, 1.252] };
// 前の写りのフラッシュだけ: あふれた所の光を戻した（OVER）うえで、影・白・水色の色を本物のフラッシュ写真 92 枚の数字へ寄せる（2026-12-16）。明るさは変えない
// 変えたのは 5 つ: 影の青緑かぶりを抜く [0][1]／明るい所の桃色を弱める [4][5]／明るい所の色の濃さ [8]／明るい青の色あいと濃さ [9][10]
export const P_OLD_FLASH = { fin: [-0.2, -1.5, -2.02, -3.24, 0.9, -1.5, 1.135, 0.86, 0.7, -5, 0.68, 7.1, 19.41, 4.18, 1.252, -4, 1, 0, 1, 40], vig: 0.75, flare: 0.04, flash_g: 1.7, flash_span: 1.05, flash_cs: 0.5, flash_up: 0.03, flash_upg: 0.1 }; // vig から後ろ = 部屋の明かりを拾ったコマ（明暗の幅がせまい）だけ暗い側を沈め、端を落とす。暗い部屋のコマは沈めない（本物の明るさの並びに合わせた。2026-12-16）。その前の 2 つ = 終わりの 2 つ = 明るくて色のうすい暖色を本物の色あい（50〜58 度）へ寄せる強さと目あて。後ろの回し [11] が足されるので目あては 40 と低めに置く（測ると 54 度前後に着く。2026-12-16）
// 色うすめのフラッシュの写真で、色のもとにする「前の写り」の色の決まり（2026-12-25）。公開中の前の写り（上の P_OLD_FLASH）は変えない。
// 2026-12-21 に作った「フラッシュの色の直し」の値（先週金曜の色を土台に、影の緑を弱める・水色・赤の回し -3 だけ残した物。暖色寄せ・暗い側の沈め・隅落としは無い）。
// 本人が強さを選んだ見本は、この色で作ってあった。P_OLD_FLASH のままだと、フラッシュで撮った赤い食べ物・肌・木が、見本より桃色へ寄る。
// この後にかける色の仕上げは uts-pale.js の palePost
export const P_PALE_FLASH = { fin: [-0.2, -1.5, -2.02, -3.24, 3.35, -2.46, 1.135, 0.86, 0.7, -5, 0.68, 7.1, 19.41, 4.18, 1.252, -3, 1, 0, 0, 40] };
// アプリでは、選んでいない間は「前の写り」（出先で写りが急に変わらないように）。確かめの道具（dev/check.html）は、指定が無ければ新しい写りに切り替えてから描く
// 2026-12-23 "real" = 逆算の写り（下書き。uts-real.js・uts-real-gl.js）。選んだ時だけ、別の流れで描く。前の写り・新しい写りの式は通らない
// 2026-12-25 "pale" = 色うすめ（uts-pale.js）。逆算の写りの絵に、前の写りを小さく描いた絵との色の差をのせて、明るく抜く。
//   前の写りの式も通るので、OLD_LOOK は立てたままにする（REAL_LOOK は立てない。逆算の流れが要るかは usesReal で見る）
// 2026-12-27 "ano" = あの頃の写り（uts-ano.js。2026-11-15 夜の版の式そのまま）。本人の指示で、カメラの写ルンですをこの写りに戻した。
//   この日より前に別の写りを選んであった端末も、1 回だけ「あの頃の写り」に切り替える（印は sg:filmLookAno。そのあと選び直した物は、そのまま）。
//   あの頃の式は別の部品で描くので、ここの式は通らない（OLD_LOOK は、いままでどおり立てたままにする）
// 2026-12-28 "ano2" = あの頃＋（あの頃の式に、崩れる場面だけの直しを足した物。uts-ano.js の PLUS）。あの頃（"ano"）は、そのまま選べる。
//   あの頃を選んであった端末は、1 回だけ「あの頃＋」に切り替える（印は sg:filmLookAno2。そのあと選び直した物は、そのまま）。ほかの写りを選んであった端末は変えない
// 2026-12-30 "ase" = 色あせ（あの頃＋の描き方を土台に、年月であせたプリントの色をのせる。uts-ano.js の ASE）。選んだ時だけ動く
let OLD_LOOK = false, REAL_LOOK = false, PALE_LOOK = false, ANO_LOOK = false, ANO2_LOOK = false, ASE_LOOK = false;
try {
  let v = JSON.parse(localStorage.getItem("sg:filmLook"));
  if (localStorage.getItem("sg:filmLookAno") !== "1") {
    v = "ano";
    localStorage.setItem("sg:filmLook", JSON.stringify(v));
    localStorage.setItem("sg:filmLookAno", "1");
  }
  if (localStorage.getItem("sg:filmLookAno2") !== "1") {
    if (v === "ano") {
      v = "ano2";
      localStorage.setItem("sg:filmLook", JSON.stringify(v));
    }
    localStorage.setItem("sg:filmLookAno2", "1");
  }
  ANO2_LOOK = v === "ano2";
  ASE_LOOK = v === "ase";
  ANO_LOOK = v === "ano" || ANO2_LOOK || ASE_LOOK;
  REAL_LOOK = v === "real";
  PALE_LOOK = v === "pale";
  OLD_LOOK = !REAL_LOOK; // 「新しい写り」は 2026-12-24 に選択肢から外した。前に選んであった端末は「前の写り」で開く（式は残してあり、確かめの道具は setFilmLook("new") で使える）
} catch {}
export const filmLook = () => (ASE_LOOK ? "ase" : ANO2_LOOK ? "ano2" : ANO_LOOK ? "ano" : PALE_LOOK ? "pale" : REAL_LOOK ? "real" : OLD_LOOK ? "old" : "new");
// あの頃の式（uts-ano.js）で描く写りか（あの頃・あの頃＋・色あせ）
export const anoLook = () => ANO_LOOK;
// 逆算の写りの流れ（撮影の記録・明るい所の拾い直し・距離）が要る写りか（本物寄せと、それを土台にする色うすめ）
export const usesReal = () => REAL_LOOK || PALE_LOOK;
export function setFilmLook(v) {
  ANO2_LOOK = v === "ano2";
  ASE_LOOK = v === "ase";
  ANO_LOOK = v === "ano" || ANO2_LOOK || ASE_LOOK;
  PALE_LOOK = v === "pale";
  REAL_LOOK = v === "real";
  OLD_LOOK = v !== "new" && !REAL_LOOK;
  try { localStorage.setItem("sg:filmLook", JSON.stringify(filmLook())); } catch {}
}
// 色あせの強さ（2026-12-30）: 目盛り 1〜5（3 が基準。数が大きいほど白く飛び、色が抜ける）。どの写真にも同じ選びが効く
let FADE_LEVEL = 3;
try {
  const n = Math.round(JSON.parse(localStorage.getItem("sg:fadeLevel")));
  if (n >= 1 && n <= 5) FADE_LEVEL = n;
} catch {}
export const fadeLevel = () => FADE_LEVEL;
export function setFadeLevel(n) {
  FADE_LEVEL = Math.min(5, Math.max(1, Math.round(n) || 3));
  try { localStorage.setItem("sg:fadeLevel", JSON.stringify(FADE_LEVEL)); } catch {}
}
export const TUNE = {};
// 2026-12-16 フラッシュの白い板: 緑が上限に届いた所の光を、赤・青に残った陰影から見積もって戻す（地図は wasm/raw.cpp の makeOverMap）。
// gain = 戻す強さ（1 = 見積もったまま、0 = 戻さない）。フラッシュの写真だけ。露出は戻す前の値で決めるので、暗い所は変わらない
// tint = 戻す所に、その場所の本当の色あい（肌の赤み・黄み）をどれだけ戻すか（0 = 無色の白のまま、1 = 見積もったまま）
export const OVER = { gain: 1, tint: 0.6 };
export function overOf(flash, light, ap0ToSrgb) {
  const O = { ...OVER, ...(TUNE.over || {}) };
  if (!flash || !(O.gain > 0)) return null;
  const camInv = light && Array.isArray(light.cam) && light.cam.length === 9 ? inv3(light.cam) : null;
  const toCam = camInv ? mm3(camInv, ap0ToSrgb) : null;
  return { ...O, toCam: toCam && toCam.every(Number.isFinite) ? toCam : null };
}
const dark = () => ({ ...DARK, ...(TUNE.dark || {}) }), flashOf = () => ({ ...FLASH, ...(OLD_LOOK ? { p: PALE_LOOK ? P_PALE_FLASH : P_OLD_FLASH } : {}), ...(TUNE.flash || {}) });
// あふれた所の直しに使う量。toCam = 元の画（AP0）→ センサーの色。フラッシュの写真でなければ null（何もしない）
export function clipOf(light, ap0ToSrgb, flash) {
  const C = { ...CLIP, ...(TUNE.clip || {}) };
  if (!flash || !(C.from > 0) || !light || !Array.isArray(light.cam) || light.cam.length !== 9) return null;
  const camInv = inv3(light.cam);
  if (!camInv) return null;
  const toCam = mm3(camInv, ap0ToSrgb);
  return toCam.some((v) => !Number.isFinite(v)) ? null : { ...C, toCam };
}
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

// 元の画の明るい所（上から 5% の所の明るさ）。小さな画（幅 160）から出す
export function brightOf(small) {
  if (!small || !small.length) return 0;
  const n = small.length / 3, y = new Float32Array(n);
  for (let i = 0; i < n; i++) y[i] = 0.3439664498 * small[i * 3] + 0.7281660966 * small[i * 3 + 1] - 0.0721325464 * small[i * 3 + 2];
  return percentile(y.sort(), 95);
}

// k = 光の量の倍率。lifted = 光を足した度合い（0 = 本当の光の量のまま。本当の光の量の 6 倍より多く足したコマで 1）
export function exposureOf(image, flash = false, Q = P) {
  if (OLD_LOOK) Q = { ...Q, ...P_OLD };
  if (TUNE.p) Q = { ...Q, ...TUNE.p };
  const m = image.meta || {}, even = GRAY / Math.max(image.key || 0.18, 1e-6);
  if (!(image.kind === "raw" && m.iso > 0 && m.shutter > 0 && m.aperture > 0)) return { k: even, lifted: 0 };
  const real = (78 / m.iso) * (CAM.t / m.shutter) * Math.pow(m.aperture / CAM.N, 2) * Math.pow(10, Q.cal);
  const F = flashOf(), hi = flash ? brightOf(image.small) : 0;
  const floor = hi > 0 ? Math.min((GRAY * F.hi) / hi, (GRAY / 0.18) * F.lift) : even * dark().floor;
  return { k: Math.max(real, floor), lifted: clamp(Math.log(floor / real) / Math.log(6), 0, 1) };
}

// 写真屋の機械の決まり。光を足したコマだけ、足した度合いに応じて焼きの明るさを変える（境目で仕上がりが急に変わらない）
export function rules(flash, lifted, Q = P) {
  if (OLD_LOOK) Q = { ...Q, ...P_OLD }; // 前の写り（全部の写真）
  if (TUNE.p) Q = { ...Q, ...TUNE.p }; // 試し用: 全部の写真で、決まりの値を差し替える
  const F = flashOf();
  if (flash && F.p) Q = { ...Q, ...F.p }; // 試し用: フラッシュの写真だけ、決まりの値を差し替える
  if (!(lifted > 0)) return Q;
  const print = (flash ? F.print : dark().print) * lifted;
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
//         offset（明るさと色の合わせ。log10、3 色）、shift・col・key・sat（あふれた所の割合）（確かめ用）
// clip: あふれた所の直し（clipOf の値。無ければ何もしない）。画（FS_UTS_EXPOSE）と同じく色を白へ寄せてから見る。
//       返す boost = あふれた所の光の量を何倍と見るか（焼きの明るさを決めたあとで、あふれた面が clip.white に仕上がるように決める）
export function frameStats(small, sw, sh, cropToSrc, toRgb, k, aspect, exposure = 0, Q = P, clip = null) {
  const GW = aspect >= 1 ? 96 : 64, GH = aspect >= 1 ? 64 : 96, n = GW * GH;
  const H = new Float32Array(n * 3), M = mixMatrix(Q), kk = k / GRAY, W = new Float32Array(n);
  const r2den = (aspect * aspect) / 4 + 0.25;
  const sum = [0, 0, 0];
  // あふれる手前の明るい所（センサーの値が clip.near〜clip.from）の色あい。あふれた所はこの色を引き継ぐ
  const tint = [1, 1, 1];
  if (clip) {
    const ts = [0, 0, 0]; let tw = 0;
    for (let p = 0, m = sw * sh; p < m; p++) {
      const a0 = small[p * 3], a1 = small[p * 3 + 1], a2 = small[p * 3 + 2];
      const cm = mul3(clip.toCam, a0, a1, a2), ct = Math.max(cm[0], cm[1], cm[2]);
      if (ct < clip.near || ct >= clip.from) continue;
      const r = mul3(toRgb, a0, a1, a2), top = Math.max(r[0], r[1], r[2]);
      if (!(top > 0)) continue;
      for (let c = 0; c < 3; c++) ts[c] += Math.max(r[c], 0) / top * ct;
      tw += ct;
    }
    if (tw > 0) {
      const conf = clamp(tw / (sw * sh) / 0.01, 0, 1), mx = Math.max(ts[0], ts[1], ts[2]); // 手前の明るい所が画面の 1% より少ない時は、その分だけ無色に近づける
      for (let c = 0; c < 3; c++) tint[c] = 1 + (Math.max(ts[c] / mx, clip.tintMin) - 1) * conf;
    }
  }
  for (let j = 0; j < GH; j++) {
    for (let i = 0; i < GW; i++) {
      const u = (i + 0.5) / GW, v = (j + 0.5) / GH;
      const sx = clamp((cropToSrc[0] * u + cropToSrc[1] * v + cropToSrc[2]) * sw - 0.5, 0, sw - 1);
      const sy = clamp((cropToSrc[3] * u + cropToSrc[4] * v + cropToSrc[5]) * sh - 0.5, 0, sh - 1);
      const xa = Math.floor(sx), ya = Math.floor(sy), xb = Math.min(xa + 1, sw - 1), yb = Math.min(ya + 1, sh - 1), fx = sx - xa, fy = sy - ya;
      const at = (x, y, c) => small[(y * sw + x) * 3 + c];
      const ap0 = [0, 1, 2].map((c) => (at(xa, ya, c) * (1 - fx) + at(xb, ya, c) * fx) * (1 - fy) + (at(xa, yb, c) * (1 - fx) + at(xb, yb, c) * fx) * fy);
      const rgb = mul3(toRgb, ap0[0], ap0[1], ap0[2]);
      if (clip) {
        const cm = mul3(clip.toCam, ap0[0], ap0[1], ap0[2]), w = smooth(clip.from, clip.to, Math.max(cm[0], cm[1], cm[2]));
        const top = Math.max(rgb[0], rgb[1], rgb[2]);
        for (let c = 0; c < 3; c++) rgb[c] += (top * tint[c] - rgb[c]) * w;
        W[j * GW + i] = w;
      }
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
  let ws = 0, wl = 0, sat = 0;
  for (let p = 0; p < n; p++) sat += W[p] / n;
  // 光の量（3 色、かぶり込み）→ 明るさの見積もりと、色ごとの値
  const lumOf = (h) => {
    const mh = mul3(M, h[0], h[1], h[2]);
    if (Q.mg) for (let c = 0; c < 3; c++) mh[c] = Math.max(mh[c], Q.mg * h[c]);
    const d = density(mh, Q);
    const e3 = [0, 1, 2].map((c) => d[c] / FILM.gamma[c] + FILM.x0 + td[c] - FILM.xgray), top = Math.max(e3[0], e3[1], e3[2]) - (Q.lum_spread ?? Infinity);
    return { e3, l: (Math.max(e3[0], top) + Math.max(e3[1], top) + Math.max(e3[2], top)) / 3 };
  };
  for (let j = 0; j < GH; j++) {
    for (let i = 0; i < GW; i++) {
      const p = j * GW + i, h = [H[p * 3] + flare[0], H[p * 3 + 1] + flare[1], H[p * 3 + 2] + flare[2]];
      const { e3, l } = lumOf(h);
      for (let c = 0; c < 3; c++) chan[c] += e3[c];
      lum[p] = l;
      const wt = Math.exp(-(Math.pow((i - GW / 2) / (GW / 2), 2) + Math.pow((j - GH / 2) / (GH / 2), 2)) * 0.8); // まん中を重く見る
      ws += wt;
      wl += wt * l;
    }
  }
  const sorted = Float32Array.from(lum).sort();
  const mean = wl / ws, p5 = percentile(sorted, 5), p25 = percentile(sorted, 25), p95 = percentile(sorted, 95), p99 = percentile(sorted, 99);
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
  const dv = chan.map((s) => s / n - all), lim = Q.kc_max / Q.kc, ko = Q.kc_over || [0, 0];
  let ov = 0;
  const col = dv.map((d, c) => {
    let over = Math.max(Math.abs(d) - lim, 0);
    if (d > 0 && c !== 1 && Q.kc_gate != null) over = Math.min(over, Math.max(Math.abs(dv[1] - dv[2 - c]) - Q.kc_gate, 0));
    ov = Math.max(ov, over);
    return clamp(Q.kc * d, -Q.kc_max, Q.kc_max) + (d > 0 ? ko[0] : -ko[1]) * over;
  });
  const sc = Q.sep_cast, cast = sc ? clamp(ov / sc[1], 0, 1) : 0, sep = sc ? Q.sep - (Q.sep - sc[0]) * cast : Q.sep;
  // 薄いネガ（暗いコマ）は、フィルムの素の濃さを黒の床にして、明暗を引き伸ばす
  const gain = 1 + (clamp(Q.crange / Math.max(p95 - p5, 1e-3), 1, Q.cmax) - 1) * clamp(-shift / 0.5, 0, 1);
  const warm = [Q.warm[0] / 2 - Q.warm[1] / 2, Q.warm[1], -Q.warm[0] / 2 - Q.warm[1] / 2];
  const print = shift - exposure * Math.log10(2) - (sc ? (sc[2] || 0) * cast : 0);
  // あふれた面（画面のまん中にある時）の仕上がりの明るさを clip.white にそろえるだけ、光の量を足す
  let boost = 1;
  if (clip) {
    const w1 = mul3(toRgb, 1, 1, 1), top = Math.max(w1[0], w1[1], w1[2]) * kk;
    boost = clamp(Math.pow(10, clip.white - (lumOf([top + flare[0], top + flare[1], top + flare[2]]).l - shift)), 1, clip.max);
  }
  // 試し用（flash_g）: いちばん明るい所（上位 1%）はそのままに、それより暗い所ほど暗くする（周りの明かりを拾わない本物のフラッシュの写りに寄せる）
  // flash_up: 全体を明るく焼く量（log10）。flash_cs: 明暗を広げた分、色の差は広げない度合い（1 で明るさだけ広げる）
  // flash_span: 沈めるのは、コマの明暗の幅（上位 1% と下から 25% の差。log10）がこの値に届くまで。もともと幅が広いコマ（近い物にフラッシュ＋暗い部屋）は
  // それ以上沈めない（沈めると部屋が真っ黒につぶれる。本物の写ルンですは 1〜2 m 先の部屋が写る。2026-12-16 実機の 4 枚で確かめた）
  const fgMax = Q.flash_g || 1, fg = Q.flash_span ? clamp(Q.flash_span / Math.max((p99 - p25) * gain, 1e-3), 1, fgMax) : fgMax, pivot = (p99 - floor) * gain * (1 - fg) + (Q.flash_up || 0) + (Q.flash_upg || 0) * (fg - 1), sepF = sep / Math.pow(fg, Q.flash_cs || 0);
  return { flare, gain: gain * fg, offset: [0, 1, 2].map((c) => -print - col[c] + warm[c] + pivot), shift, col, key, mean, p5, p25, p95, p99, sat, boost, tint, sep: sepF, hkeep: Q.hue_keep || 0, href: Q.hue_ref ?? 1, vivid: Q.vivid || null, vband: Q.vivid_band || null, hfade: Q.hue_fade || null, vig: Q.vig, fin: Q.fin, psat: Q.sat, rngd: Q.flash_rng || null, ov, crot: (Q.rot_cast ? Q.rot_cast[0] : 0) * cast };
}
