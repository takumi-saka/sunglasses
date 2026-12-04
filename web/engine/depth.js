// 距離の地図を読む（2026-12-04）。裏の係（depth-worker.js）を 1 つだけ持ち、はじめて使う時に作る。
// 返す物は { data（近いほど大きい値。1 行目が上）, width, height, ms }
let worker = null, seq = 0;
const waits = new Map();

export function readDepth(input, onProgress) {
  if (!worker) {
    worker = new Worker(new URL("./depth-worker.js", import.meta.url), { type: "module" });
    worker.onmessage = (e) => {
      const w = waits.get(e.data.id);
      if (!w) return;
      if (e.data.progress != null && !e.data.data) return w.onProgress && w.onProgress(e.data.progress);
      waits.delete(e.data.id);
      e.data.error ? w.reject(new Error(e.data.error)) : w.resolve(e.data);
    };
    worker.onerror = (e) => {
      for (const w of waits.values()) w.reject(new Error(e.message || "worker"));
      waits.clear();
      worker = null;
    };
  }
  return new Promise((resolve, reject) => {
    const id = ++seq;
    waits.set(id, { resolve, reject, onProgress });
    worker.postMessage({ id, ...input, model: globalThis.__depthModel }, [input.pixels.buffer]);
  });
}
