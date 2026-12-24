// 距離の地図を読む（2026-12-04）。裏の係（depth-worker.js）を 1 つだけ持ち、はじめて使う時に作る。
// 返す物は { data（近いほど大きい値。1 行目が上）, width, height, ms }
let worker = null, seq = 0, quiet = 0;
const waits = new Map();

// 係が止まった時: 待っている分を全部「読めませんでした」で返し、次に使う時に作り直す
function giveUp(message) {
  clearTimeout(quiet);
  const all = [...waits.values()];
  waits.clear();
  if (worker) worker.terminate();
  worker = null;
  for (const w of all) w.reject(new Error(message));
}
// 何か返ってくるたびに数え直し、60 秒何も来なければ止まったとみなす（部品の読み込みが途中で固まると、待ちが終わらないため。2026-12-23）
function watch() {
  clearTimeout(quiet);
  quiet = waits.size ? setTimeout(() => giveUp("60 秒たっても返ってきませんでした"), globalThis.__depthQuiet || 60000) : 0;
}

export function readDepth(input, onProgress) {
  if (!worker) {
    worker = new Worker(new URL("./depth-worker.js", import.meta.url), { type: "module" });
    worker.onmessage = (e) => {
      const w = waits.get(e.data.id);
      if (!w) return;
      if (e.data.progress != null && !e.data.data) return watch(), w.onProgress && w.onProgress(e.data.progress);
      waits.delete(e.data.id);
      watch();
      e.data.error ? w.reject(new Error(e.data.error)) : w.resolve(e.data);
    };
    worker.onerror = (e) => giveUp(e.message || "worker");
  }
  return new Promise((resolve, reject) => {
    const id = ++seq;
    waits.set(id, { resolve, reject, onProgress });
    worker.postMessage({ id, ...input, model: globalThis.__depthModel }, [input.pixels.buffer]);
    watch();
  });
}
