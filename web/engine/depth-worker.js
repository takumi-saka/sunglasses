// 距離を読む AI（Depth Anything V2 Small）を、画面を止めないように裏で動かす係（2026-12-04）。
// 写真は外へ送らない。AI の部品は自分のページの ai/ から読む。
import * as ort from "../ai/ort.wasm.min.mjs";

ort.env.wasm.numThreads = 1; // GitHub のページでは、並べて動かすための決まり（COOP/COEP）が付かないので 1 本
ort.env.wasm.wasmPaths = new URL("../ai/", import.meta.url).href;
const MODEL = new URL("../ai/depth-anything-v2-small-q.onnx", import.meta.url).href, SIZE = 27258801;
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];
let ready = null;

async function load(url, id) {
  const res = await fetch(url);
  if (!res.ok) throw new Error("model " + res.status);
  const total = +res.headers.get("content-length") || SIZE, parts = [];
  let got = 0;
  for (const rd = res.body.getReader(); ;) {
    const { done, value } = await rd.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    self.postMessage({ id, progress: Math.min(0.99, got / total) });
  }
  const buf = new Uint8Array(got);
  let o = 0;
  for (const p of parts) (buf.set(p, o), (o += p.length));
  return ort.InferenceSession.create(buf, { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
}

self.onmessage = async (e) => {
  const { id, width, height, pixels, model } = e.data;
  try {
    ready ||= load(model || MODEL, id);
    const session = await ready.catch((err) => ((ready = null), Promise.reject(err)));
    self.postMessage({ id, progress: 1 });
    const n = width * height, x = new Float32Array(3 * n);
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) x[c * n + i] = (pixels[i * 4 + c] / 255 - MEAN[c]) / STD[c];
    const t0 = performance.now();
    const out = await session.run({ [session.inputNames[0]]: new ort.Tensor("float32", x, [1, 3, height, width]) });
    const t = out.predicted_depth || Object.values(out)[0], d = t.dims, data = new Float32Array(t.data);
    self.postMessage({ id, data, width: d[d.length - 1], height: d[d.length - 2], ms: Math.round(performance.now() - t0) }, [data.buffer]);
  } catch (err) {
    self.postMessage({ id, error: String((err && err.message) || err) });
  }
};
