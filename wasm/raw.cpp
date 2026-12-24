// RAW（DNG など）を読む部品。LibRaw 0.22.2 を、ページで動く形（WebAssembly）にする（2026-11-05）。
// 読み方は、パソコンの道具（rawpy）と、前の C++ の画の処理（アプリ/app/src/main/cpp/engine.cpp の decode）と同じ:
//   ACES（AP0）の色・光の量のまま（ガンマ 1）・明るさの自動補正なし・16 ビット。
//   6000 画素幅を超える RAW（17 Ultra の 5000 万画素）は、半分の大きさで読む。
//   白の合わせ方は、撮ったときの値が使えれば使い、使えなければ昼の光の値。
// 縦の写真は、LibRaw が向きを直してから渡す（dcraw_make_mem_image が flip を当てる）。
#include <emscripten/emscripten.h>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

#include "libraw/libraw.h"
#include "libraw/libraw_internal.h"

namespace {
LibRaw* R = nullptr;
libraw_processed_image_t* img = nullptr;
libraw_processed_image_t* thumb = nullptr;
std::string meta;

void freeImages() {
  if (img) LibRaw::dcraw_clear_mem(img);
  if (thumb) LibRaw::dcraw_clear_mem(thumb);
  img = nullptr;
  thumb = nullptr;
}

std::string esc(const char* s) {
  std::string o;
  for (const char* p = s; p && *p; p++) {
    unsigned char c = (unsigned char)*p;
    if (c == '"' || c == '\\') {
      o += '\\';
      o += (char)c;
    } else if (c >= 0x20) {
      o += (char)c;
    }
  }
  return o;
}

// ---- レンズの明るさむらの補正（DNG の OpcodeList2 の GainMap）----
// LibRaw は GainMap を読むだけでかけないので、色を作る前の RAW の値に、ここでかける（2026-11-05）。
// 表の位置は画（ActiveArea）の中の 0〜1 の相対の位置。値は黒を引いた光の量に倍率をかける。
uint32_t be32(const uint8_t* p) { return (uint32_t(p[0]) << 24) | (uint32_t(p[1]) << 16) | (uint32_t(p[2]) << 8) | p[3]; }
double beD(const uint8_t* p) {
  uint64_t v = 0;
  for (int i = 0; i < 8; i++) v = (v << 8) | p[i];
  double d;
  std::memcpy(&d, &v, 8);
  return d;
}
float beF(const uint8_t* p) {
  uint32_t v = be32(p);
  float f;
  std::memcpy(&f, &v, 4);
  return f;
}

// 下の四隅の補正で、端数を四捨五入した時に上へ動いた画素の印（1 画素 1 ビット。拾い直しを頼まれた時だけ作る）。
// 見本の道具は端数を切り捨てている。写りの数字は見本の画の上で決めたので、拾い直しでは印の付いた画素を 1 下げて、同じ値にする
bool upOn = false;
std::vector<uint8_t> upBits;

int applyGainMaps() {
  const auto& op = R->imgdata.color.dng_levels.rawopcodes[1];  // OpcodeList2
  ushort* raw = R->imgdata.rawdata.raw_image;
  if (!op.data || op.len < 4 || !raw) return 0;
  const uint8_t* b = static_cast<const uint8_t*>(op.data);
  const auto& S = R->imgdata.sizes;
  const auto& C = R->imgdata.color;
  float black = C.black + (C.cblack[0] + C.cblack[1] + C.cblack[2] + C.cblack[3]) / 4.0f;
  if (C.cblack[4] && C.cblack[5]) {
    float s = 0;
    for (unsigned i = 0; i < C.cblack[4] * C.cblack[5]; i++) s += C.cblack[6 + i];
    black += s / (C.cblack[4] * C.cblack[5]);
  }
  const int H = S.height, W = S.width;
  uint32_t n = be32(b), applied = 0;
  size_t p = 4;
  for (uint32_t k = 0; k < n && p + 16 <= op.len; k++) {
    uint32_t id = be32(b + p), size = be32(b + p + 12);
    const uint8_t* q = b + p + 16;
    p += 16 + size;
    if (id != 9 || size < 76 || p > op.len) continue;
    uint32_t top = be32(q), left = be32(q + 4), bottom = be32(q + 8), right = be32(q + 12);
    uint32_t rowPitch = be32(q + 24), colPitch = be32(q + 28), nv = be32(q + 32), nh = be32(q + 36);
    double sv = beD(q + 40), sh = beD(q + 48), ov = beD(q + 56), oh = beD(q + 64);
    uint32_t planes = be32(q + 72);
    if (!nv || !nh || !planes || size < 76 + 4ull * nv * nh * planes || rowPitch == 0 || colPitch == 0) continue;
    std::vector<float> g(size_t(nv) * nh);
    for (uint32_t i = 0; i < nv * nh; i++) g[i] = beF(q + 76 + 4ull * i * planes);  // 1 面目だけ使う（CFA は 1 面）
    for (uint32_t r = top; r < bottom && r < (uint32_t)H; r += rowPitch) {
      double fy = ((r + 0.5) / H - ov) / (sv > 0 ? sv : 1);
      fy = std::min(std::max(fy, 0.0), double(nv - 1));
      uint32_t y0 = std::min(uint32_t(fy), nv > 1 ? nv - 2 : 0);
      float ty = nv > 1 ? float(fy - y0) : 0.f;
      ushort* row = raw + size_t(r + S.top_margin) * S.raw_pitch / 2 + S.left_margin;
      for (uint32_t c = left; c < right && c < (uint32_t)W; c += colPitch) {
        double fx = ((c + 0.5) / W - oh) / (sh > 0 ? sh : 1);
        fx = std::min(std::max(fx, 0.0), double(nh - 1));
        uint32_t x0 = std::min(uint32_t(fx), nh > 1 ? nh - 2 : 0);
        float tx = nh > 1 ? float(fx - x0) : 0.f;
        auto at = [&](uint32_t y, uint32_t x) { return g[size_t(std::min(y, nv - 1)) * nh + std::min(x, nh - 1)]; };
        float gain = (at(y0, x0) * (1 - tx) + at(y0, x0 + 1) * tx) * (1 - ty) + (at(y0 + 1, x0) * (1 - tx) + at(y0 + 1, x0 + 1) * tx) * ty;
        float v = (row[c] - black) * gain + black;
        v = std::min(std::max(v, 0.0f), 65535.0f);
        row[c] = ushort(v + 0.5f);
        if (upOn && row[c] > v) {
          size_t i = size_t(row - raw) + c;
          upBits[i >> 3] |= uint8_t(1 << (i & 7));
        }
      }
    }
    applied++;
  }
  return int(applied);
}
int gainMapsApplied = 0;

// ---- 黒のすぐ上の暗い所の赤紫かぶりを防ぐ（2026-11-15）----
// 原因: 光がほぼ届いていない所の値は「黒の基準 ± ノイズ」。LibRaw は黒の基準より下を 0 に切り捨てるので、
//   平均が本当の値より上にずれる（ノイズの大きさの約 0.4 倍）。そのずれに白の色合わせの倍率（赤 2.3・青 1.7・緑 1）が
//   かかり、暗い所が赤紫になる（夜道の地面で、切り捨てる前は 2.4/2.4/2.2、切り捨てると 3.6/2.7/2.9）。
// 対処: 切り捨てる前の RAW の値で、まわりの同じ色の画素 5×5 個の平均（黒より下もそのまま数える）を求め、
//   平均が黒の基準＋ノイズ 1 個分より暗い所は平均に置き換え、4 個分より明るい所はそのまま、間はなめらかにつなぐ。
//   ノイズの大きさは、黒より下に出た値の広がりから求める。黒より下の画素が 2% 未満の写真（昼の写真）は何もしない。
int shadowsQuieted = 0;
int quietShadows() {
  ushort* raw = R->imgdata.rawdata.raw_image;
  const auto& S = R->imgdata.sizes;
  const auto& C = R->imgdata.color;
  if (!raw || R->imgdata.idata.filters < 1000) return 0;  // 2×2 の並びの RAW だけ
  float black = C.black + (C.cblack[0] + C.cblack[1] + C.cblack[2] + C.cblack[3]) / 4.0f;
  if (C.cblack[4] && C.cblack[5]) {
    float s = 0;
    for (unsigned i = 0; i < C.cblack[4] * C.cblack[5]; i++) s += C.cblack[6 + i];
    black += s / (C.cblack[4] * C.cblack[5]);
  }
  const int RH = S.raw_height, RW = S.raw_pitch / 2;
  if (RH < 16 || RW < 16 || black <= 0) return 0;
  const size_t total = size_t(RH) * RW;
  double s2 = 0;
  size_t nb = 0;
  for (size_t i = 0; i < total; i++) {
    float d = black - raw[i];
    if (d > 0) s2 += double(d) * d, nb++;
  }
  if (nb < total / 50) return 0;
  const float sigma = float(std::sqrt(s2 / nb));
  if (sigma < 0.5f) return 0;
  // 同じ色（2 つおき）の画素で、横 5 個の合計 → 縦 5 個の合計
  auto same = [](int i, int k, int n) {
    int j = i + 2 * k;
    if (j < 0) return i & 1;
    if (j >= n) return ((n - 1 - (i & 1)) / 2) * 2 + (i & 1);
    return j;
  };
  std::vector<float> hsum(total);
  for (int y = 0; y < RH; y++) {
    const ushort* row = raw + size_t(y) * RW;
    float* o = hsum.data() + size_t(y) * RW;
    for (int x = 0; x < RW; x++) {
      float s = 0;
      for (int k = -2; k <= 2; k++) s += row[same(x, k, RW)];
      o[x] = s;
    }
  }
  const float lo = black + sigma, span = 3.0f * sigma;
  for (int y = 0; y < RH; y++) {
    const float* r[5];
    for (int k = -2; k <= 2; k++) r[k + 2] = hsum.data() + size_t(same(y, k, RH)) * RW;
    ushort* row = raw + size_t(y) * RW;
    for (int x = 0; x < RW; x++) {
      float m = (r[0][x] + r[1][x] + r[2][x] + r[3][x] + r[4][x]) / 25.0f;
      float t = (m - lo) / span;
      if (t >= 1.0f) continue;
      t = t <= 0 ? 0 : t * t * (3 - 2 * t);
      float v = m + (row[x] - m) * t;
      row[x] = ushort(std::min(std::max(v, 0.0f), 65535.0f) + 0.5f);
    }
  }
  return 1;
}
}  // namespace

// ---- センサーがあふれた所の「超えた量」の地図（2026-12-16）----
// 近い物にフラッシュが当たると、まず緑だけがセンサーの上限に届く。赤・青にはまだ陰影が残っている。
// LibRaw は白の倍率を掛けたあと各色を上限で切るので、その陰影は画には残らない（白い板になる）。
// ここでは、色を作る前の RAW で「緑が上限の何倍だったか」を、近くの あふれていない所の 緑÷赤・緑÷青 から見積もる。
// 画の 3 色は変えない。地図だけを別に渡す（1 ます = RAW の 2×2。向きは出来上がる画と同じ。値 = log2(倍率) ÷ 2 × 255。0 = あふれていない）
namespace {
std::vector<uint8_t> overMap;
int overW = 0, overH = 0, overCount = 0;
// あふれた所の本当の色あい（白を合わせたあとの 赤÷緑・青÷緑）。粗い ます目、1 ます 2 バイト。値 = (log2(比) ÷ 4 + 0.5) × 255
std::vector<uint8_t> tintMap;
int tintW = 0, tintH = 0;

void makeOverMap() {
  overMap.clear();
  tintMap.clear();
  overW = overH = overCount = tintW = tintH = 0;
  ushort* raw = R->imgdata.rawdata.raw_image;
  if (!raw || !R->imgdata.idata.filters) return;
  const auto& S = R->imgdata.sizes;
  const auto& C = R->imgdata.color;
  float black = C.black + (C.cblack[0] + C.cblack[1] + C.cblack[2] + C.cblack[3]) / 4.0f;
  if (C.cblack[4] && C.cblack[5]) {
    float s = 0;
    for (unsigned i = 0; i < C.cblack[4] * C.cblack[5]; i++) s += C.cblack[6 + i];
    black += s / (C.cblack[4] * C.cblack[5]);
  }
  const float span = float(C.maximum) - black;
  const int bw = S.width / 2, bh = S.height / 2;
  if (span <= 0 || bw < 64 || bh < 64) return;
  // 2×2 の中の色の並び
  int pos[4];
  for (int i = 0; i < 4; i++) pos[i] = R->COLOR(i >> 1, i & 1);
  auto block = [&](int by, int bx, float& r, float& g, float& b) {
    r = b = 0;
    g = 0;
    for (int i = 0; i < 4; i++) {
      float v = (float(raw[size_t(S.top_margin + by * 2 + (i >> 1)) * S.raw_width + S.left_margin + bx * 2 + (i & 1)]) - black) / span;
      if (pos[i] == 0) r = v;
      else if (pos[i] == 2) b = v;
      else g = std::max(g, v);
    }
  };
  const float CLIPV = 0.97f, SAFE = 0.95f;
  const float* cm = C.cam_mul;
  float mn = std::min(cm[0], std::min(cm[1], cm[2])), mx = std::max(cm[0], std::max(cm[1], cm[2]));
  const float* wm = (mn > 0 && mx / mn > 1.3f) ? cm : C.pre_mul;
  const bool wbOk = wm[0] > 0 && wm[1] > 0 && wm[2] > 0;
  const float mR = wbOk ? wm[0] / wm[1] : 1, mB = wbOk ? wm[2] / wm[1] : 1;
  // あふれた面の地図（2×2 ブロック = 1 ます）。あとで、つながった面ごとに番号を振る
  const int cw = (bw + 1) / 2, chh = (bh + 1) / 2;
  std::vector<int> lab(size_t(cw) * chh, 0);
  // 1 回目: ます目（32×32 ブロック）ごとに、あふれる手前の明るい所の 緑÷赤・緑÷青（対数の平均）
  const int T = 32, tw = (bw + T - 1) / T, th = (bh + T - 1) / T;
  std::vector<double> sr(size_t(tw) * th, 0), sb(size_t(tw) * th, 0);
  std::vector<int> cn(size_t(tw) * th, 0);
  long clipped = 0;
  for (int by = 0; by < bh; by++)
    for (int bx = 0; bx < bw; bx++) {
      float r, g, b;
      block(by, bx, r, g, b);
      if (g >= CLIPV) clipped++;
      if (g >= 0.90f || r * mR > 1.0f || b * mB > 1.0f) lab[size_t(by / 2) * cw + bx / 2] = -1;
      if (g < 0.6f || g >= SAFE || r < 0.02f || r >= SAFE || b < 0.02f || b >= SAFE) continue;
      size_t t = size_t(by / T) * tw + bx / T;
      sr[t] += std::log(g / r);
      sb[t] += std::log(g / b);
      cn[t]++;
    }
  if (clipped < 16) return;
  double gr = 0, gb = 0;
  long gc = 0;
  for (size_t t = 0; t < cn.size(); t++) gc += cn[t];
  if (gc < 64) return;
  // ます目をならす（左右・上下に BR ます ずつの平均を PASS 回）。板の内側は見本が無いので、まわりの見本を数の重みつきで広く平均する
  auto boxBlur = [&](std::vector<double>& a, int BR, int PASS) {
    std::vector<double> tmp(a.size());
    for (int p = 0; p < PASS; p++) {
      for (int y = 0; y < th; y++)
        for (int x = 0; x < tw; x++) {
          double s = 0; int n = 0;
          for (int d = -BR; d <= BR; d++) { int xx = x + d; if (xx < 0 || xx >= tw) continue; s += a[size_t(y) * tw + xx]; n++; }
          tmp[size_t(y) * tw + x] = s / n;
        }
      for (int y = 0; y < th; y++)
        for (int x = 0; x < tw; x++) {
          double s = 0; int n = 0;
          for (int d = -BR; d <= BR; d++) { int yy = y + d; if (yy < 0 || yy >= th) continue; s += tmp[size_t(yy) * tw + x]; n++; }
          a[size_t(y) * tw + x] = s / n;
        }
    }
  };
  std::vector<double> cnD(cn.begin(), cn.end());
  boxBlur(sr, 4, 3); boxBlur(sb, 4, 3); boxBlur(cnD, 4, 3);
  gc = 0;
  std::vector<float> kr(size_t(tw) * th), kb(size_t(tw) * th);
  std::vector<char> ok(size_t(tw) * th, 0);
  for (size_t t = 0; t < ok.size(); t++) {
    gr += sr[t]; gb += sb[t]; gc += cn[t];
    if (cnD[t] >= 4) { kr[t] = float(sr[t] / cnD[t]); kb[t] = float(sb[t] / cnD[t]); ok[t] = 1; }
  }
  if (gc < 64) return;
  // 見本の無い ます目は、となりの ます目から埋める
  for (int it = 0; it < tw + th; it++) {
    std::vector<char> ok2 = ok;
    bool any = false;
    for (int y = 0; y < th; y++)
      for (int x = 0; x < tw; x++) {
        size_t t = size_t(y) * tw + x;
        if (ok[t]) continue;
        float a = 0, c = 0; int n = 0;
        for (int dy = -1; dy <= 1; dy++)
          for (int dx = -1; dx <= 1; dx++) {
            int yy = y + dy, xx = x + dx;
            if (yy < 0 || xx < 0 || yy >= th || xx >= tw || !ok[size_t(yy) * tw + xx]) continue;
            a += kr[size_t(yy) * tw + xx]; c += kb[size_t(yy) * tw + xx]; n++;
          }
        if (n) { kr[t] = a / n; kb[t] = c / n; ok2[t] = 1; any = true; }
      }
    ok.swap(ok2);
    if (!any) break;
  }
  {
    // 埋めたあとの段を消す
    std::vector<double> a(kr.begin(), kr.end()), c(kb.begin(), kb.end());
    boxBlur(a, 3, 2); boxBlur(c, 3, 2);
    for (size_t t = 0; t < a.size(); t++) { kr[t] = float(a[t]); kb[t] = float(c[t]); }
  }
  auto tile = [&](const std::vector<float>& k, int by, int bx) {
    float fy = std::min(std::max((by + 0.5f) / T - 0.5f, 0.0f), float(th - 1)), fx = std::min(std::max((bx + 0.5f) / T - 0.5f, 0.0f), float(tw - 1));
    int y0 = std::min(int(fy), std::max(th - 2, 0)), x0 = std::min(int(fx), std::max(tw - 2, 0));
    int y1 = std::min(y0 + 1, th - 1), x1 = std::min(x0 + 1, tw - 1);
    float ty = fy - y0, tx = fx - x0;
    return (k[size_t(y0) * tw + x0] * (1 - tx) + k[size_t(y0) * tw + x1] * tx) * (1 - ty) + (k[size_t(y1) * tw + x0] * (1 - tx) + k[size_t(y1) * tw + x1] * tx) * ty;
  };
  // あふれた面ごとの比: 近くの ます目の比は、となりの別の物（白い袖など）の色がまざって、1 つの面の中でぶれる（肌が桃色と黄色のまだらになる）。
  // つながった面ごとに、その面の中の「あふれる寸前の画素」から比を 1 つ作る。色のぶれが大きい面（色の違う物がつながった面）は、ます目の比のまま
  const float SLOPE_MAX = 0.3f, SLOPE_ON = 1.0f;
  int nlab = 0;
  {
    std::vector<int> st;
    for (int y = 0; y < chh; y++)
      for (int x = 0; x < cw; x++) {
        if (lab[size_t(y) * cw + x] != -1) continue;
        lab[size_t(y) * cw + x] = ++nlab;
        st.push_back(y * cw + x);
        while (!st.empty()) {
          int q = st.back(); st.pop_back();
          int qy = q / cw, qx = q % cw;
          if (qx > 0 && lab[q - 1] == -1) { lab[q - 1] = nlab; st.push_back(q - 1); }
          if (qx < cw - 1 && lab[q + 1] == -1) { lab[q + 1] = nlab; st.push_back(q + 1); }
          if (qy > 0 && lab[q - cw] == -1) { lab[q - cw] = nlab; st.push_back(q - cw); }
          if (qy < chh - 1 && lab[q + cw] == -1) { lab[q + cw] = nlab; st.push_back(q + cw); }
        }
      }
  }
  // 面ごと: [0] 重み [1] 緑÷赤 [2] 緑÷青 [3][4] その 2 乗 [5] 見本の数 [6] 明るさ [7] その 2 乗 [8][9] 明るさ×比。
  // あとで [0] = 面の比を使う割合、[1][2] = 面の比、[3][4] = 明るくなるほど比が伸びる度合い、[5] = 見本の明るさ に書き換える
  std::vector<double> ls(size_t(nlab + 1) * 10, 0);
  for (int by = 0; by < bh; by++)
    for (int bx = 0; bx < bw; bx++) {
      int l = lab[size_t(by / 2) * cw + bx / 2];
      if (!l) continue;
      float r, g, b;
      block(by, bx, r, g, b);
      if (g < 0.6f || g >= SAFE || r < 0.02f || r >= SAFE || b < 0.02f || b >= SAFE) continue;
      // あふれに近い画素ほど重く（面の内側の色に近い）
      double w = (g - 0.6) / 0.35; w *= w;
      double xr = std::log(g / r), xb = std::log(g / b);
      double* a = &ls[size_t(l) * 10];
      double x = std::log(g);
      a[0] += w; a[1] += w * xr; a[2] += w * xb; a[3] += w * xr * xr; a[4] += w * xb * xb; a[5] += 1;
      a[6] += w * x; a[7] += w * x * x; a[8] += w * x * xr; a[9] += w * x * xb;
    }
  for (int l = 1; l <= nlab; l++) {
    double* a = &ls[size_t(l) * 10];
    if (a[5] < 64 || a[0] <= 0) { a[0] = 0; continue; }
    double mr = a[1] / a[0], mb2 = a[2] / a[0];
    double sd = std::sqrt(std::max(std::max(a[3] / a[0] - mr * mr, a[4] / a[0] - mb2 * mb2), 0.0));
    double t = std::min(std::max((sd - 0.10) / 0.06, 0.0), 1.0);
    // 肌などは明るい所ほど緑が強くなる（てかりが乗る）。あふれた所は見本より明るいので、その伸びを測っておく。
    // 伸びは 0〜SLOPE_MAX に収める（伸ばしすぎると緑かぶりになる）
    double mx = a[6] / a[0], vx = a[7] / a[0] - mx * mx;
    double sr = 0, sb = 0;
    if (vx > 1e-4) { sr = (a[8] / a[0] - mx * mr) / vx; sb = (a[9] / a[0] - mx * mb2) / vx; }
    // 伸びが大きい・向きが逆の面は、別の物（白い器と木の机など）がまざっている。そこでは伸びを使わない
    if (sr < -0.1 || sr > 0.35 || sb < -0.1 || sb > 0.35) sr = sb = 0;
    double u = 1 - t * t * (3 - 2 * t);
    a[0] = u; a[1] = mr; a[2] = mb2;
    a[3] = std::min(std::max(sr, 0.0), double(SLOPE_MAX)) * u * SLOPE_ON; a[4] = std::min(std::max(sb, 0.0), double(SLOPE_MAX)) * u * SLOPE_ON; a[5] = mx;
  }
  // 2 回目: 出来上がる画の向きで、超えた量を書く。
  // overMap = 緑が上限を何倍超えたか。tintMap = 白の倍率を掛けたあとの 赤・青が上限を何倍超えたか（赤は緑より先に切られる）
  const int flip = S.flip;
  overW = (flip & 4) ? bh : bw;
  overH = (flip & 4) ? bw : bh;
  overMap.assign(size_t(overW) * overH, 0);
  tintW = overW; tintH = overH;
  tintMap.assign(size_t(tintW) * tintH * 2, 0);
  auto enc = [](float f) { return uint8_t(std::log2(std::min(std::max(f, 1.0f), 4.0f)) / 2.0f * 255.0f + 0.5f); };
  auto ss = [&](float v) { float t = std::min(std::max((v - 0.90f) / (CLIPV - 0.90f), 0.0f), 1.0f); return t * t * (3 - 2 * t); };
  for (int orow = 0; orow < overH; orow++)
    for (int ocol = 0; ocol < overW; ocol++) {
      int by = orow, bx = ocol;
      if (flip & 4) std::swap(by, bx);
      if (flip & 2) by = bh - 1 - by;
      if (flip & 1) bx = bw - 1 - bx;
      float r, g, b;
      block(by, bx, r, g, b);
      if (g < 0.90f && r * mR <= 1.0f && b * mB <= 1.0f) continue;
      float lr = tile(kr, by, bx), lb = tile(kb, by, bx);
      {
        const double* a = &ls[size_t(lab[size_t(by / 2) * cw + bx / 2]) * 10];
        if (a[0] > 0) {
          lr += float(a[0]) * (float(a[1]) - lr); lb += float(a[0]) * (float(a[2]) - lb);
          // この画素の本当の明るさ（緑）を見本の比でいったん見積もり、そこまで比を伸ばす。
          // 緑 = sqrt(比赤·赤·比青·青) と 比 = 見本の比·(緑/見本の明るさ)^伸び を連立して解いた式
          float q = float(a[3] + a[4]) * 0.5f;
          if (q > 0) {
            float le = 0.5f * (lr + lb + std::log(std::max(std::min(r, 1.0f), 1e-4f)) + std::log(std::max(std::min(b, 1.0f), 1e-4f)));
            float dx = std::min(std::max((le - float(a[5])) / (1 - q), 0.0f), 0.5f);
            lr += float(a[3]) * dx; lb += float(a[4]) * dx;
          }
        }
      }
      float er = std::exp(lr), eb = std::exp(lb);
      // 3 色とも切られた所は色の手がかりが無い。近くから借りた比をやめて、色の無い白（白の倍率どおり）へ寄せる
      if (wbOk) { float t3 = ss(std::min(r, b)); er *= std::pow(mR / er, t3); eb *= std::pow(mB / eb, t3); }
      float gT = g;
      if (g >= 0.90f) {
        // 緑の見積もり: 赤から（a）と青から（c）の平均（対数）。切られた色は「少なくとも上限まではある」ので、
        // もう片方の見積もりまで引き上げてから平均する（切られる境目で値が段にならない）
        float a = er * std::min(r, 1.0f), c = eb * std::min(b, 1.0f), m = std::max(a, c);
        float est = std::sqrt((a + ss(r) * (m - a)) * (c + ss(b) * (m - c)));
        float e = 1 + ss(g) * (est / std::min(g, 1.0f) - 1);
        if (e > 1.0f) {
          gT = g * e;
          uint8_t q = enc(e);
          overMap[size_t(orow) * overW + ocol] = q;
          if (q) overCount++;
        }
      }
      // 赤・青の本当の値: 生データで生きていればその値。生データでも切られていれば、緑の見積もり ÷ その場所の比
      float rT = r + ss(r) * (std::max(r, gT / er) - r), bT = b + ss(b) * (std::max(b, gT / eb) - b);
      size_t o = (size_t(orow) * tintW + ocol) * 2;
      tintMap[o] = enc(rT * mR);
      tintMap[o + 1] = enc(bT * mB);
    }
  if (!overCount) { overMap.clear(); tintMap.clear(); overW = overH = tintW = tintH = 0; return; }
}
}  // namespace

// ---- 明るい所の拾い直し（2026-12-23・下書き。既定では切ってある）----
// 見本: _work/写ルンです/逆算_20261222/hlrec.py（同じ計算）。
// LibRaw（highlight=0）は、白の倍率を掛けたあと「緑が飛ぶ高さ」で赤・青も切る。赤は 1.1〜1.2 段、青は .6〜1 段、まだ飛んでいない情報が残っている。
// ここでは切る前の値から 3 色を作り直す。①緑だけ飛んだ所は、残っている赤と青から緑を求める ②青が飛んだ所は赤から、赤だけ飛んだ所は青から
// ③3 色とも飛んだ所は「飛んだ」印を付ける。描き足しはしない。
// 渡し方: sg_pixels() の画は変えない。拾い直した光の画を、もう 1 枚別に渡す（1 ます = RAW の 2×2。向きは出来上がる画と同じ）。
//   recMap  = カメラの 3 色（端末の白 × sg_rec_make に渡した倍率。1 = いままで切っていた高さ。それを超える所もある）。RGB9_E5（WebGL2 の UNSIGNED_INT_5_9_9_9_REV でそのまま渡せる）
//             2×2 をまとめただけで、色の補間をしない（暗い所のざらつきが、補間で赤・青に寄らない。見本の式もこの画の上で決めた）
//   recFull = 3 色とも飛んだ印（0〜255）。どこも飛んでいなければ空
//   recMat  = カメラの 3 色（端末の白を合わせた物。sg_rec_make に渡した倍率を掛ける前）→ ACES の行列（行ごと）
namespace {
int recOn = 0, recW = 0, recH = 0;
float recMs = 0, recMat[9] = {0};
std::vector<uint32_t> recMap;
std::vector<uint8_t> recFull;

struct RecPrep {  // 四隅の補正をかける前に取っておく物
  bool ok = false;
  int bw = 0, bh = 0, top = 0, left = 0, stride = 0, flip = 0;
  int col[4] = {0};       // 2×2 の色（0 赤・1 緑・2 青）
  int raw4[4] = {0};      // 同じく LibRaw の番号のまま（緑の 2 つ目 = 3）
  float bk[4] = {0};      // 2×2 の位置ごとの黒
  float hi[3] = {1, 1, 1};
  float mul[4] = {0};     // 生の値 → 端末の白を合わせた 3 色 の倍率
  std::vector<uint8_t> q;  // センサーの値（飛ぶ高さ = 1）。.8 より上を細かく刻む
} rp;

// 0〜1 の値を 1 バイトへ。明るい所の境目（.86〜.985）が大事なので、.8 より上を .0013 きざみにする
inline uint8_t qEnc(float v) {
  if (v <= 0) return 0;
  return uint8_t(v < 0.8f ? v * 125.0f : std::min(100.0f + (v - 0.8f) * 775.0f, 255.0f) + 0.5f);
}
inline float qDec(int c) { return c < 100 ? c / 125.0f : 0.8f + (c - 100) / 775.0f; }

// 速い log2 と 2 のべき（ずれは 1e-5 以下）
inline float flog2(float x) {
  uint32_t u;
  std::memcpy(&u, &x, 4);
  float e = float(int(u >> 23) - 127);
  u = (u & 0x7fffff) | 0x3f800000;
  float m;
  std::memcpy(&m, &u, 4);
  m -= 1.0f;
  return e + m * (1.4426628f + m * (-0.7204878f + m * (0.4729156f + m * (-0.3239718f + m * (0.1913303f + m * (-0.0773144f + m * 0.0148654f))))));
}
inline float fexp2(float x) {
  x = std::min(std::max(x, -60.0f), 60.0f);
  int i = int(std::floor(x));
  float f = x - i;
  float p = 1.0f + f * (0.6931472f + f * (0.2402265f + f * (0.0555036f + f * (0.0096813f + f * 0.0014415f))));
  uint32_t u = uint32_t(i + 127) << 23;
  float s;
  std::memcpy(&s, &u, 4);
  return p * s;
}
inline float sst(float x, float a, float b) {
  float t = std::min(std::max((x - a) / (b - a), 0.0f), 1.0f);
  return t * t * (3 - 2 * t);
}
inline float lim(float z, float m) { return std::min(std::max(z, -m), m); }

struct Grid {
  int w = 0, h = 0;
  std::vector<float> v;
  void init(int W, int H) { w = W; h = H; v.assign(size_t(W) * H, 0); }
  // 画の中の位置（0〜1）で読む（間はなめらかに）
  float at(float fx, float fy) const {
    float x = std::min(std::max(fx * w - 0.5f, 0.0f), float(w - 1)), y = std::min(std::max(fy * h - 0.5f, 0.0f), float(h - 1));
    int x0 = std::min(int(x), std::max(w - 2, 0)), y0 = std::min(int(y), std::max(h - 2, 0)), x1 = std::min(x0 + 1, w - 1), y1 = std::min(y0 + 1, h - 1);
    float tx = x - x0, ty = y - y0;
    const float *a = &v[size_t(y0) * w], *b = &v[size_t(y1) * w];
    return (a[x0] * (1 - tx) + a[x1] * tx) * (1 - ty) + (b[x0] * (1 - tx) + b[x1] * tx) * ty;
  }
};
// 面積の平均で縮める（割り切れない大きさも、重なった分だけ数える）
Grid shrinkTo(const Grid& a, int W, int H) {
  if (W == a.w && H == a.h) return a;
  Grid t, o;
  t.init(W, a.h);
  o.init(W, H);
  auto pass = [](int n, int N, auto&& add) {
    double r = double(n) / N;
    for (int i = 0; i < N; i++) {
      double s = i * r, e = (i + 1) * r;
      for (int j = int(s); j < n && j < e; j++) {
        double c = std::min(e, j + 1.0) - std::max(s, double(j));
        if (c > 1e-9) add(i, j, float(c / r));
      }
    }
  };
  pass(a.w, W, [&](int i, int j, float c) { for (int y = 0; y < a.h; y++) t.v[size_t(y) * W + i] += c * a.v[size_t(y) * a.w + j]; });
  pass(a.h, H, [&](int i, int j, float c) { float* d = &o.v[size_t(i) * W]; const float* s = &t.v[size_t(j) * W]; for (int x = 0; x < W; x++) d[x] += c * s[x]; });
  return o;
}
void gauss(Grid& a, float sg) {
  int r = std::max(1, int(std::lround(sg * 4)));
  std::vector<float> k(r + 1);
  float s = 0;
  for (int i = 0; i <= r; i++) { k[i] = std::exp(-0.5f * i * i / (sg * sg)); s += i ? 2 * k[i] : k[i]; }
  for (auto& x : k) x /= s;
  const int w = a.w, h = a.h;
  std::vector<float> pad(w + 2 * r), t(a.v.size());
  for (int y = 0; y < h; y++) {
    const float* src = &a.v[size_t(y) * w];
    for (int x = -r; x < w + r; x++) pad[x + r] = src[std::min(std::max(x, 0), w - 1)];
    float* d = &t[size_t(y) * w];
    for (int x = 0; x < w; x++) {
      const float* p = &pad[x + r];
      float v = k[0] * p[0];
      for (int i = 1; i <= r; i++) v += k[i] * (p[i] + p[-i]);
      d[x] = v;
    }
  }
  for (int y = 0; y < h; y++) {
    float* d = &a.v[size_t(y) * w];
    const float* c = &t[size_t(y) * w];
    for (int x = 0; x < w; x++) d[x] = k[0] * c[x];
    for (int i = 1; i <= r; i++) {
      const float *u = &t[size_t(std::max(y - i, 0)) * w], *b = &t[size_t(std::min(y + i, h - 1)) * w];
      for (int x = 0; x < w; x++) d[x] += k[i] * (u[x] + b[x]);
    }
  }
}
// 手がかりのある所（重み W）の値を、手がかりの無い所へ、広い所から狭い所へ順に流し込む。wz = W × 値
Grid spreadMap(const Grid& W, const Grid& wz, float p0, float mx, int fw, int fh, float k1) {
  static const float SG[4] = {160, 54, 18, 6};
  Grid p;
  p.init(W.w, W.h);
  std::fill(p.v.begin(), p.v.end(), p0);
  for (float s0 : SG) {
    float s = s0 * k1;
    int k = std::max(1, int(s / 3));
    int gw = std::min(W.w, std::max(8, fw / k)), gh = std::min(W.h, std::max(8, fh / k));
    Grid D = shrinkTo(W, gw, gh), Z = shrinkTo(wz, gw, gh);
    float sg = s * gw / fw;
    gauss(D, sg);
    gauss(Z, sg);
    for (int y = 0; y < p.h; y++)
      for (int x = 0; x < p.w; x++) {
        float fx = (x + 0.5f) / p.w, fy = (y + 0.5f) / p.h, d = D.at(fx, fy), t = sst(d, .001f, .02f);
        if (t <= 0) continue;
        float& o = p.v[size_t(y) * p.w + x];
        o += t * (Z.at(fx, fy) / (d + 1e-9f) - o);
      }
  }
  if (mx > 0)
    for (auto& v : p.v) v = p0 + lim(v - p0, mx);
  return p;
}

// 四隅の補正の前に呼ぶ: センサーの値そのもの（どの色が飛んでいるか）を控える
void recPrepare() {
  rp = RecPrep();
  const ushort* raw = R->imgdata.rawdata.raw_image;
  const auto& S = R->imgdata.sizes;
  const auto& C = R->imgdata.color;
  if (!raw || R->imgdata.idata.filters < 1000 || R->imgdata.idata.colors != 3) return;  // 2×2 の並びの RAW だけ
  rp.bw = S.width / 2; rp.bh = S.height / 2;
  if (rp.bw < 64 || rp.bh < 64) return;
  rp.top = S.top_margin; rp.left = S.left_margin; rp.stride = S.raw_pitch / 2; rp.flip = S.flip;
  float black = 0;
  int seen[3] = {0, 0, 0};
  for (int i = 0; i < 4; i++) {
    int c = R->COLOR(i >> 1, i & 1);
    rp.raw4[i] = c; rp.col[i] = c == 3 ? 1 : c;
    if (rp.col[i] < 0 || rp.col[i] > 2) return;
    seen[rp.col[i]]++;
    float b = float(C.black) + C.cblack[c];
    if (C.cblack[4] && C.cblack[5]) b += C.cblack[6 + ((i >> 1) % C.cblack[4]) * C.cblack[5] + (i & 1) % C.cblack[5]];
    rp.bk[i] = b; black += b / 4;
  }
  if (seen[0] != 1 || seen[1] != 2 || seen[2] != 1) return;
  const float span = float(C.maximum) - black;
  if (span <= 0) return;
  const float inv = 1 / span;
  // カメラによっては白の上限より手前で頭打ちになる。山が立っている所を、本当に飛ぶ高さとみなす
  const int NB = 4096;
  std::vector<uint32_t> hist(NB * 3, 0);
  float top[3] = {0, 0, 0};
  auto each = [&](auto&& f) {
    size_t o = 0;
    for (int by = 0; by < rp.bh; by++) {
      const ushort *r0 = raw + size_t(rp.top + by * 2) * rp.stride + rp.left, *r1 = r0 + rp.stride;
      for (int bx = 0; bx < rp.bw; bx++, o += 3) {
        float v[4] = {(r0[bx * 2] - rp.bk[0]) * inv, (r0[bx * 2 + 1] - rp.bk[1]) * inv, (r1[bx * 2] - rp.bk[2]) * inv, (r1[bx * 2 + 1] - rp.bk[3]) * inv};
        float c[3] = {0, 0, 0};
        for (int i = 0; i < 4; i++) c[rp.col[i]] = std::max(c[rp.col[i]], v[i]);
        f(o, c);
      }
    }
  };
  each([&](size_t, const float* c) {
    for (int k = 0; k < 3; k++) { top[k] = std::max(top[k], c[k]); hist[k * NB + std::min(int(c[k] * (NB - 1)), NB - 1)]++; }
  });
  const double N = double(rp.bw) * rp.bh;
  for (int k = 0; k < 3; k++) {
    if (!(top[k] > .5f && top[k] < .985f)) continue;
    double n = 0;
    for (int i = int(top[k] * .985f * (NB - 1)) + 1; i < NB; i++) n += hist[k * NB + i];
    if (n / N > 5e-4) rp.hi[k] = top[k];
  }
  rp.q.resize(size_t(rp.bw) * rp.bh * 3);
  const float ih[3] = {1 / rp.hi[0], 1 / rp.hi[1], 1 / rp.hi[2]};
  each([&](size_t o, const float* c) { for (int k = 0; k < 3; k++) rp.q[o + k] = qEnc(c[k] * ih[k]); });
  rp.ok = true;
}

// 現像のあと（LibRaw が使った倍率が決まってから。生の値はまだ残っている）に呼ぶ
void recScale() {
  const auto& C = R->imgdata.color;
  if (!rp.ok) return;
  rp.ok = false;
  // scale_colors のあと: pre_mul は最小の色を 1 にした倍率、maximum は黒を引いた上限。その積が、LibRaw が掛けた倍率と同じ
  if (!R->imgdata.rawdata.raw_image || C.maximum <= 0) return;
  for (int i = 0; i < 4; i++) rp.mul[i] = C.pre_mul[rp.raw4[i]] / float(C.maximum) * (rp.col[i] == 1 ? 0.5f : 1.0f);
  for (int i = 0; i < 4; i++) if (!(rp.mul[i] > 0)) return;
  for (int i = 0; i < 3; i++)
    for (int j = 0; j < 3; j++) {
      double s = 0;
      for (int k = 0; k < 3; k++) s += LibRaw_constants::aces_rgb[i][k] * C.rgb_cam[k][j];
      recMat[i * 3 + j] = float(s);
    }
  rp.ok = true;
}
// 2×2 をまとめた、端末の白を合わせた 3 色。1 = いままで切っていた高さ
inline void recCam(const ushort* raw, int by, int bx, float* a) {
  const ushort *r0 = raw + size_t(rp.top + by * 2) * rp.stride + rp.left + bx * 2, *r1 = r0 + rp.stride;
  const size_t i0 = r0 - raw, i1 = r1 - raw;
  auto up = [](size_t i) { return (upBits[i >> 3] >> (i & 7)) & 1; };
  a[0] = a[1] = a[2] = 0;
  a[rp.col[0]] += (r0[0] - up(i0) - rp.bk[0]) * rp.mul[0];
  a[rp.col[1]] += (r0[1] - up(i0 + 1) - rp.bk[1]) * rp.mul[1];
  a[rp.col[2]] += (r1[0] - up(i1) - rp.bk[2]) * rp.mul[2];
  a[rp.col[3]] += (r1[1] - up(i1 + 1) - rp.bk[3]) * rp.mul[3];
}

// フラッシュの色合わせを決めるための小さな画: 写真の真ん中 72%（全体で長い辺 450）。赤・青に倍率を掛け、飛ぶ高さ（1）で切ってから平均する。向きは生のまま
std::vector<float> probeMap;
int probeN = 0;
void recProbe(float gr, float gb) {
  probeMap.clear(); probeN = 0;
  const ushort* raw = R->imgdata.rawdata.raw_image;
  if (!rp.ok || !raw) return;
  const double f = std::max(1.0, std::max(rp.bw, rp.bh) / 450.0);
  const int W = int(rp.bw / f + 0.5), H = int(rp.bh / f + 0.5);
  for (int y = int(H * .14); y < int(H * .86); y++)
    for (int x = int(W * .14); x < int(W * .86); x++) {
      int y0 = int(y * f), y1 = std::min(std::max(y0 + 1, int((y + 1) * f)), rp.bh), x0 = int(x * f), x1 = std::min(std::max(x0 + 1, int((x + 1) * f)), rp.bw);
      float s[3] = {0, 0, 0}, a[3];
      for (int by = y0; by < y1; by++)
        for (int bx = x0; bx < x1; bx++) {
          recCam(raw, by, bx, a);
          a[0] *= gr; a[2] *= gb;
          for (int c = 0; c < 3; c++) s[c] += std::min(std::max(a[c], 0.0f), 1.0f);
        }
      const float n = float((y1 - y0) * (x1 - x0));
      for (int c = 0; c < 3; c++) probeMap.push_back(s[c] / n);
      probeN++;
    }
}

// 拾い直す。gr・gb = 端末の白のあとに赤・青に掛ける倍率（フラッシュの写真は、白い物の赤と青がそろう白で拾い直さないと、飛んだ所の色がずれる）
void recMake(float gr, float gb) {
  recMap.clear(); recFull.clear(); recW = recH = 0;
  const ushort* raw = R->imgdata.rawdata.raw_image;
  if (!rp.ok || !raw) return;
  const int bw = rp.bw, bh = rp.bh;
  const float k1 = std::max(bw, bh) / 1350.0f;
  auto cam = [&](int by, int bx, float* a) {
    recCam(raw, by, bx, a);
    a[0] *= gr; a[2] *= gb;
    for (int c = 0; c < 3; c++) a[c] = std::max(a[c], 1e-5f);
  };
  // 値ごとの重みを先に表にする
  float QV[256], QS[256], QP[256];
  for (int i = 0; i < 256; i++) {
    float q = qDec(i), p = std::min(std::max(q / .86f, 0.0f), 1.0f);
    QS[i] = sst(q, .93f, .985f); QV[i] = 1 - sst(q, .86f, .93f); QP[i] = p * p * p * p;
  }
  // 1 回目: 手がかり（飛ぶ手前の所の色の関係）を集める。手がかりはどのみち広くならすので、粗います目に足し込む
  const int cell = std::max(1, int(6 * k1 / 3)), step = cell >= 6 ? 2 : 1;
  const int gw = std::max(8, bw / cell), gh = std::max(8, bh / cell);
  Grid Wb, Zb, Wr, Zr, Wg, Zxy, Zx;   // Zxy = 重み×y、Zx = 重み×x（p0 が決まってから y - p0·x にする）
  for (Grid* g : {&Wb, &Zb, &Wr, &Zr, &Wg, &Zxy, &Zx}) g->init(gw, gh);
  std::vector<float> cn(size_t(gw) * gh, 0);
  double nTot = 0, sb = 0, sbz = 0, n0 = 0, X = 0, Y = 0, XX = 0, XY = 0, n1 = 0, wy = 0, wx = 0;
  bool any = false;
  for (int by = 0; by < bh; by += step) {
    int gy = std::min(int(int64_t(by) * gh / bh), gh - 1);
    for (int bx = 0; bx < bw; bx += step) {
      const uint8_t* q = &rp.q[(size_t(by) * bw + bx) * 3];
      size_t t = size_t(gy) * gw + std::min(int(int64_t(bx) * gw / bw), gw - 1);
      cn[t] += 1; nTot += 1;
      float vRB = QV[q[0]] * QV[q[2]];
      if (vRB <= 0) continue;
      float a[3];
      cam(by, bx, a);
      float lR = flog2(a[0]), lB = flog2(a[2]), d = lB - lR, z = lim(d, 2);
      float w1 = vRB * QP[q[2]], w2 = vRB * QP[q[0]], w3 = vRB * QV[q[1]] * QP[q[1]];
      Wb.v[t] += w1; Zb.v[t] += w1 * z; Wr.v[t] += w2; Zr.v[t] += w2 * z;
      sb += w1; sbz += double(w1) * z;
      if (w3 < 1e-6f) continue;
      float x = lim(-d, 3), y = lim(flog2(a[1]) - lB, 3), e = y - .47f * x;
      float n = w3 * fexp2(e * e * (-1.442695f / (2 * .22f * .22f)));
      Wg.v[t] += n; Zxy.v[t] += n * y; Zx.v[t] += n * x;
      n0 += n; X += double(n) * x; Y += double(n) * y; XX += double(n) * x * x; XY += double(n) * x * y;
      if (std::fabs(x) < .35f) { n1 += n; wy += double(n) * y; wx += double(n) * x; }
    }
  }
  for (Grid* g : {&Wb, &Zb, &Wr, &Zr, &Wg, &Zxy, &Zx})
    for (size_t t = 0; t < cn.size(); t++) g->v[t] /= std::max(cn[t], 1.0f);
  // 青が飛んだ所・赤が飛んだ所の 青/赤
  float g0 = sb / nTot > 2e-4 ? float(sbz / sb) : 0.0f;
  Grid pv = spreadMap(Wb, Zb, g0, 2, bw, bh, k1), pr = spreadMap(Wr, Zr, g0, 0, bw, bh, k1);
  // 緑 = 青 × (赤/青)^p0 × 2^c
  double kk = std::min(1.0, n0 / nTot / 3e-4), p0 = .47, c0 = 0;
  if (kk > 0) {
    X /= n0; Y /= n0; XX /= n0; XY /= n0;
    p0 = .47 + kk * (std::min(std::max((XY - X * Y + .47 * .05) / (XX - X * X + .05), .3), .7) - .47);
    c0 = kk * std::min(std::max(Y - p0 * X, -.2), .2);
  }
  for (size_t t = 0; t < Zxy.v.size(); t++) Zxy.v[t] -= float(p0) * Zx.v[t];
  Grid pc = spreadMap(Wg, Zxy, float(c0), .08f, bw, bh, k1);
  const float cw = float(std::min(1.0, n1 / nTot / 1e-4) * std::min(std::max((wy - .5 * wx) / (n1 + 1e-9), -.06), .06)), P0 = float(p0);
  // 2 回目: 出来上がる画の向きで書く
  const int flip = rp.flip;
  recW = (flip & 4) ? bh : bw; recH = (flip & 4) ? bw : bh;
  recMap.assign(size_t(recW) * recH, 0);
  recFull.assign(size_t(recW) * recH, 0);
  auto pack = [](const float* v) {  // RGB9_E5
    float m = std::min(std::max(v[0], std::max(v[1], v[2])), 65000.0f);
    uint32_t u;
    std::memcpy(&u, &m, 4);
    int e = std::max(-16, int(u >> 23) - 127) + 16;
    u = uint32_t(151 - e) << 23;  // 2 の (24 - e) 乗
    float k;
    std::memcpy(&k, &u, 4);
    if (int(m * k + 0.5f) >= 512) { k *= 0.5f; e++; }
    uint32_t o = uint32_t(e) << 27;
    for (int i = 0; i < 3; i++) o |= uint32_t(std::min(int(v[i] * k + 0.5f), 511)) << (9 * i);
    return o;
  };
  for (int by = 0; by < bh; by++)
    for (int bx = 0; bx < bw; bx++) {
      const uint8_t* q = &rp.q[(size_t(by) * bw + bx) * 3];
      float a[3];
      cam(by, bx, a);
      float sR = QS[q[0]], sG = QS[q[1]], sB = QS[q[2]];
      if (sR > 0 || sG > 0 || sB > 0) {
        const float fx = (bx + 0.5f) / bw, fy = (by + 0.5f) / bh, Rv = a[0], Gv = a[1], Bv = a[2];
        float Rn = Rv, Bn = Bv;
        if (sB > 0) Bn = Bv + sB * (std::min(std::max(Rv * fexp2(pv.at(fx, fy)), Bv), std::max(Bv, Rv)) - Bv);
        if (sR > 0 && sB < 1) Rn = Rv + sR * (1 - sB) * (std::min(std::max(Bv * fexp2(-pr.at(fx, fy)), Rv), 2 * Rv) - Rv);
        if (sG > 0) {
          float xn = lim(flog2(Rn) - flog2(Bn), 3), t = sst(std::fabs(xn), .15f, .5f);
          float Ge = Bn * fexp2((1 - t) * (.5f * xn + cw) + t * (P0 * xn + pc.at(fx, fy)));
          a[1] = Gv + sG * (std::max(Gv, Ge) - Gv);
        }
        a[0] = Rn; a[2] = Bn;
      }
      int r = by, c = bx;  // 向き: 出来上がる画の (行, 列) → 生の (by, bx) の逆
      if (flip & 1) c = bw - 1 - c;
      if (flip & 2) r = bh - 1 - r;
      if (flip & 4) std::swap(r, c);
      size_t i = size_t(r) * recW + c;
      recMap[i] = pack(a);
      uint8_t al = uint8_t(sR * sG * sB * 255 + 0.5f);
      if (al) { recFull[i] = al; any = true; }
    }
  if (!any) recFull.clear();
}
}  // namespace

extern "C" {

// ファイルの中身を渡して開く。buf は sg_close まで消さないこと（LibRaw は写さずに読む）
EMSCRIPTEN_KEEPALIVE int sg_open(const uint8_t* buf, int len) {
  if (!R) R = new LibRaw();
  freeImages();
  R->recycle();
  auto& P = R->imgdata.params;
  P.output_color = 6;  // ACES
  P.gamm[0] = 1.0;
  P.gamm[1] = 1.0;
  P.no_auto_bright = 1;
  P.output_bps = 16;
  P.half_size = 0;
  P.use_camera_wb = 0;
  for (int c = 0; c < 4; c++) P.user_mul[c] = 0;
  return R->open_buffer(buf, (size_t)len);
}

// RAW の中に入っている見本の画（JPEG）を取り出す。速く最初の画を出すのに使う
EMSCRIPTEN_KEEPALIVE int sg_thumb() {
  if (thumb) return 0;
  int r = R->unpack_thumb();
  if (r != LIBRAW_SUCCESS) return r;
  int e = 0;
  thumb = R->dcraw_make_mem_thumb(&e);
  if (!thumb || e != LIBRAW_SUCCESS) return e ? e : -1;
  if (thumb->type != LIBRAW_IMAGE_JPEG) return -3;
  return 0;
}
// 写真の向き（0 そのまま、3 は 180 度、5 は左へ 90 度、6 は右へ 90 度）。見本の画を正しい向きで出すのに使う
EMSCRIPTEN_KEEPALIVE int sg_flip() { return R ? R->imgdata.sizes.flip : 0; }
EMSCRIPTEN_KEEPALIVE const uint8_t* sg_thumb_data() { return thumb ? thumb->data : nullptr; }
EMSCRIPTEN_KEEPALIVE int sg_thumb_size() { return thumb ? (int)thumb->data_size : 0; }

// 明るい所の拾い直しを使うか（既定 0 = 使わない。使わない時の出力は、足す前と 1 画素も変わらない）。sg_develop の前に呼ぶ
EMSCRIPTEN_KEEPALIVE void sg_recover(int on) { recOn = on; }

// 現像する（光の量の画を作る）。half=1 なら半分の大きさで読む（一覧の小さな画を速く作るため）
EMSCRIPTEN_KEEPALIVE int sg_develop(int half) {
  int r = R->unpack();
  if (r != LIBRAW_SUCCESS) return r;
  makeOverMap();
  shadowsQuieted = (R->imgdata.idata.filters && R->imgdata.rawdata.raw_image) ? quietShadows() : 0;
  recMap.clear(); recFull.clear(); recW = recH = 0; recMs = 0; rp = RecPrep();
  if (recOn) { double t0 = emscripten_get_now(); recPrepare(); recMs += float(emscripten_get_now() - t0); }
  upOn = rp.ok;
  upBits.assign(upOn ? (size_t(R->imgdata.sizes.raw_height) * (R->imgdata.sizes.raw_pitch / 2) + 7) / 8 : 0, 0);
  gainMapsApplied = (R->imgdata.idata.filters && R->imgdata.rawdata.raw_image) ? applyGainMaps() : 0;
  auto& P = R->imgdata.params;
  if (half || R->imgdata.sizes.raw_width > 6000) P.half_size = 1;
  float* cm = R->imgdata.color.cam_mul;
  float mn = std::min(cm[0], std::min(cm[1], cm[2])), mx = std::max(cm[0], std::max(cm[1], cm[2]));
  bool camWb = mn > 0 && mx / mn > 1.3f;
  // 2026-11-11 光の色を残すルック（Cinema）のために、現像の前に「昼の光の白の基準 ÷ 端末が決めた白の基準」と、
  // カメラの色 → sRGB の行列を控える（dcraw_process のあとは、昼の基準が端末の基準で上書きされる）。
  // 比は緑を 1 にした値。白い物を昼の基準で現像したときの色（カメラの色）に当たる
  std::string light = "null";
  {
    const float* pm = R->imgdata.color.pre_mul;
    if (camWb && pm[0] > 0 && pm[1] > 0 && pm[2] > 0 && cm[0] > 0 && cm[1] > 0 && cm[2] > 0) {
      double g = double(pm[1]) / cm[1];
      char lb[512];
      const auto& rc = R->imgdata.color.rgb_cam;
      std::snprintf(lb, sizeof lb, "{\"ratio\":[%.6g,1,%.6g],\"cam\":[%.6g,%.6g,%.6g,%.6g,%.6g,%.6g,%.6g,%.6g,%.6g]}",
                    double(pm[0]) / cm[0] / g, double(pm[2]) / cm[2] / g, rc[0][0], rc[0][1], rc[0][2], rc[1][0], rc[1][1],
                    rc[1][2], rc[2][0], rc[2][1], rc[2][2]);
      light = lb;
    }
  }
  if (camWb) {
    P.use_camera_wb = 1;
  } else {
    for (int c = 0; c < 3; c++) P.user_mul[c] = R->imgdata.color.pre_mul[c];
    P.user_mul[3] = R->imgdata.color.pre_mul[1];
  }
  r = R->dcraw_process();
  if (r != LIBRAW_SUCCESS) return r;
  int e = 0;
  img = R->dcraw_make_mem_image(&e);
  if (!img || e != LIBRAW_SUCCESS) return e ? e : -1;
  if (img->colors != 3 || img->bits != 16) return -2;
  recScale();

  const auto& O = R->imgdata.other;
  const auto& I = R->imgdata.idata;
  const auto& S = R->imgdata.sizes;
  char b[2048];
  std::snprintf(b, sizeof b,
                "{\"make\":\"%s\",\"model\":\"%s\",\"lens\":\"%s\",\"iso\":%g,\"shutter\":%g,\"aperture\":%g,"
                "\"focal\":%g,\"timestamp\":%lld,\"flip\":%d,\"rawWidth\":%d,\"rawHeight\":%d,\"width\":%d,"
                "\"height\":%d,\"half\":%d,\"wb\":\"%s\",\"gainMaps\":%d,\"light\":%s}",
                esc(I.make).c_str(), esc(I.model).c_str(), esc(R->imgdata.lens.Lens).c_str(), O.iso_speed, O.shutter,
                O.aperture, O.focal_len, (long long)O.timestamp, S.flip, S.raw_width, S.raw_height, img->width,
                img->height, P.half_size, camWb ? "camera" : "daylight", gainMapsApplied, light.c_str());
  meta = b;
  // 画だけ残して、LibRaw の中の大きな作業用の領域を先に空ける（拾い直しを頼まれている時は、生の値がまだ要るので sg_rec_make のあとで）
  if (!rp.ok) R->recycle();
  return 0;
}

EMSCRIPTEN_KEEPALIVE int sg_width() { return img ? img->width : 0; }
EMSCRIPTEN_KEEPALIVE int sg_height() { return img ? img->height : 0; }
EMSCRIPTEN_KEEPALIVE const uint16_t* sg_pixels() { return img ? reinterpret_cast<const uint16_t*>(img->data) : nullptr; }
EMSCRIPTEN_KEEPALIVE const uint8_t* sg_over() { return overMap.empty() ? nullptr : overMap.data(); }
EMSCRIPTEN_KEEPALIVE int sg_over_w() { return overW; }
EMSCRIPTEN_KEEPALIVE int sg_over_h() { return overH; }
EMSCRIPTEN_KEEPALIVE const uint8_t* sg_tint() { return tintMap.empty() ? nullptr : tintMap.data(); }
EMSCRIPTEN_KEEPALIVE int sg_tint_w() { return tintW; }
EMSCRIPTEN_KEEPALIVE int sg_tint_h() { return tintH; }
// 拾い直しの手順: sg_recover(1) → sg_develop → sg_rec_ready が 1 なら（要れば sg_rec_probe）→ sg_rec_make
EMSCRIPTEN_KEEPALIVE int sg_rec_ready() { return rp.ok ? 1 : 0; }
EMSCRIPTEN_KEEPALIVE const float* sg_rec_probe(float gr, float gb) { recProbe(gr, gb); return probeMap.empty() ? nullptr : probeMap.data(); }
EMSCRIPTEN_KEEPALIVE int sg_rec_probe_n() { return probeN; }
EMSCRIPTEN_KEEPALIVE void sg_rec_make(float gr, float gb) {
  double t0 = emscripten_get_now();
  recMake(gr, gb);
  rp = RecPrep(); probeMap = {}; probeN = 0; upBits = {};
  R->recycle();
  recMs += float(emscripten_get_now() - t0);
}
// 拾い直した光の画（頼まれていない時・2×2 の並びでない RAW の時は null）と、3 色とも飛んだ印（どこも飛んでいなければ null）
EMSCRIPTEN_KEEPALIVE const uint32_t* sg_rec() { return recMap.empty() ? nullptr : recMap.data(); }
EMSCRIPTEN_KEEPALIVE const uint8_t* sg_rec_full() { return recFull.empty() ? nullptr : recFull.data(); }
EMSCRIPTEN_KEEPALIVE int sg_rec_w() { return recW; }
EMSCRIPTEN_KEEPALIVE int sg_rec_h() { return recH; }
EMSCRIPTEN_KEEPALIVE const float* sg_rec_mat() { return recMat; }
EMSCRIPTEN_KEEPALIVE float sg_rec_ms() { return recMs; }
EMSCRIPTEN_KEEPALIVE const char* sg_meta() { return meta.c_str(); }
EMSCRIPTEN_KEEPALIVE const char* sg_error(int code) { return libraw_strerror(code); }

EMSCRIPTEN_KEEPALIVE void sg_close() {
  freeImages();
  if (R) R->recycle();
}

}  // extern "C"
