# ai/ ── ぼけの機能で使う、距離を読む AI の部品（2026-12-04）

- `ort.wasm.min.mjs`・`ort-wasm-simd-threaded.mjs`・`ort-wasm-simd-threaded.wasm`: onnxruntime-web 1.31.1（MIT License、Microsoft）。npm の配布物の dist からそのまま。
- `depth-anything-v2-small-q.onnx`: Depth Anything V2 Small（Apache-2.0）の ONNX、8 ビットに軽くした版。
  Hugging Face の onnx-community/depth-anything-v2-small の `onnx/model_quantized.onnx` をそのまま。
- どれも自分のページから読む（写真を外へ送らない）。大きいので先読みの一覧には入れず、はじめて「ぼけ」を使った時に端末へ残す（sw.js の sg-ai-1）。
