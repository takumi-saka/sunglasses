// 写真ごとの「距離の地図」の小さな控え（2026-12-23）。
// 写ルンですの「本物寄せ」は、フラッシュの光の落ち方と空の見分けに距離を使う。一覧の小さな画を作るたびに距離を読むと重いので、
// 撮った時・編集で開いた時に読んだ地図を小さくして覚えておき、小さな画も、保存した写真と同じ写りにする。
const BOX = "sg-depth-v1", LONG = 96, FLOOR = 0.05; // FLOOR = いちばん遠い所の値（engine.js の setDepth と同じ）
const at = (key) => new URL(`depth/${encodeURIComponent(key)}.bin`, document.baseURI).href;

// d = { raw（近いほど大きい値）, w, h, rect（写真のどこを読んだか。0〜1 の x, y, 幅, 高さ） }
export function packDepth(d) {
  const s = Math.max(1, Math.ceil(Math.max(d.w, d.h) / LONG)), w = Math.max(2, Math.floor(d.w / s)), h = Math.max(2, Math.floor(d.h / s));
  const a = new Float32Array(w * h);
  let top = 1e-6;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x0 = Math.floor((x * d.w) / w), x1 = Math.floor(((x + 1) * d.w) / w), y0 = Math.floor((y * d.h) / h), y1 = Math.floor(((y + 1) * d.h) / h);
    let t = 0;
    for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) t += d.raw[j * d.w + i];
    top = Math.max(top, (a[y * w + x] = Math.max(t / ((x1 - x0) * (y1 - y0)) - FLOOR, 0)));
  }
  // 1 画素 1 バイト。遠い所（0 に近い値）ほど細かく残す（空の見分けは、いちばん遠い所の値で決まる）
  const out = new Uint8Array(28 + w * h);
  new Float32Array(out.buffer, 0, 7).set([w, h, top, ...(d.rect || [0, 0, 1, 1])]);
  for (let i = 0; i < a.length; i++) out[28 + i] = Math.round(255 * Math.sqrt(a[i] / top));
  return out;
}

export function unpackDepth(buf) {
  if (!buf || buf.byteLength < 32) return null;
  const [w, h, top, ...rect] = new Float32Array(buf, 0, 7), q = new Uint8Array(buf, 28);
  if (!(w > 1 && h > 1 && top > 0) || q.length !== w * h) return null;
  return { raw: Float32Array.from(q, (v) => FLOOR + top * (v / 255) ** 2), w, h, rect };
}

export async function keepDepth(key, d) {
  if (!key || !d || !d.raw || !d.rect) return;
  try {
    await (await caches.open(BOX)).put(at(key), new Response(packDepth(d), { headers: { "Content-Type": "application/octet-stream" } }));
    window.dispatchEvent(new CustomEvent("sg-depth", { detail: key }));
  } catch (e) {
    console.warn("depth memo", e); // 覚えられなくても、写真の保存には関わらない
  }
}

// 写真を消した時に、控えも消す
export async function dropDepth(key) {
  try {
    await (await caches.open(BOX)).delete(at(key));
  } catch {
    // 控えが無い・使えない時は、する事が無い
  }
}

export async function recallDepth(key) {
  try {
    const r = await (await caches.open(BOX)).match(at(key));
    return r ? unpackDepth(await r.arrayBuffer()) : null;
  } catch {
    return null;
  }
}
