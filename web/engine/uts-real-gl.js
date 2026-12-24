// 写ルンです「逆算の写り」の、描く側（GPU）。2026-12-23・下書き。式の説明は uts-real.js の頭。
// Engine（engine.js）の部品（_pass・_rt・_blur）を借りて動く。UT.setFilmLook("real") の時だけ呼ばれる
import * as C from "./color.js";
import * as S from "./shaders.js";
import * as R from "./uts-real.js";
import { REAL } from "./uts-real-data.js";
import { roomShare, flashWhite, roomCast } from "./uts-real-white.js";

export const FLASH_WHITE = REAL.flash.fw;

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
const WORK = 1350; // 見本の式が動く大きさ（長い辺の画素）。ここを基準に、ぼけ・粒・ざらつきの大きさを決める
const TN = 1024; // 表の横幅

// ---------- 式 ----------
const COMMON = `
const vec3 LUM = vec3(0.2126, 0.7152, 0.0722);
uniform sampler2D uTab;     // 数字の表（横 ${TN}）。0: 明るさ → ab の a・b、粒の共通・色ごと  1: 明るさ → 色の混ぜ方 4 つ  2: 光の段 → 3 色の値
                            // 3: 値 → 店の曲線 3 色  4: 向き → 青の回し・濃さ  5: 明るさ → 白に近い所の色の残し、灰色の道（店の曲線の後）a・b
                            // 6: 明るさ → 灰色の道 a・b（店の曲線の前）、a・b（後）
uniform mat3 uToMap;        // 描く範囲の中の位置 → コマごとの地図の中の位置（切り抜きを指で動かしている間だけ、切り抜きの位置とずれる）
vec4 tab(int row, float x) {
  float p = clamp(x, 0.0, 1.0) * ${(TN - 1).toFixed(1)};
  int i = min(int(p), ${TN - 2});
  return mix(texelFetch(uTab, ivec2(i, row), 0), texelFetch(uTab, ivec2(i + 1, row), 0), p - float(i));
}
`;
const wrap = (body) => S.fragment(COMMON + body);

export const SHADERS = {
  // 元の画 → 光の量（sRGB の原色）。画素の広さ分の平均で読む。拾い直した光の画があれば、それだけを使う（補間で暗い所の色が寄らない）。4 つ目 = 3 色とも飛んだ印
  realLight: `
uniform sampler2D uSrc;
uniform mat3 uXf;
uniform mat3 uToRgb;
uniform int uN;
uniform float uLod;
uniform sampler2D uFull;
uniform int uFullOn;
uniform int uJpeg;          // 1 = JPEG。素直な現像の逆をかけた画なので、写真の値（sRGB）に戻してから、光に直す
uniform sampler2D uInv;     // その戻しの表
float back(float v) {
  float p = clamp(sqrt(max(v, 0.0) / 16.0), 0.0, 1.0) * ${(TN - 1).toFixed(1)};
  int i = min(int(p), ${TN - 2});
  return s2l(mix(texelFetch(uInv, ivec2(i, 0), 0).r, texelFetch(uInv, ivec2(i + 1, 0), 0).r, p - float(i)));
}
void main() {
  vec2 uv = (uXf * vec3(vUv, 1.0)).xy, dx = dFdx(uv), dy = dFdy(uv);
  vec3 s = vec3(0.0);
  float f = 0.0, q = 1.0 / float(uN);
  for (int j = 0; j < uN; j++) {
    for (int i = 0; i < uN; i++) {
      vec2 p = uv + ((float(i) + 0.5) * q - 0.5) * dx + ((float(j) + 0.5) * q - 0.5) * dy;
      vec3 a = uToRgb * textureLod(uSrc, p, uLod).rgb;
      if (uFullOn == 1) f += texture(uFull, p).r;
      s += uJpeg == 1 ? vec3(back(a.r), back(a.g), back(a.b)) : a;
    }
  }
  o = vec4(s * q * q, f * q * q);
}`,
  // 色のざらつき取りの下ごしらえ: 4 つ目 = 手がかりの明るさ（光の平方根を、少しならした物）
  realNr0: `
uniform sampler2D uTex;
uniform float uP97;
uniform float uR;
float m(vec3 c) { vec3 v = sqrt(max(c, 0.0) / uP97); return (v.r + v.g + v.b) / 3.0; }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy), z = textureSize(uTex, 0) - 1;
  float s = 0.0, w = 0.0;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
    float g = exp(-float(x * x + y * y) / (2.0 * uR * uR));
    s += g * m(texelFetch(uTex, clamp(p + ivec2(x, y), ivec2(0), z), 0).rgb);
    w += g;
  }
  o = vec4(max(texelFetch(uTex, p, 0).rgb, 0.0) / uP97, s / w);
}`,
  // 明るさの近い所どうしで、色をならす（広さ 1・2・4・8… と広げながら）。光の量のままならすので、暗い所の色が寄らない
  realNr: `
uniform sampler2D uTex;
uniform int uStep;
uniform float uSig;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy), z = textureSize(uTex, 0) - 1;
  vec4 c = texelFetch(uTex, p, 0);
  vec3 s = vec3(0.0);
  float w = 0.0, k = 1.0 / (2.0 * uSig * uSig);
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
    ivec2 q = p + ivec2(x, y) * uStep;
    q = abs(q);
    q = z - abs(z - q);
    vec4 v = texelFetch(uTex, clamp(q, ivec2(0), z), 0);
    float d = v.a - c.a, g = exp(-float(x * x + y * y) / 4.5 - d * d * k);
    s += g * v.rgb;
    w += g;
  }
  o = vec4(s / w, c.a);
}`,
  // 仕上げ: 色の比（明るさ 1 にそろえる）と、効かせる割合
  realNr1: `
uniform sampler2D uTex;
uniform float uSig;
uniform vec4 uT;    // 1 回目の [始まり, 終わり]、2 回目の [始まり, 終わり]
uniform float uNh;  // 1 回目の強さ（ざらつきの多い写真だけ）。2 回目は、1 回目と明るさのならしのあとに残る分（.7 倍）だけ
uniform vec4 uNd;   // 光が生データの刻みの数段ぶんしか届いていない所（明るさの平方根が x〜y）は、色が当てにならないので中立へ寄せる。四隅は、落ちの補正で持ち上げた分だけ広く（z）
uniform vec3 uNm[2]; // 切り抜きの中の位置 → 元の画の位置
void main() {
  vec4 c = texelFetch(uTex, ivec2(gl_FragCoord.xy), 0);
  float r = uSig / max(c.a, 0.01), t = 1.0 - (1.0 - uNh * smoothstep(uT.x, uT.y, r)) * (1.0 - smoothstep(uT.z, uT.w, 0.7 * r * (1.0 - uNh)));
  float d = 0.0;
  if (uNd.w > 0.0) {
    vec2 q = (vec2(dot(uNm[0], vec3(vUv, 1.0)), dot(uNm[1], vec3(vUv, 1.0))) - 0.5) * 2.0;
    d = 1.0 - smoothstep(uNd.x, uNd.y, c.a / sqrt(1.0 + uNd.z * dot(q, q) * 0.5));
  }
  o = vec4(mix(c.rgb / max(dot(c.rgb, LUM), 1e-6), vec3(1.0), d), max(t, d));
}`,
  // 紺の物の見分け（フラッシュの写真）1: 色のざらつきを取った後の光
  realClean: `
uniform sampler2D uTex;
uniform sampler2D uChroma;
uniform int uChromaOn;
void main() {
  vec3 c = max(texture(uTex, vUv).rgb, 0.0);
  vec4 q = texture(uChroma, vUv);
  if (uChromaOn == 1) c = mix(c, dot(c, LUM) * q.rgb, q.a);
  o = vec4(c, 1.0);
}`,
  // 2: 色の比と明るさ（段）にして、uF×uF 画素の平均で縮める。このあと realNr で、明るさの近い所どうしの色をならす
  realNavIn: `
uniform sampler2D uTex;
uniform float uP97;
uniform int uF;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy) * uF, z = textureSize(uTex, 0);
  vec4 s = vec4(0.0);
  float n = 0.0;
  for (int j = 0; j < uF; j++) for (int i = 0; i < uF; i++) {
    ivec2 q = p + ivec2(i, j);
    if (q.x >= z.x || q.y >= z.y) continue;
    vec3 c = texelFetch(uTex, q, 0).rgb;
    float y = max(dot(c, LUM), 1e-5 * uP97);
    s += vec4(clamp(c / y, 0.0, 6.0), log2(y / uP97));
    n += 1.0;
  }
  o = s / n;
}`,
  // 3: 生データの時点の色の向き（cos・sin）と、紺・青らしさ（0〜1）。明るさは L35 にそろえて見る
  realNav: `
uniform sampler2D uTex;
uniform vec4 uC;    // 濃さ: 効き始め・効き切り・弱め始め・消える
uniform vec4 uH;    // 向き（度）: 同じ順
uniform float uD;   // 足す向き（ラジアン）
void main() {
  vec3 r = texelFetch(uTex, ivec2(gl_FragCoord.xy), 0).rgb, c = clamp(r / max(dot(r, LUM), 1e-5) * 0.085, 0.0, 1.0);
  vec3 q = rgb2lab(vec3(l2s(c.r), l2s(c.g), l2s(c.b)));
  float t = atan(q.z, q.y), h = degrees(t), k = length(q.yz);
  if (h < 0.0) h += 360.0;
  o = vec4(cos(t + uD), sin(t + uD), smoothstep(uC.x, uC.y, k) * (1.0 - smoothstep(uC.z, uC.w, k)) * smoothstep(uH.x, uH.y, h) * (1.0 - smoothstep(uH.z, uH.w, h)), 1.0);
}`,
  // 4: 店の曲線の手前の色から、灰色の道を引いた物（その物の色）。4 つ目 = ならす時の手がかりの明るさ
  realOwnIn: `
uniform sampler2D uTex;
uniform sampler2D uGuide;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec3 c = texelFetch(uTex, p, 0).xyz;
  o = vec4(c.yz - tab(6, c.x / 100.0).rg, 0.0, texelFetch(uGuide, p, 0).a);
}`,
  // 5: ならした色 a・b と、その濃さ（濃さだけは、明るさの近い所どうしで広くならした物）
  realOwn: `
uniform sampler2D uTex;
uniform sampler2D uWide;
void main() { ivec2 p = ivec2(gl_FragCoord.xy); o = vec4(texelFetch(uTex, p, 0).rg, length(texelFetch(uWide, p, 0).rg), 1.0); }`,
  // 光の量 → 明るい所の頭打ち → 全体の明るさ → 色のざらつき取り → 橋（色の濃さと明暗）→ フラッシュの光だけにする
  realBase: `
uniform sampler2D uTex;
uniform float uP97;
uniform vec2 uCap;
uniform vec3 uBridge;       // 色の濃さ, 明暗, 明暗を効かせる上限
uniform int uJpeg;
uniform sampler2D uChroma;
uniform int uChromaOn;
uniform sampler2D uMapD;    // g = 飛んで色の無い所, b = フラッシュの光だけにする量（段）
uniform vec3 uLuma;         // 明るさのざらつき取り: 強さ, ざらつきの幅, 間隔（画素）
vec3 load(ivec2 p) {
  vec3 c = max(texelFetch(uTex, clamp(p, ivec2(0), textureSize(uTex, 0) - 1), 0).rgb, 0.0);
  float y = dot(c, LUM);
  if (uCap.x > 0.0 && y > uCap.x) c *= (uCap.x + (uCap.y - uCap.x) * (1.0 - exp(-(y - uCap.x) / (uCap.y - uCap.x)))) / y;
  return c / uP97;
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 f = (uToMap * vec3(vUv, 1.0)).xy;
  vec3 c = load(p), d = texture(uMapD, f).rgb;
  float y = dot(c, LUM);
  if (uLuma.x > 0.0) {
    // 近い明るさどうしで、明るさのざらつきを少しならす（値は画面の明るさの目盛りで比べる）
    float g0 = l2s(min(y, 4.0)), s = 0.0, w = 0.0, k = 1.0 / (2.0 * uLuma.y * uLuma.y);
    for (int j = -2; j <= 2; j++) for (int i = -2; i <= 2; i++) {
      float v = dot(load(p + ivec2(round(vec2(float(i), float(j)) * uLuma.z))), LUM), e = l2s(min(v, 4.0)) - g0, q = exp(-float(i * i + j * j) / 6.0 - e * e * k);
      s += q * v;
      w += q;
    }
    float y1 = mix(y, s / w, uLuma.x * (1.0 - smoothstep(0.85, 1.0, max(c.r, max(c.g, c.b)))));
    c *= y1 / max(y, 1e-6);
    y = y1;
  }
  if (uChromaOn == 1) {
    vec4 q = texture(uChroma, f);
    c = mix(c, y * q.rgb, q.a);
  }
  if (uJpeg == 1) c = (c + 0.85 * d.g * (y - c)) * pow(clamp(y, 1e-4, 1.0), uBridge.y);
  else {
    y = max(dot(c, LUM), 1e-5);
    c = max(y + uBridge.x * (c - y), vec3(0.02 * y)) * pow(min(y, uBridge.z), uBridge.y) * exp2(d.b);
  }
  o = vec4(min(c, 6.0e4), 1.0);
}`,
  // レンズと機械の甘さ（まん中 → 隅で強く）と、近い物の甘さを、1 回のぼかしで。横の回で、赤と青のずれ（隅ほど大きい）も入れる
  realSoft: `
uniform sampler2D uTex;
uniform mat3 uToCrop;
uniform vec2 uDir;
uniform vec3 uSoft;         // まん中, 隅, 1 画素の目盛り（k1）
uniform vec4 uCa;           // 赤・青のずれ（この画の画素）, 効き方, 縦÷横
void main() {
  vec2 f = (uToCrop * vec3(vUv, 1.0)).xy, q = (f - 0.5) * 2.0, px = 1.0 / vec2(textureSize(uTex, 0));
  float r2 = dot(q, q) / 2.0, sg = mix(uSoft.x, uSoft.y, clamp(r2 / 0.8, 0.0, 1.0)) * uSoft.z, k = 0.5 / (sg * sg);
  int R = min(int(ceil(sg * 3.2)), 40);
  vec2 cr = vec2(0.0), cb = vec2(0.0);
  if (uCa.x != 0.0 || uCa.y != 0.0) {
    vec2 g = vec2(q.x, q.y * uCa.w);                       // まん中からの向き（横を 1 とした長さ）
    float n = length(vec2(1.0, uCa.w)), l = length(g), v = pow(l / n, uCa.z) / max(l, 1e-4);
    cr = -g * v * uCa.x * px;
    cb = -g * v * uCa.y * px;
  }
  vec3 s = vec3(0.0);
  float w = 0.0;
  for (int i = -R; i <= R; i++) {
    float e = exp(-float(i * i) * k);
    vec2 t = vUv + uDir * float(i);
    s += e * (uCa.x != 0.0 || uCa.y != 0.0 ? vec3(texture(uTex, t + cr).r, texture(uTex, t).g, texture(uTex, t + cb).b) : texture(uTex, t).rgb);
    w += e;
  }
  o = vec4(s / w, 1.0);
}`,
  // フィルムと店の機械（1 点ずつ）: 光の量を決める → 3 層の光 → 粒 → 3 色の曲線 → 店の色。出すのは L*a*b*
  realFilm: `
uniform sampler2D uTex;
uniform mat3 uToCrop;
uniform sampler2D uMapA;    // 大きな明暗の係数（f1 = r × 明るさ ＋ g、ba = b × f1 ＋ a）
uniform sampler2D uMapB;    // 細かい明暗の係数（立てる方 r・g、ほどく方 b・a）
uniform sampler2D uMapC;    // r = 四隅, g = 飛んだ所の内側, b = にじみ, a = ざらつきでない割合
uniform vec4 uTm;           // 大きな明暗を縮める割合, 模様を弱める割合, 足す段, 四隅（フラッシュ）
uniform float uTmL;         // 暗い側だけの、大きな明暗を縮める割合
uniform vec3 uVh;           // 四隅を白で弱める
uniform vec3 uLc;           // 細かい明暗: 強さ, 限り, 入れるか
uniform vec4 uLcw;          // 影での弱め 2 つ, 白での弱め 2 つ
uniform vec4 uHq;           // 明るい所の模様をほどく: 強さ, 始まり, 終わり, 入れるか
uniform vec3 uSh;           // 白の手前でなだらかに: 始まり, 幅, 入れるか
uniform vec3 uShW;          // 強すぎる光が白へ抜ける: 割合, 余った光（段）の効き始め, 幅
uniform vec2 uShC;          // それが効く色の濃さ 2 つ（薄い空の色は動かさない）
uniform vec2 uShD;          // 緑と青の層が、赤の層より低く止まる分（段）。同じ高さだと、赤と緑が並んで黄緑になる
uniform mat3 uA;
uniform mat3 uB;
uniform mat3 uC;
uniform vec2 uRange;        // 光の段の表の、左端と幅
uniform float uSmX[10];
uniform float uSmY[10];
uniform float uSmK;
uniform vec3 uSmW;
uniform float uSd[5];
uniform sampler2D uHc;      // 向き 12 × 明るさ 3
uniform sampler2D uHv;      // 向き 24 × 明るさ 4
uniform sampler2D uN1;      // 細かい粒
uniform sampler2D uN2;      // 粗い粒（色の粒も）
uniform sampler2D uMu;      // 粒の強さのゆるいムラ
uniform vec4 uGrain;        // 入れるか, 細かい粒・粗い粒・色の粒の倍率
uniform vec3 uCw;
uniform vec3 uSn;           // 肌: 青を足す段, 緑を引く段, 入れるか（本物のフィルムは、人の肌を、同じ色の木や壁より桃色に写す）
uniform vec4 uSnR;          // 肌と見なす傾き（青−緑 ÷ 赤−緑）: 木・壁との境 2 つ, 赤い物との境 2 つ
uniform vec2 uSnP;          // 見分けに使う色を、まわりとならす広さ（画の割合）。1 画素ずつ決めると、暗い所のざらつきで色がまだらになる
uniform vec2 uSnU;          // 肌と見なす 赤−緑 の差（段）: 効き始め, 効き切り。ベージュの壁は 0.5 段まで、肌は 0.7 段から
uniform vec3 uSt[10];       // 肌: 仕上がりの明るさごとに、色へ足す量（明るさ, a, b）と
uniform vec2 uSm[10];       // 掛ける量（a, b）。本物は、明るい所がクリーム色、中間が桃色、影は薄い
uniform float uStOn;        // 効かせる割合（部屋の明かりの時は、弱められる）
uniform vec3 uPw[8];        // 薄い暖色（壁・髪・段ボール）が濃くなりすぎるのを抑える: 仕上がりの明るさ, 割合, （空き）
uniform vec4 uPwr;          // 効く濃さ 2 つ（ここまで全部・ここから先は効かない）, 入れるか, （空き）
uniform vec3 uWo[6];        // 木・茶色の物（肌は除く）: 仕上がりの明るさごとに、向きを回す角度（度）, 濃さに掛ける量
uniform vec2 uRr[7];        // 真っ赤な物: 仕上がりの明るさごとに、向きを回す角度（度）
uniform vec4 uRrH;          // 効く向き（度）: 効き始め, 効き切り, 弱め始め, ここから先は効かない
uniform vec3 uRrC;          // 効く濃さ: 効き始め, 効き切り, 入れるか
uniform vec4 uWoH;          // 効く向き（度）: 効き始め, 効き切り, 弱め始め, ここから先は効かない
uniform vec4 uWoC;          // 効く濃さ: 同じ並び
uniform float uWoOn;         // 効かせる割合（フラッシュは 1、フラッシュなしは部屋らしさ）
uniform vec3 uWhS;          // 部屋の明かりの色（肌のような濃い暖かい色の物）
uniform vec3 uWh;           // 部屋の明かりの色: 明るい所に足す段（3 色）と、
uniform vec3 uWs;           // 暗い所に足す段
uniform vec4 uWk;           // その境 2 つ（層の段）, 白を抑える段, 入れるか
uniform vec2 uWc;           // 室内のコントラスト（強さ − 1, 軸の段）
uniform vec3 uFog;          // 光の足りないネガの、浮いた黒（層の段。3 色）
uniform vec4 uMud;          // 光の足りないネガの、色の濁り: 寄せる色（層の段。3 色。明るさは変えない）, 割合。暗い所ほど物の色が薄まって、ネガの地の色に寄る
uniform vec4 uMudQ;          // 濁りから守る赤い物: 青みの少なさの効き始め, 効き切り, 赤みの強さの効き始め, 効き切り
uniform float uMudP;         // その守る割合
uniform vec4 uMudG;          // 守り始める明るさ（赤の層の段）: 霧の効き始め, 効き切り, 濁りの効き始め, 効き切り
uniform float uMudF;         // 赤い物の所で、うすい霧を弱める量（段）
uniform vec3 uFogD;         // 肌や木で、深くした霧の緑を引き戻す量（層の段）
uniform vec3 uMudD;         // 同じく、濁りの緑
uniform vec2 uWarm;         // その暖かさ（赤と緑の差の段）の効き始め, 効き切り
uniform vec2 uWarmL;        // それが効き始める明るさ（赤の層の段）。これより暗い所は、どの色も同じ濁りになる
uniform vec4 uFaceQ;        // 肌: 赤と緑の差の効き始め, 効き切り, (青−緑)/(赤−緑) の効き始め, 効き切り
uniform vec2 uRedW;         // 真っ赤な物（赤と緑の差の段）は、電灯の色合わせから外す: 効き始め, 効き切り
uniform float uFaceP;       // 肌の所で、濁りを弱める割合
uniform vec4 uMudR;         // その範囲（層の段）: ここまで全部, ここから先は効かない, 濃い色を守る境（層の段の差）, 守る割合
uniform vec2 uWt;           // 白を抑える範囲（層の段）
uniform int uDbg;           // 1 = 光の量だけを出す（確かめ用）: 細かい明暗を足す前・後・ざらつきでない割合・にじみ
float ip3(float x, vec3 a) { return x <= a.x ? 0.0 : x < a.y ? (x - a.x) / (a.y - a.x) : x < a.z ? 1.0 + (x - a.y) / (a.z - a.y) : 2.0; }
float ip4(float x, vec4 a) { return x < a.z ? ip3(x, a.xyz) : x < a.w ? 2.0 + (x - a.z) / (a.w - a.z) : 3.0; }
vec3 squash(vec3 l) {
  float m = dot(l, uSmW);
  vec3 d = l - m;
  float p = (d.r - d.g) * 0.70711, q = (d.r + d.g - 2.0 * d.b) * 0.40825, r = sqrt(p * p + q * q + 1e-6);
  m -= r * r / (r + 0.6) * (uSd[0] + (uSd[1] * p + uSd[2] * q) / r + (uSd[3] * (p * p - q * q) + uSd[4] * 2.0 * p * q) / (r * r));
  float k = uSmY[0];
  for (int i = 0; i < 9; i++) if (m > uSmX[i]) k = mix(uSmY[i], uSmY[i + 1], clamp((m - uSmX[i]) / (uSmX[i + 1] - uSmX[i]), 0.0, 1.0));
  return m + k * uSmK * tanh(d / uSmK);
}
vec3 shoulder(vec3 v) { vec3 y = uSh.y - vec3(0.0, uShD); return mix(v, uSh.x + y * (1.0 - exp(-(v - uSh.x) / y)), step(uSh.x, v)); }
vec3 tone(vec3 l) {
  vec3 x = (l - uRange.x) / uRange.y;
  return clamp(uC * vec3(tab(2, x.r).r, tab(2, x.g).g, tab(2, x.b).b), 0.0, 1.0);
}
void main() {
  vec2 f = (uToCrop * vec3(vUv, 1.0)).xy, q = (f - 0.5) * 2.0;
  vec3 c = texture(uTex, vUv).rgb;
  vec2 mp = (uToMap * vec3(vUv, 1.0)).xy;
  vec4 A = texture(uMapA, mp), B = texture(uMapB, mp), M = texture(uMapC, mp);
  float r2 = q.x * q.x * 0.7 + q.y * q.y * 0.3, ly = log2(max(dot(c, LUM), 1e-4));
  // 光の量（段）
  float f1 = A.r * ly + A.g, ba = A.b * f1 + A.a;
  float E = (ba + 2.5 < 0.0 ? uTmL : uTm.x) * clamp(ba + 2.5, -3.5, 3.0) - uTm.y * (f1 - ba) + uTm.z + uTm.w * r2 * (1.0 - uVh.x * smoothstep(uVh.y, uVh.z, ba)) + M.r + M.g;
  // にじみ
  float W0 = exp2(1.33), g = exp2(E), pn = dot(c, LUM) * g / W0;
  c += W0 * M.b * (1.0 - smoothstep(0.3, 0.95, pn)) / g;
  ly = log2(max(dot(c, LUM), 1e-4));
  float Ea = E;
  if (uLc.z > 0.0) {
    float b = B.r * ly + B.g, dl = uLc.x * uLc.y * tanh((ly - b) / uLc.y) * (1.0 - smoothstep(uLcw.x, uLcw.y, b + E)) * M.a;
    E += dl > 0.0 ? dl * (1.0 - smoothstep(uLcw.z, uLcw.w, ly + E)) : dl;
  }
  if (uHq.w > 0.0) {
    float b = B.b * ly + B.a;
    E -= uHq.x * smoothstep(uHq.y, uHq.z, b + E) * (ly - b);
  }
  if (uSh.z > 0.0) {
    float v = ly + E;
    if (v > uSh.x) {
      float u = uSh.x + uSh.y * (1.0 - exp(-(v - uSh.x) / uSh.y));
      if (uShW.x > 0.0) {
        // 本物のフィルムは、強すぎる光では 3 つの層が別々に焼き切れる。いちばん強い色から頭打ちになるので、橙の光は黄みを経て白へ抜ける
        float k = uShW.x * (1.0 - exp(-max(v - u - uShW.y, 0.0) / uShW.z)) * smoothstep(uShC.x, uShC.y, 1.0 - min(min(c.r, c.g), c.b) / max(max(max(c.r, c.g), c.b), 1e-4));
        if (k > 0.0) {
          vec3 a = log2(max(c, 1e-4)), n = shoulder(a + E) - (E + u - v);
          c = mix(c, exp2(n), k * smoothstep(0.0, 0.2, dot(n - a, uSmW))); // 3 つの層を合わせて明るくなる時だけ（青や真っ赤な光は、そのまま）
        }
      }
      E += u - v;
    }
  }
  if (uDbg == 1) {
    o = vec4(Ea, E, M.a, M.b);
    return;
  }
  float mr = 0.0;           // 赤い物らしさ
  float wm = 0.0;           // 暖かい色の物らしさ
  float fc = 0.0;           // 肌らしさ（暗い部屋の濁りから守る分）
  float rs = 0.0;           // 真っ赤な物らしさ
  float ws = 0.0;           // 肌らしさ
  vec3 cn = c;              // 見分けに使う色
  if (uSnP.x > 0.0) {
    float ln = log2(max(dot(c, LUM), 1e-4)), ww = 1.0;
    for (int i = 0; i < 12; i++) {
      float a = float(i) * 2.39996, r = sqrt((float(i) + 0.5) / 12.0);
      vec3 t = max(texture(uTex, vUv + uSnP * r * vec2(cos(a), sin(a))).rgb, 0.0);
      float dl = log2(max(dot(t, LUM), 1e-4)) - ln, w = exp(-dl * dl / 0.12);
      cn += t * w;
      ww += w;
    }
    cn /= ww;
  }
  if (uSn.z > 0.0) {
    vec3 l = log2(max(cn, 1e-4));
    float u = l.r - l.g, k = (l.b - l.g) / max(u, 0.05);
    ws = smoothstep(uSnU.x, uSnU.y, u) * (1.0 - smoothstep(2.2, 3.0, u)) * smoothstep(uSnR.x, uSnR.y, k) * (1.0 - smoothstep(uSnR.z, uSnR.w, k));
    c *= exp2(ws * vec3(0.0, -uSn.y, uSn.x));
  }
  if (uMudP > 0.0) {
    vec3 l = log2(max(cn, 1e-4));
    float u = l.r - l.g;
    mr = uMudP * smoothstep(uMudQ.x, uMudQ.y, (l.b - l.g) / max(u, 0.05)) * smoothstep(uMudQ.z, uMudQ.w, u);
  }
  if (uWarm.y > 0.0) {
    vec3 l = log2(max(cn, 1e-4));
    float u = l.r - l.g;
    wm = smoothstep(uWarm.x, uWarm.y, u);
    rs = smoothstep(uRedW.x, uRedW.y, u);
    fc = uFaceP * smoothstep(uFaceQ.x, uFaceQ.y, u) * smoothstep(uFaceQ.z, uFaceQ.w, (l.b - l.g) / max(u, 0.05));
  }
  vec3 lh = squash(uB * log2(max(uA * c, 1e-3)) + E);
  float mf = mr * smoothstep(uMudG.x, uMudG.y, lh.r); // 暗すぎる所では守らない（ざらつきが赤い物に見えて、黒いしみになるため）
  float gl = smoothstep(uWarmL.x, uWarmL.y, lh.r);
  wm *= gl;
  rs *= gl;
  mr = max(mr, fc * gl) * smoothstep(uMudG.z, uMudG.w, lh.r);
  if (uWk.w > 0.0) {
    float m = dot(lh, uSmW);
    lh += uWc.x * (m - uWc.y) * (1.0 - smoothstep(0.0, 1.6, m)); // 室内の明暗のめりはり
    m = dot(lh, uSmW);
    lh += mix(uWs, mix(uWh, uWhS, ws), smoothstep(uWk.x, uWk.y, m)) * (1.0 - rs) - uWk.z * smoothstep(uWt.x, uWt.y, m);
    m = dot(lh, uSmW);
    vec3 md = uMud.rgb + uMudD * wm;
    lh = mix(lh, m + md - dot(md, uSmW), uMud.w * (1.0 - mr) * (1.0 - smoothstep(uMudR.x, uMudR.y, m)) * (1.0 - uMudR.w * smoothstep(uMudR.z, uMudR.z + 1.2, max(max(lh.r, lh.g), lh.b) - min(min(lh.r, lh.g), lh.b))));
    lh = log2(exp2(lh) + exp2(uFog + uFogD * wm - uMudF * mf));
  }
  // 粒の無い色から、店の色の動かし方を決める
  vec3 z = rgb2lab(tone(lh));
  float L0 = z.x;
  vec4 t0 = tab(0, L0 / 100.0), t1 = tab(1, L0 / 100.0);
  vec2 cs = z.yz + t0.rg, v = vec2(dot(t1.rg, cs), dot(t1.ba, cs));
  float ch = length(v), H = degrees(atan(v.y, v.x)) / 360.0;
  vec4 hc = texture(uHc, vec2(H, (ip3(L0, vec3(25.0, 55.0, 82.0)) + 0.5) / 3.0));
  float w1 = smoothstep(5.0, 20.0, ch), w2 = smoothstep(12.0, 28.0, ch), w3 = smoothstep(22.0, 52.0, length(cs));
  float m = 1.0 + hc.r * w1 + hc.b * w2, an = H * 360.0 + hc.g * w1 + hc.a * w2;
  vec4 hv = texture(uHv, vec2(H, (ip4(L0, vec4(20.0, 40.0, 60.0, 82.0)) + 0.5) / 4.0));
  m += hv.r * w3;
  an = radians(an + hv.g * w3);
  vec2 sh = ch * m * vec2(cos(an), sin(an)) - cs;
  if (uPwr.z + uWoOn + uRrC.z > 0.0) {
    vec2 nu = rgb2lab(tone(vec3(dot(lh, uSmW)))).yz, dn = rgb2lab(tone(squash(uB * log2(max(uA * cn, 1e-3)) + E))).yz - nu;   // その明るさの灰色と、そこからの離れ（ならした色で）
    float cd = length(dn), hd = degrees(atan(dn.y, dn.x)), am = uPw[0].y;
    if (uPwr.z > 0.0) for (int i = 0; i < 7; i++) if (L0 > uPw[i].x) am = mix(uPw[i].y, uPw[i + 1].y, clamp((L0 - uPw[i].x) / (uPw[i + 1].x - uPw[i].x), 0.0, 1.0));
    sh -= (cs + sh - nu - t0.rg) * am * (1.0 - ws) * smoothstep(38.0, 58.0, hd) * (1.0 - smoothstep(100.0, 130.0, hd)) * (1.0 - smoothstep(uPwr.x, uPwr.y, cd));
    if (uWoOn + uRrC.z > 0.0) {
      vec2 d = uWo[0].yz, p = cs + sh - nu - t0.rg;
      for (int i = 0; i < 5; i++) if (L0 > uWo[i].x) d = mix(uWo[i].yz, uWo[i + 1].yz, clamp((L0 - uWo[i].x) / (uWo[i + 1].x - uWo[i].x), 0.0, 1.0));
      float w = uWoOn * (1.0 - ws) * smoothstep(uWoH.x, uWoH.y, hd) * (1.0 - smoothstep(uWoH.z, uWoH.w, hd)) * smoothstep(uWoC.x, uWoC.y, cd) * (1.0 - smoothstep(uWoC.z, uWoC.w, cd)), t = d.x * w, e = uRr[0].y;
      for (int i = 0; i < 6; i++) if (L0 > uRr[i].x) e = mix(uRr[i].y, uRr[i + 1].y, clamp((L0 - uRr[i].x) / (uRr[i + 1].x - uRr[i].x), 0.0, 1.0));
      t = radians(t + uRrC.z * e * (1.0 - ws) * smoothstep(uRrH.x, uRrH.y, hd) * (1.0 - smoothstep(uRrH.z, uRrH.w, hd)) * smoothstep(uRrC.x, uRrC.y, cd));
      sh += (1.0 + (d.y - 1.0) * w) * vec2(p.x * cos(t) - p.y * sin(t), p.x * sin(t) + p.y * cos(t)) - p;
    }
  }
  if (uStOn * ws > 0.0) {
    vec4 d = vec4(uSm[0], uSt[0].yz);
    for (int i = 0; i < 9; i++) if (L0 > uSt[i].x) d = mix(vec4(uSm[i], uSt[i].yz), vec4(uSm[i + 1], uSt[i + 1].yz), clamp((L0 - uSt[i].x) / (uSt[i + 1].x - uSt[i].x), 0.0, 1.0));
    sh += ws * ((cs + sh) * (d.xy - 1.0) + d.zw);
  }
  if (uGrain.x > 0.0) {
    vec4 n1 = texture(uN1, vUv), n2 = texture(uN2, vUv);
    float mu = exp(0.24 * texture(uMu, f).r - 0.0288);
    lh += mu * (t0.b * (n1.a * uGrain.y + n2.a * uGrain.z) + t0.a * uGrain.w * n2.rgb * uCw);
    z = rgb2lab(tone(lh));
    t0 = tab(0, z.x / 100.0);
  }
  o = vec4(z.x, z.yz + t0.rg + sh, L0);
}`,
  // 店のスキャンの輪郭立て（明るさだけ。足す量に限りをつける）
  realSharp: `
uniform sampler2D uTex;
uniform sampler2D uBlur;
uniform float uAmt;
void main() {
  vec4 c = texture(uTex, vUv);
  c.x = clamp(c.x + 16.0 * tanh(uAmt * (c.x - texture(uBlur, vUv).x) / 16.0), 0.0, 100.0);
  o = c;
}`,
  // お手本の店の色の道 → 濃い色・肌・青・白の決まり → 黒の底 → 真っ黒の所の薄い粒
  realShop: `
uniform sampler2D uTex;
uniform sampler2D uBlur;    // 少し広くならした色（紺の見分けと、黒の所の見分けに使う）
uniform float uAmt;         // 中くらいの輪郭立て
uniform int uNavy;          // 0 = なし, 1 = 色で見分ける（昼・街）, 2 = 生データの時点の色で見分ける（フラッシュ）
uniform vec3 uJb;           // 紺に残す灰色の道の割合, 濃さの効き始め, 効き切り
uniform vec3 uJn;           // 影の緑を残す割合, 明るさで弱める始まり, 終わり
uniform sampler2D uNav;     // 向き（cos・sin）, 紺らしさ
uniform sampler2D uOwn;     // ならした色 a・b, その濃さ
uniform vec4 uKc;           // 暗い所の、ごく薄い寒色（緑〜青）を灰色の道へ寄せる: 寄せる割合, 濃さの効き切り, 効き終わり, 入れるか
uniform vec2 uKcL;          // その明るさ: 効き切り, 効き終わり
uniform vec4 uKcH;          // その色の向き 4 つ（店の曲線の手前の、その物の色で見る）
uniform vec3 uCl;           // 濃い色の頭打ち: 曲げ始め, 上限, 入れるか
uniform vec4 uClh;
uniform vec4 uSk;           // 明るい肌の黄み抜き: 明るさ 4 つ
uniform float uSkA;
uniform float uHjOn;
uniform vec3 uHd;           // 白に近い所の色抜き: 濃さ 2 つ, 入れるか
uniform vec4 uWy;           // 飛んだ所の黄み抜き: 割合, 明るさ 2 つ, 残す b
uniform float uWyG;         // その時、緑みも抜く割合（黄色い物の飛んだ所で、黄みだけ抜くと水色に見える）
uniform vec3 uBk;           // 黒の底
uniform sampler2D uN1;
uniform sampler2D uN2;
uniform vec4 uGd;           // 黒の所の粒: 強さ, 明るさ 2 つ, 細かい粒の倍率
uniform float uGd2;         // 粗い粒の倍率
uniform sampler2D uMu;      // ゆるいムラ（4 つの独立した値）
uniform vec4 uGk;           // 真っ黒の所のムラ: 明るさ（中くらい・大きい）, 色（中くらい・大きい）
uniform vec3 uGk2;          // 色の細かいざらつき, 効く明るさ 2 つ
vec3 axis(vec3 c) { return vec3(tab(3, c.r).r, tab(3, c.g).g, tab(3, c.b).b); }
float hue(vec2 v) { float h = degrees(atan(v.y, v.x)); return h < 0.0 ? h + 360.0 : h; }
void main() {
  vec2 f = (uToMap * vec3(vUv, 1.0)).xy;
  vec4 c = texture(uTex, vUv), b = texture(uBlur, vUv);
  c.x = clamp(c.x + 16.0 * tanh(uAmt * (c.x - b.x) / 16.0), 0.0, 100.0);
  if (uKc.w > 0.0) {
    // 店の曲線は、暗い所で色の差を大きくする。ごく薄い寒色（暗い紺・灰色の布）が青緑に浮くので、ならした色のうち「その物の色」を、濃さと明るさでなめらかに引く。濃い色（葉・青い物）と暖色は動かさない
    vec2 own = b.yz - tab(6, b.x / 100.0).rg;
    float ch = length(own), h = hue(own + vec2(1e-4, 0.0));
    c.yz -= uKc.x * (1.0 - smoothstep(uKc.y, uKc.z, ch)) * (1.0 - smoothstep(uKcL.x, uKcL.y, b.x)) * smoothstep(uKcH.x, uKcH.y, h) * (1.0 - smoothstep(uKcH.z, uKcH.w, h)) * own;
  }
  vec3 rgb = lab2rgb(c.xyz), q = rgb2lab(axis(rgb));
  if (uNavy == 1) {
    float h = hue(b.yz), w = smoothstep(uJb.y, uJb.z, length(b.yz)) * smoothstep(222.0, 242.0, h) * (1.0 - smoothstep(305.0, 325.0, h));
    vec3 l = rgb2lab(rgb);
    q.yz = mix(q.yz, l.yz + uJb.x * tab(5, l.x / 100.0).gb, w);
  } else if (uNavy == 2) {
    vec4 n = texture(uNav, f), w0 = texture(uOwn, f);
    float w = n.b * (1.0 - smoothstep(uJn.y, uJn.z, b.x));
    if (w > 0.0) {
      vec3 l = rgb2lab(rgb);
      vec2 own = l.yz - tab(6, l.x / 100.0).rg, d = n.rg / max(length(n.rg), 1e-3);
      q.yz = mix(q.yz, own - w0.rg + w0.b * d + uJn.x * tab(6, q.x / 100.0).ba, w);
    }
  }
  if (uCl.z > 0.0) {
    float ch = length(q.yz), h = hue(q.yz), k = ch > uCl.x ? (uCl.x + (uCl.y - uCl.x) * (1.0 - exp(-(ch - uCl.x) / (uCl.y - uCl.x)))) / ch : 1.0;
    q.yz *= mix(1.0, k, smoothstep(uClh.x, uClh.y, h) * (1.0 - smoothstep(uClh.z, uClh.w, h)));
  }
  if (uSkA > 0.0) q.z -= uSkA * smoothstep(uSk.x, uSk.y, q.x) * (1.0 - smoothstep(uSk.z, uSk.w, q.x)) * smoothstep(3.0, 10.0, length(q.yz)) * (1.0 - smoothstep(85.0, 110.0, hue(q.yz)));
  if (uHjOn > 0.0) {
    float ch = length(q.yz), h = hue(q.yz), w = smoothstep(4.0, 12.0, ch);
    vec4 t = tab(4, h / 360.0);
    h = radians(h + t.r * w);
    q.yz = ch * (1.0 + (t.g - 1.0) * w) * vec2(cos(h), sin(h));
  }
  if (uHd.z > 0.0) q.yz *= 1.0 - (1.0 - tab(5, q.x / 100.0).r) * (1.0 - smoothstep(uHd.x, uHd.y, length(q.yz)));
  if (uWy.x > 0.0) {
    float k = uWy.x * smoothstep(uWy.y, uWy.z, q.x);
    q.z -= k * max(q.z - uWy.w, 0.0);
    q.y -= k * uWyG * min(q.y + 0.5, 0.0);
  }
  rgb = lab2rgb(q);
  rgb = sqrt(rgb * rgb + uBk * uBk);
  if (uGd.x > 0.0) {
    // 黒の所だけ。まわりをならした明るさ（黒の底を足した後）で決める
    vec3 g = lab2rgb(vec3(b.x, 0.0, 0.0));
    float w = 1.0 - smoothstep(uGd.y, uGd.z, rgb2lab(sqrt(g * g + uBk * uBk)).x);
    if (w > 0.0) rgb *= 1.0 + uGd.x * w * (texture(uN1, vUv).r * uGd.w + texture(uN2, vUv).a * uGd2) / max(rgb2lab(rgb).x, 2.0);
    // 本物の真っ黒は、一色の平らな黒ではない。色のざらつきと、ゆるいムラを足す
    float w2 = uGk2.z > 0.0 ? 1.0 - smoothstep(uGk2.y, uGk2.z, rgb2lab(sqrt(g * g + uBk * uBk)).x) : 0.0;
    if (w2 > 0.0) {
      vec3 c1 = rgb2lab(rgb), n1 = texture(uN1, vUv).rgb * uGd.w, n2 = texture(uN2, vUv).rgb * uGd2 * 1.25;
      vec4 m4 = texture(uMu, f);
      c1.x = max(c1.x + w2 * (uGk.x * n2.b + uGk.y * m4.g), 0.3);
      c1.yz += w2 * (uGk2.x * n1.gb + uGk.z * n2.rg + uGk.w * m4.ba);
      rgb = lab2rgb(c1);
    }
  }
  o = vec4(clamp(rgb, 0.0, 1.0), 1.0);
}`,
};

// ---------- 撮影の記録（DNG の説明の欄）から、部屋の明かりの明るさと、主役までの距離を読む ----------
// 例: "Sunglasses utsurun F ev=6.3 mode=once … fd=0.82 af=1 …"（fd = 1 ÷ メートル。2026-12-14 より後の写真に入っている）
export function shotInfo(buf) {
  const a = new Uint8Array(buf, 0, Math.min(buf.byteLength, 1 << 18)), key = [...("Sunglasses utsurun")].map((c) => c.charCodeAt(0));
  for (let i = 0; i + 200 < a.length; i++) {
    let j = 0;
    while (j < key.length && a[i + j] === key[j]) j++;
    if (j < key.length) continue;
    let s = "";
    for (let k = i; k < a.length && k < i + 400 && a[k] >= 32 && a[k] < 127; k++) s += String.fromCharCode(a[k]);
    const v = (n) => {
      const m = s.match(new RegExp("\\b" + n + "=(-?[\\d.]+)"));
      return m ? +m[1] : null;
    };
    return { flash: /utsurun F/.test(s), ev: v("ev"), fd: v("fd"), af: v("af") };
  }
  return null;
}

export class RealLook {
  constructor(e) {
    this.e = e;
    this.sets = {};
    for (const [k, v] of Object.entries(SHADERS)) e.progs[k] = e._program(S.VS, wrap(v), k);
  }

  _tex(w, h, data, { linear = true, repeat = false, f32 = false } = {}) {
    const gl = this.e.gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texImage2D(gl.TEXTURE_2D, 0, f32 ? gl.RGBA32F : gl.RGBA16F, w, h, 0, gl.RGBA, gl.FLOAT, data);
    const f = linear ? gl.LINEAR : gl.NEAREST;
    for (const [p, v] of [[gl.TEXTURE_MIN_FILTER, f], [gl.TEXTURE_MAG_FILTER, f], [gl.TEXTURE_WRAP_S, repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, p, v);
    return t;
  }

  // 設定（flash・day・jpeg）ごとの、数字の表
  _set(kind) {
    if (this.sets[kind]) return this.sets[kind];
    const P = REAL[kind], film = new R.Film(P), T = new Float32Array(TN * 7 * 4), put = (r, i, v) => T.set(v, (r * TN + i) * 4), q = [0, 0, 0];
    const at = (x, t, k) => R.interp(x, t[0], t[k]);
    // 灰色の道: 灰色の物が、店の曲線の前と後で、明るさごとに何色になるか
    const g6 = [], g7 = [], l = [0, 0, 0], c3 = [0, 0, 0], Pj = { ...P };
    for (let i = 0; i < 400; i++) {
      const y = 2 ** (-9 + (12 * i) / 399), e = P.A.map((a) => Math.log2(Math.max((a[0] + a[1] + a[2]) * y, 1e-3)));
      for (let k = 0; k < 3; k++) l[k] = P.B[k][0] * e[0] + P.B[k][1] * e[1] + P.B[k][2] * e[2];
      film.squash(l);
      film.tone(l[0], l[1], l[2], c3);
      R.lab(c3[0], c3[1], c3[2], q);
      const [ab] = R.shopShift(Pj, q[0], q[1] + at(q[0], P.ab, 1), q[2] + at(q[0], P.ab, 2));
      R.unlab(q[0], ab[0], ab[1], c3);
      R.lab(c3[0], c3[1], c3[2], q);
      g6.push([...q]);
      const a = c3.map((v, k) => R.interp(v, P.jx[0], P.jx[k + 1]));
      R.lab(a[0], a[1], a[2], q);
      g7.push([...q]);
    }
    const by = (g) => {
      const s = [...g].sort((a, b) => a[0] - b[0]);
      return [0, 1, 2].map((k) => s.map((v) => v[k]));
    };
    const G6 = by(g6), G7 = by(g7);
    for (let i = 0; i < TN; i++) {
      const u = i / (TN - 1), L = u * 100;
      put(0, i, [at(L, P.ab, 1), at(L, P.ab, 2), R.interp(L, P.g2.gx, P.g2.ga), R.interp(L, P.g2.gx, P.g2.gc)]);
      put(1, i, [1, 2, 3, 4].map((k) => at(L, P.lm, k)));
      const p = u * (P.V.length - 1), j = Math.min(P.V.length - 2, p | 0);
      put(2, i, [0, 1, 2].map((k) => P.V[j][k] + (P.V[j + 1][k] - P.V[j][k]) * (p - j)).concat(1));
      put(3, i, [1, 2, 3].map((k) => at(u, P.jx, k)).concat(1));
      put(4, i, P.hj ? [at(u * 360, P.hj, 1), at(u * 360, P.hj, 2), 0, 0] : [0, 1, 0, 0]);
      // 店の曲線を、灰色にかけた時の色
      R.unlab(L, 0, 0, c3);
      const a = c3.map((v, k) => R.interp(v, P.jx[0], P.jx[k + 1]));
      R.lab(a[0], a[1], a[2], q);
      put(5, i, [P.hd ? at(L, P.hd, 1) : 1, q[1], q[2], 0]);
      put(6, i, [R.interp(L, G6[0], G6[1]), R.interp(L, G6[0], G6[2]), R.interp(L, G7[0], G7[1]), R.interp(L, G7[0], G7[2])]);
    }
    const hc = new Float32Array(12 * 3 * 4), hv = new Float32Array(24 * 4 * 4);
    for (let r = 0; r < 3; r++) for (let i = 0; i < 12; i++) hc.set([P.hc[0][r][i] - 1, P.hc[1][r][i], P.hs[0][r][i] - 1, P.hs[1][r][i]], (r * 12 + i) * 4);
    for (let r = 0; r < 4; r++) for (let i = 0; i < 24; i++) hv.set([P.hv[0][r][i] - 1, P.hv[1][r][i], 0, 0], (r * 24 + i) * 4);
    return (this.sets[kind] = { P, film, G6, tab: this._tex(TN, 7, T, { linear: false, f32: true }), hc: this._tex(12, 3, hc, { repeat: true }), hv: this._tex(24, 4, hv, { repeat: true }) });
  }

  // JPEG: 「素直な現像の逆」をかけた値 → 写真の値（0〜1）の表。横は √(値 ÷ 16)
  _inv() {
    if (this.inv) return this.inv;
    const c = this.e.jpegToLinear, n = c.length, d = new Float32Array(TN * 4);
    for (let i = 0, j = 0; i < TN; i++) {
      const v = 16 * (i / (TN - 1)) ** 2;
      while (j < n - 2 && c[j + 1] < v) j++;
      d[i * 4] = Math.min(1, Math.max(0, (j + (c[j + 1] > c[j] ? (v - c[j]) / (c[j + 1] - c[j]) : 0)) / (n - 1)));
    }
    return (this.inv = this._tex(TN, 1, d, { linear: false, f32: true }));
  }

  // 元の画 → 光の量（w×h）。src = { tex, w, h, rec }、xf = 描く範囲 → 元の画の位置
  _light(src, xf, toRgb, w, h, jpeg) {
    const e = this.e, t = e._rt(w, h), rec = src.rec, S0 = rec || src, f = Math.max(Math.hypot(xf[0] * S0.w, xf[3] * S0.h) / w, Math.hypot(xf[1] * S0.w, xf[4] * S0.h) / h), lod = rec || src.mip === false ? 0 : Math.max(0, Math.ceil(Math.log2(f / 4)));
    e._pass("realLight", t, { uSrc: rec ? rec.map : src.tex, uXf: xf, uToRgb: rec ? mul(toRgb, rec.toAces) : toRgb, uN: R.clamp(Math.ceil(f / 2 ** lod - 0.1), 1, 4), uLod: lod, uFullOn: rec && rec.full ? 1 : 0, uFull: rec && rec.full ? rec.full : src.tex, uJpeg: jpeg ? 1 : 0, uInv: jpeg ? this._inv() : src.tex });
    return t;
  }

  _read(t) {
    const gl = this.e.gl, px = new Float32Array(t.w * t.h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
    gl.readPixels(0, 0, t.w, t.h, gl.RGBA, gl.FLOAT, px);
    return px;
  }

  // フラッシュの色合わせ（uts-real-white.js）→ 端末の白で現像した画（ACES）から、使う白の sRGB への行列。写真ごとに 1 回。
  // RAW を開いた時に決めてあれば、それを使う（拾い直しも、その白でしてある）
  _white(src, im) {
    const e = this.e, lt = im.meta && im.meta.light;
    let w = (src.rec && src.rec.white) || im.realWhite;
    if (!w) {
      const info = im.info || {}, rho = info.flash ? roomShare(im.small, 160, lt, e.ap0ToSrgb, im.meta || {}, info.ev) : 0;
      w = im.realWhite = flashWhite(lt, FLASH_WHITE, rho, (gr, gb) => {
        // 見るのは写真の真ん中 72%（切り抜きを変えても、色は動かない）
        const f = 324 / Math.max(src.w, src.h), tw = Math.round(src.w * f), th = Math.round(src.h * f), t = this._light(src, [0.72, 0, 0.14, 0, 0.72, 0.14, 0, 0, 1], mul(inv(lt.cam), e.ap0ToSrgb), tw, th, false), px = this._read(t), o = new Float32Array(tw * th * 3);
        e._give(t);
        for (let i = 0; i < tw * th; i++) for (let c = 0; c < 3; c++) o[i * 3 + c] = R.clamp(px[i * 4 + c] * [gr, 1, gb][c], 0, 1);
        return o;
      });
    }
    return { rho: w.rho || 0, k: w.k, m: w.gr === 1 && w.gb === 1 ? e.ap0ToSrgb : mul(mul(mul(lt.cam, [w.gr, 0, 0, 0, 1, 0, 0, 0, w.gb]), inv(lt.cam)), e.ap0ToSrgb) };
  }

  // 距離の AI に渡す絵（8 ビット）。写真の光を、明るい所（97%）が 1 になる明るさで、そのまま画面の値に直した物（見本と同じ作り方）。
  // rect = 写真の中の範囲 [左, 上, 幅, 高さ]（0〜1）
  depthInput(src, im, { flash = false, rect = [0, 0, 1, 1], long = 392 } = {}) {
    const e = this.e, jpeg = im.kind === "jpeg", a = (src.w * rect[2]) / (src.h * rect[3]), q = (v) => Math.max(14, Math.round(v / 14) * 14), w = a >= 1 ? q(long) : q(long * a), h = a >= 1 ? q(long / a) : q(long);
    const toRgb = flash && !jpeg ? this._white(src, im).m : e.ap0ToSrgb, t = this._light(src, [rect[2], 0, rect[0], 0, rect[3], rect[1], 0, 0, 1], toRgb, w, h, jpeg), px = this._read(t), n = w * h, y = new Float32Array(n);
    e._give(t);
    for (let i = 0; i < n; i++) y[i] = Math.max(0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2], 0);
    const g = R.gauss(y, w, h, (4 * Math.max(w, h)) / WORK), k = 1 / Math.max(R.pctLin(g, 97), 1e-4), o = new Uint8Array(n * 4);
    for (let i = 0; i < n * 4; i++) {
      const v = R.clamp(px[i] * k, 0, 1);
      o[i] = i % 4 === 3 ? 255 : 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055) + 0.5;
    }
    return { width: w, height: h, pixels: o };
  }

  // 画素ごとの量（2〜4 枚）を、1 枚の画に
  _map(w, h, a, b, c, d) {
    const o = new Float32Array(w * h * 4);
    for (let i = 0, j = 0; i < w * h; i++, j += 4) {
      if (a) o[j] = a[i];
      if (b) o[j + 1] = b[i];
      if (c) o[j + 2] = c[i];
      if (d) o[j + 3] = d[i];
    }
    return this._tex(w, h, o);
  }

  // 明るさの近い所どうしで、色だけを布 1 枚ぶんの広さにならす（t の 4 つ目 = 明るさ）。t は使い終わる
  _wide(t) {
    const e = this.e;
    for (let i = 0; i < 4; i++) {
      const b = e._rt(t.w, t.h);
      e._pass("realNr", b, { uTex: t, uStep: 1 << i, uSig: 0.5 });
      e._give(t);
      t = b;
    }
    return t;
  }

  // 長く持つ画は、使い回しの棚に戻さない（free で消す）
  _keep(t) {
    t.key = null;
    return t;
  }

  // 写真と切り抜きごとに 1 回だけ決める量（重い）。src = 元の画、m = 切り抜きの中の位置 → 元の画の位置、aspect = 横 ÷ 縦
  base(src, im, m, aspect, { flash = false, depth = null } = {}) {
    const e = this.e, jpeg = im.kind === "jpeg", kind = jpeg ? "jpeg" : flash ? "flash" : "day", set = this._set(kind), P = set.P, info = im.info || null;
    const cw = Math.hypot(m[0] * src.w, m[3] * src.h), ch = Math.hypot(m[1] * src.w, m[4] * src.h), long = Math.min(WORK, Math.round(Math.max(cw, ch)));
    const W = aspect >= 1 ? long : Math.round(long * aspect), H = aspect >= 1 ? Math.round(long / aspect) : long, k0 = long / WORK, time = {}, t0 = performance.now();
    // 1. 光の量
    const white = kind === "flash" ? this._white(src, im) : null, rho = white ? white.rho : 0, toRgb = white ? white.m : e.ap0ToSrgb;
    const L = this._light(src, m, toRgb, W, H, jpeg), px = this._read(L), n = W * H;
    let pl = [0, 1, 2, 3].map((c) => {
      const o = new Float32Array(n);
      for (let i = 0; i < n; i++) o[i] = Math.max(px[i * 4 + c], 0);
      return o;
    });
    time["光を読む"] = performance.now() - t0;
    // 2. 半分の大きさで測る（ざらつきの大きさだけは、縮める前の画で）
    const t9 = performance.now(), noise0 = jpeg ? 0 : R.noiseOf(pl[0], pl[1], pl[2], W, H);
    time["ざらつきの大きさ"] = performance.now() - t9;
    let w = W, h = H;
    const fac = long > 900 ? 2 : 1;
    if (fac > 1) {
      const s = pl.map((p) => R.shrink(p, W, H, fac));
      pl = s.map((p) => p.v);
      w = s[0].w;
      h = s[0].h;
    }
    time["縮める"] = performance.now() - t9 - time["ざらつきの大きさ"];
    let dep = null;
    if (depth && depth.rect) {
      dep = new Float32Array(w * h);
      const D = depth.raw, dw = depth.w, dh = depth.h, q = depth.rect;
      for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
        const u = (x + 0.5) / w, v = (y + 0.5) / h, sx = R.clamp(((m[0] * u + m[1] * v + m[2] - q[0]) / q[2]) * dw - 0.5, 0, dw - 1), sy = R.clamp(((m[3] * u + m[4] * v + m[5] - q[1]) / q[3]) * dh - 0.5, 0, dh - 1);
        const a = Math.min(sx | 0, dw - 2), b = Math.min(sy | 0, dh - 2), s = sx - a, t = sy - b, k = b * dw + a;
        dep[i] = (D[k] * (1 - s) + D[k + 1] * s) * (1 - t) + (D[k + dw] * (1 - s) + D[k + dw + 1] * s) * t;
      }
    }
    const mt = im.meta || {}, lv = mt.iso > 0 && mt.shutter > 0 && mt.aperture > 0 ? Math.log2((mt.aperture ** 2 / mt.shutter / mt.iso) * 100) : 12;
    const z = info && info.fd > 0 && info.af !== 0 ? 1 / info.fd : 0;
    const Q = R.prepare({ r: pl[0], g: pl[1], b: pl[2], full: src.rec && src.rec.full ? pl[3] : null, w, h, depth: dep, z, rho, lv, span: mt.span || 0, P, film: set.film, jpeg, flash, noise: 0, time }), noise = noise0 / Math.sqrt(Q.p97);
    // 3. 色のざらつき取り（色の比だけの地図。細かい明るさは、描く時の画の物を使う）
    let chroma = null;
    const t1 = performance.now();
    if (!jpeg && noise > 0) {
      const nh = P.dnx ? R.ss(noise, P.dnx[1], P.dnx[2]) : 0, kd = 1 - R.ss(Q.p97, 0.06, 0.12);
      let a = e._rt(W, H);
      e._pass("realNr0", a, { uTex: L, uP97: Q.p97, uR: Math.max(0.8 * k0, 0.3) });
      // 広げる回数は 4 回。生データがとても暗い写真（書き出しの刻みの粗さが、同心円の色むらになる）だけ 6 回
      for (let i = 0; i < (nh > 0 ? 4 + 2 * Math.round(kd) : 4); i++) {
        const b = e._rt(W, H);
        e._pass("realNr", b, { uTex: a, uStep: Math.max(1, Math.round(2 ** i * k0)), uSig: 3 * noise * (0.7 + 0.3 * nh) });
        e._give(a);
        a = b;
      }
      chroma = e._rt(W, H);
      e._pass("realNr1", chroma, { uTex: a, uSig: noise, uT: [0.02 - 0.016 * kd, 0.06 - 0.048 * kd, P.cn[0], P.cn[1]], uNh: nh, uNd: P.nd && mt.span > 0 ? [Math.sqrt(P.nd[0] / mt.span / Q.p97), Math.sqrt(P.nd[1] / mt.span / Q.p97), P.nd[2], 1] : [0, 1, 0, 0], uNm: [m[0], m[1], m[2], m[3], m[4], m[5]] });
      e._give(a);
      this._keep(chroma);
    }
    // 4. 紺の物の見分け（フラッシュ）: 生データの時点の色の向き
    let nav = null, guide = null;
    if (P.jn) {
      const c = e._rt(w, h), k = Q.k1, F = Math.max(1, Math.round(4 * k)), i = e._rt(Math.ceil(w / F), Math.ceil(h / F)), j = P.jn;
      e._pass("realClean", c, { uTex: L, uChroma: chroma || L, uChromaOn: chroma ? 1 : 0 });
      const s = e._blur(c, 2.5 * k);
      e._pass("realNavIn", i, { uTex: s, uP97: Q.p97, uF: F });
      e._release([c, s]);
      const v = this._wide(i);
      nav = this._keep(e._rt(v.w, v.h));
      e._pass("realNav", nav, { uTex: v, uC: j.c, uH: j.h, uD: ((j.d || 0) * Math.PI) / 180 });
      guide = this._keep(v);
    }
    e._give(L);
    time["色のざらつき取り"] = performance.now() - t1;
    // 部屋の明かり（フラッシュなし）: 光の色と、光の足りなさ（u）
    const cast = P.wl && !flash ? roomCast(P.wl, mt, P.A, P.B, P.sm[3], lv + Math.min(0, Math.log2(Math.max(Q.p97, 1e-4) / 0.2)), Q.farF, Q.gray) : null, bk = P.bk.slice(0, 3).map((v, i) => (cast && P.wl.bk ? v + (P.wl.bk[i] - v) * cast.u : v) / 255);
    return { kind, P, set, wl: cast, toRgb, jpeg, jc: Q.jc, m0: m, p97: Q.p97, yc: Number.isFinite(Q.yc) ? Q.yc : 1e4, z, rho, noise, chroma, W, H, k0, w, h, S: Q, nav, guide, A: this._map(w, h, Q.g1.k, Q.g1.m, Q.g2.k, Q.g2.m), D: this._map(w, h, null, Q.SAT, Q.e, null),
      bk: bk.map((v) => v * (P.bkz && z > 0 ? R.interp(Math.log2(z), P.bkz[0], P.bkz[1]) : 1)), Q: { sky: Q.sky, DK: Q.DK, wk: Q.wk, mc: Q.mc, umq: Q.um ? Q.um.q : undefined, gray: Q.gray && Q.gray.map((v) => +v.toFixed(3)), cast: cast && { hi: cast.hi.map((v) => +v.toFixed(3)), sh: cast.sh.map((v) => +v.toFixed(3)), u: +cast.u.toFixed(3) }, kappa: Q.um ? Math.log2(Q.um.k) : null, white: white && white.k }, time, ms: performance.now() - t0 };
  }

  // 露出のつまみごとに決める量。b = base の結果
  expose(b, src, m, exposure = 0) {
    const e = this.e, t0 = performance.now(), { w, h, P } = b, Q = R.finish(b.S, exposure);
    const f = { ...b, S: null, e0: Q.e0, wk: Q.wk, B: this._map(w, h, Q.gl && Q.gl.k, Q.gl && Q.gl.m, Q.gh && Q.gh.k, Q.gh && Q.gh.m), C: this._map(w, h, Q.VG, Q.HX, Q.GLW, Q.wn), own: null };
    // 紺の物の青みを残す: ならした色を、小さく描いて測る
    if (b.nav) {
      const g = b.guide, i = e._rt(g.w, g.h), lab = this._draw(src, m, f, g.w, g.h, 0, 0, g.w, g.h, { grain: false, stage: "lab" });
      e._pass("realOwnIn", i, { uTex: lab, uGuide: g, uTab: b.set.tab });
      e._give(lab);
      const s = e._blur(i, (6 * Math.max(g.w, g.h)) / WORK), v = this._wide(i);
      f.own = this._keep(e._rt(g.w, g.h));
      e._pass("realOwn", f.own, { uTex: s, uWide: v });
      e._release([s, v]);
    }
    f.ms = b.ms + performance.now() - t0;
    return f;
  }

  _del(list) {
    const gl = this.e.gl;
    for (const t of list) if (t) (gl.deleteTexture(t.tex || t), t.fb && gl.deleteFramebuffer(t.fb));
  }
  free(f) {
    if (f) this._del([f.B, f.C, f.own]);
  }
  freeBase(b) {
    if (b) this._del([b.A, b.D, b.nav, b.guide, b.chroma]);
  }

  // 粒の強さのゆるいムラ（画の全体に 1 枚。大きさは描く大きさによらない）
  _mu(aspect) {
    const e = this.e, w = aspect >= 1 ? 338 : Math.round(338 * aspect), h = aspect >= 1 ? Math.round(338 / aspect) : 338, key = `${w}x${h}:${e.seed}`;
    if (this.mu && this.mu.key2 === key) return this.mu;
    if (this.mu) (e.gl.deleteTexture(this.mu.tex), e.gl.deleteFramebuffer(this.mu.fb));
    const n = this._noise(0, 0, w, h, 1.875, 7);
    n.t.key = null;
    n.t.key2 = key;
    // 値の大きさを 1 にそろえる
    const o = e._rt(w, h);
    e._pass("realGain", o, { uTex: n.t, uK: 1 / n.norm });
    e.gl.deleteTexture(n.t.tex);
    e.gl.deleteFramebuffer(n.t.fb);
    o.key = null;
    o.key2 = key;
    return (this.mu = o);
  }

  _noise(x0, y0, w, h, sg, k) {
    const e = this.e, raw = e._rt(w, h), W = C.gaussWeights(Math.max(sg, 0.3));
    e._pass("noise4", raw, { uOrigin: [x0, y0], uSize: [w, h], uSeed: (e.seed + k * 7919) >>> 0 });
    const t = e._blur(raw, Math.max(sg, 0.3));
    e._give(raw);
    return { t, norm: W.reduce((s, v, i) => s + (i ? 2 : 1) * v * v, 0) };
  }

  // 描く。画の全体の大きさ VW×VH のうち、左上 x0,y0 から bw×bh。stage = "light"・"base"・"soft"・"lab"（店の曲線の手前の L*a*b*）なら、そこで止める
  _draw(src, xf, f, VW, VH, x0, y0, bw, bh, { grain = true, stage = "" } = {}) {
    const e = this.e, { P, set } = f, k1 = Math.max(VW, VH) / WORK, rt = () => e._rt(bw, bh), toCrop = [bw / VW, 0, x0 / VW, 0, bh / VH, y0 / VH, 0, 0, 1], T = { uTab: set.tab, uToCrop: toCrop, uToMap: mul(inv(f.m0), xf) };
    const L = this._light(src, xf, f.toRgb, bw, bh, f.jpeg), A = rt();
    if (stage === "light") return e._give(A), L;
    const dn = f.jpeg ? 0 : P.dn + (P.dnx ? (P.dnx[0] - P.dn) * R.ss(f.noise, P.dnx[1], P.dnx[2]) : 0);
    e._pass("realBase", A, { ...T, uTex: L, uP97: f.p97, uCap: P.hr && !f.jpeg ? P.hr.cap : [0, 0], uBridge: [P.br, f.jpeg ? f.jc || 0 : P.bx || 0, f.yc], uJpeg: f.jpeg ? 1 : 0, uChroma: f.chroma || L, uChromaOn: f.chroma ? 1 : 0, uMapD: f.D, uLuma: [dn * (1 + 0.35 * R.ss(f.noise, 0.03, 0.06)), 0.022 + Math.max(f.noise - 0.03, 0), Math.max(1, k1)] });
    e._give(L);
    if (stage === "base") return A;
    // 甘さ（赤と青のずれは、横の回で）
    const B = rt(), sc = Math.max(VW, VH) / 720, so = [Math.max(P.soft, 0.05), P.rs, k1];
    e._pass("realSoft", B, { ...T, uTex: A, uDir: [1 / bw, 0], uSoft: so, uCa: [P.ca[0] * sc, P.ca[1] * sc, P.ca[2], VH / VW] });
    e._pass("realSoft", A, { ...T, uTex: B, uDir: [0, 1 / bh], uSoft: so, uCa: [0, 0, 1, 1] });
    e._give(B);
    if (stage === "soft") return A;
    // 粒
    let n1 = null, n2 = null, mu = null;
    if (grain) (n1 = this._noise(x0, y0, bw, bh, 0.6 * k1, 1)), (n2 = this._noise(x0, y0, bw, bh, 1.7 * k1, 2)), (mu = this._mu(VW / VH));
    const m = P.g2.big, nm = 1 / Math.hypot(1 - m, m), g3 = (q) => (Array.isArray(q[0]) ? q.flat() : q);
    const F = rt(), lc = P.lc && P.lc[0];
    e._pass("realFilm", F, {
      ...T, uTex: A, uMapA: f.A, uMapB: f.B, uMapC: f.C, uTm: [P.tm.b, P.tm.m, f.e0, P.vg ? 0 : P.rd], uTmL: P.tm.bl ?? P.tm.b, uVh: P.vh,
      uLc: lc ? [lc[0], lc[3], 1] : [0, 1, 0], uLcw: lc ? [...P.lcb, ...P.lcw] : [0, 1, 0, 1], uHq: P.hq ? [P.hq[0], P.hq[1], P.hq[2], 1] : [0, 0, 1, 0], uSh: P.sh ? [P.sh[0], P.sh[1], 1] : [9, 1, 0], uShW: P.sh && P.shw ? P.shw.slice(0, 3) : [0, 0, 1], uShC: P.shw ? P.shw.slice(3, 5) : [0, 1], uShD: P.shw ? P.shw.slice(5, 7) : [0, 0],
      uA: g3(P.A), uB: g3(P.B), uC: g3(P.C), uRange: [P.lo, P.hi - P.lo], uSmX: P.sm[0], uSmY: P.sm[1], uSmK: P.sm[2], uSmW: P.sm[3], uSd: P.sd, uSn: P.sn ? [P.sn[0], P.sn[1], 1] : [0, 0, 0], uSnR: P.sn ? P.sn[2] : [-1, 0, 1, 2], uSnP: P.sn && P.sn[4] ? [(P.sn[4] * k1) / bw, (P.sn[4] * k1) / bh] : [0, 0], uSnU: P.sn && P.sn[3] ? P.sn[3] : [0.35, 0.8], uWh: f.wl ? f.wl.hi : [0, 0, 0], uWhS: f.wl ? f.wl.sk : [0, 0, 0], uWs: f.wl ? f.wl.sh : [0, 0, 0], uWk: f.wl ? [P.wl.w[0], P.wl.w[1], (P.wl.top[0] ?? P.wl.top) * f.wl.u, 1] : [0, 1, 0, 0], uWt: f.wl && P.wl.top[0] !== undefined ? P.wl.top.slice(1) : [-1.6, 0.6], uMud: f.wl ? f.wl.mud : [0, 0, 0, 0], uMudQ: P.wl && P.wl.mud && P.wl.mud[4] ? P.wl.mud[4].slice(0, 4) : [0, 1, 0, 1], uMudP: P.wl && P.wl.mud && P.wl.mud[4] ? P.wl.mud[4][4] : 0, uMudG: P.wl && P.wl.mud && P.wl.mud[4] && P.wl.mud[4][6] != null ? [...P.wl.mud[4].slice(6, 8), ...(P.wl.mud[4][8] != null ? P.wl.mud[4].slice(8, 10) : P.wl.mud[4].slice(6, 8))] : [-20, -19, -20, -19], uMudF: P.wl && P.wl.mud && P.wl.mud[4] ? P.wl.mud[4][5] || 0 : 0, uMudR: P.wl && P.wl.mud ? [...P.wl.mud[2], ...(P.wl.mud[3] || [1, 0])] : [-1, 0, 1, 0], uWc: f.wl && P.wl.gc ? [(P.wl.gc[0] - 1) * f.wl.u * (P.wd ? f.wk : 1), P.wl.gc[1]] : [0, 0], uFog: f.wl ? f.wl.fog : [-20, -20, -20], uFogD: f.wl ? f.wl.fogD : [0, 0, 0], uMudD: f.wl ? f.wl.mudD : [0, 0, 0], uWarm: P.wl && P.wl.warm ? P.wl.warm.slice(0, 2) : [0, 0], uWarmL: P.wl && P.wl.warm ? P.wl.warm.slice(2, 4) : [-20, -19], uFaceQ: P.wl && P.wl.face ? P.wl.face.slice(0, 4) : [0, 1, 0, 1], uFaceP: P.wl && P.wl.face ? P.wl.face[4] : 0, uRedW: P.wl && P.wl.red ? P.wl.red : [90, 91], uPwr: P.pw ? [P.pw[2][0], P.pw[2][1], 1, 0] : [0, 1, 0, 0], uPw: P.pw ? P.pw[0].flatMap((l, i) => [l, P.pw[1][i], 0]) : new Array(24).fill(0), uWoOn: P.wo ? (P.wo[5] === undefined ? 1 : P.wo[5] + (1 - P.wo[5]) * (f.wl ? f.wl.u : 0)) : 0, uWo: P.wo ? P.wo[0].flatMap((l, i) => [l, P.wo[1][i], P.wo[2][i]]) : [0, 0, 1, 1, 0, 1, 2, 0, 1, 3, 0, 1, 4, 0, 1, 5, 0, 1], uRr: P.rr ? P.rr[0].flatMap((l, i) => [l, P.rr[1][i]]) : [0, 0, 1, 0, 2, 0, 3, 0, 4, 0, 5, 0, 6, 0], uRrH: P.rr ? P.rr[2] : [0, 1, 2, 3], uRrC: P.rr ? [...P.rr[3], 1] : [0, 1, 0], uWoH: P.wo ? P.wo[3] : [0, 1, 2, 3], uWoC: P.wo ? P.wo[4] : [0, 1, 2, 3], uStOn: P.st ? 1 - (P.st[5] || 0) * (f.wl ? f.wl.u : 0) : 0, uSm: P.st ? P.st[0].flatMap((l, i) => [P.st[1][i], P.st[2][i]]) : new Array(20).fill(1), uSt: P.st ? P.st[0].flatMap((l, i) => [l, P.st[3][i], P.st[4][i]]) : new Array(30).fill(0), uHc: set.hc, uHv: set.hv,
      uN1: n1 ? n1.t : A, uN2: n2 ? n2.t : A, uMu: mu || A, uGrain: grain ? [1, ((1 - m) * nm) / n1.norm, (m * nm) / n2.norm, 0.46 / n2.norm].map((v, i) => (i && f.wl ? v * (1 + (P.wl.gr[i - 1] - 1) * f.wl.u) : v)) : [0, 0, 0, 0], uCw: P.g2.cw, uDbg: stage === "expo" ? 1 : 0,
    });
    e._give(A);
    if (stage === "lab" || stage === "expo") {
      if (n1) e._release([n1.t, n2.t]);
      return F;
    }
    // 輪郭立て（細かい → 中くらい）と、店の色の道
    const b1 = e._blur(F, Math.max(0.9 * k1, 0.3)), S1 = rt();
    e._pass("realSharp", S1, { uTex: F, uBlur: b1, uAmt: P.g2.us });
    e._release([F, b1]);
    const b2 = e._blur(S1, Math.max(2.4 * k1, 0.3)), out = rt();
    e._pass("realShop", out, {
      ...T, uTex: S1, uBlur: b2, uAmt: P.g2.us2, uNavy: P.jn ? (f.nav && f.own ? 2 : 0) : P.jb ? 1 : 0, uJb: P.jb || [0, 0, 1], uJn: P.jn ? [P.jn.k, P.jn.L[0], P.jn.L[1]] : [0, 0, 1], uNav: f.nav || f.D, uOwn: f.own || f.D,
      uKc: P.kc ? [P.kc.k, P.kc.c[0], P.kc.c[1], 1] : [0, 0, 1, 0], uKcL: P.kc ? P.kc.L : [0, 1], uKcH: P.kc ? P.kc.h : [0, 1, 2, 3],
      uCl: P.cl ? [P.cl[0], P.cl[1], 1] : [0, 1, 0], uClh: P.clh || [0, 1, 2, 3], uSk: P.sk ? P.sk.slice(1) : [0, 1, 2, 3], uSkA: P.sk ? P.sk[0] : 0, uHjOn: P.hj ? 1 : 0, uHd: P.hd ? [P.hd[2][0], P.hd[2][1], 1] : [0, 1, 0], uWy: P.wy ? P.wy.slice(0, 4) : [0, 0, 1, 0], uWyG: P.wy ? P.wy[4] || 0 : 0,
      uBk: f.bk, uN1: n1 ? n1.t : S1, uN2: n2 ? n2.t : S1, uGd: grain && P.gd ? [P.gd[0], P.gd[1], P.gd[2], 1 / n1.norm] : [0, 0, 1, 0], uGd2: n2 ? 0.8 / n2.norm : 0, uMu: mu || S1, uGk: grain && P.gk ? P.gk[0] : [0, 0, 0, 0], uGk2: grain && P.gk ? P.gk[1] : [0, 0, 0],
    });
    e._release([S1, b2]);
    if (n1) e._release([n1.t, n2.t]);
    return out;
  }

  // Engine の _renderRegion と同じ形で返す
  render(src, xf, f, VW, VH, x0, y0, bw, bh, opt) {
    const rgb = this._draw(src, xf, f, VW, VH, x0, y0, bw, bh, opt);
    return { rgb, glow: null, bloom: 0, warm: 0, used: [rgb] };
  }
}
SHADERS.realGain = `
uniform sampler2D uTex;
uniform float uK;
void main() { o = texture(uTex, vUv) * uK; }`;
