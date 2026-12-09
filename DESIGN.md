# Architecture & Design Specification

## Runtime Topology (Manifest V3)

1. **Service Worker (`background.js` + `src/background/*.js`)**:
   - Coordinates Chrome extension APIs (`tabs`, `tabGroups`, `storage`, `omnibox`, `offscreen`), builds compact tab telemetry, and manages streaming `ai_stream` Ports.
   - Delegates heavy ML inference to the Offscreen document via `src/background/offscreen-ml-client.js`.
2. **Offscreen ML Document (`offscreen/offscreen.html` + `offscreen/offscreen.bundle.js`)**:
   - Bundled from `src/offscreen/offscreen-entry.js` with `esbuild`.
   - Loads ONNX Runtime Web WASM/JSEP binaries exclusively from local extension assets (`vendor/ort/`) via `env.backends.onnx.wasm.wasmPaths = chrome.runtime.getURL('vendor/ort/')`.
   - CSP in `manifest.json`: `"script-src 'self' 'wasm-unsafe-eval'; object-src 'self';"`.
   - Lazy-loads and caches:
     - `models/tab-topic-tiny-onnx` (quantized `rubert-tiny2` ONNX int8/uint8, ~28 MB, tracked in repo).
     - `models/functiongemma-270m-tabs` (fine-tuned `FunctionGemma 270M` ONNX `q4f16`, gitignored local weights with fallback to Hugging Face `onnx-community/functiongemma-270m-it-ONNX`).
3. **Popup UI (`popup/popup.html`, `popup/popup.css`, `popup/popup.js`, `src/popup/*.js`)**:
   - **100% English UI Invariant**: All visible HTML labels, buttons, chips, placeholders, tooltips, and status/toast strings are strictly in English, while command inputs and semantic search understand both Russian and English.
   - Inline confirmation UX for both destructive closures (`confirm-card.js`) and Smart Tab Groups previews (`smart-group-card.js`).

## Offscreen RPC Protocol (`target: 'offscreen-ml'`)
- `ML_PING`: Returns runtime readiness, WebGPU availability, and loaded model states.
- `ML_ROUTE_COMMAND`: `{ prompt }` -> `{ ok, toolCall: { toolName, args }, device, modelSource, rawText }`.
- `ML_CLASSIFY_TABS`: `{ items: [{ id, text }] }` -> `{ ok, results: [{ id, categoryId, confidence, scores }], device }`.
- `ML_VAULT_SIMILARITY`: `{ query, items: [{ itemId, text }] }` -> `{ ok, rankings: [{ itemId, score }], device }`.

## Module Size & Clean Code Rules
- Source files target `<= 350` lines with single cohesive responsibilities.
- Functions target `<= 40–45` lines.
- `src/utils/ml-schema.js` is the Single Source of Truth (SSOT) for semantic categories, input formatting, bilingual domain aliases, and FunctionGemma tool schemas.
