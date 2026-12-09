# Architecture & Design Specification

## Runtime Topology (Manifest V3)

1. **Service Worker (`background.js` + `src/background/*.js`)**:
   - Coordinates Chrome extension APIs (`tabs`, `tabGroups`, `storage`, `omnibox`, `offscreen`), builds compact tab telemetry, and manages streaming `ai_stream` Ports.
   - Delegates heavy ML inference to the Offscreen document via `src/background/offscreen-ml-client.js`.
   - `ensureOffscreenDocument()` + `waitForOffscreenReady()` guarantee an active `ML_PING` handshake before RPC calls, eliminating cold-boot race conditions (`undefined` responses), while `withSwKeepAlive()` prevents MV3 30s SW termination during 400+ MB model downloads.

2. **Offscreen ML Document (`offscreen/offscreen.html` + `offscreen/offscreen.bundle.js`)**:
   - Zero-build portable: both `offscreen/offscreen.bundle.js` and `vendor/ort/*.mjs` are tracked in Git so loading the unpacked repo works immediately on any machine without running `npm` first.
   - `src/offscreen/ort-wasm-loader.js` keeps `env.useWasmCache = false` (compliance with MV3 CSP `script-src 'self' 'wasm-unsafe-eval'`, avoiding blocked `blob:` module imports) and resolves `ort-wasm-simd-threaded.asyncify.wasm` in priority order: local `vendor/ort/*.wasm` -> Browser `Cache API` (`transformers-cache`) -> jsDelivr CDN (`1.31.0-dev.20260914-8d85527a0`).
   - Serializes model initialization via `runSerializedLoad()`, automatically falls back from `webgpu` to `wasm` if GPU inference session creation fails, and tracks `activeDownload` progress across popup closes.
   - Lazy-loads and caches from Hugging Face Hub:
     - `igenexxx/tabs-topic-tiny-onnx` (quantized `rubert-tiny2` ONNX int8/uint8, ~28 MB).
     - `igenexxx/tabs-functiongemma-270m-onnx` (fine-tuned `FunctionGemma 270M` ONNX `q4f16`, ~406 MB).

3. **Popup UI (`popup/popup.html`, `popup/popup.css`, `popup/styles/*.css`, `popup/popup.js`, `src/popup/*.js`)**:
   - **Material Design 3 (M3) Dark Design System**: Tonal surface hierarchy (`#141218` to `#36343B`), M3 primary `#D0BCFF`, rounded-pill action buttons, M3 segmented switcher, assist chips, and responsive pop-out window expansion (`@media (min-width: 520px)`).
   - **Zero-Emoji & 100% English UI Invariants**: All icons are rendered as clean 24x24 inline vector SVGs via `src/popup/icons.js`, with zero pictographic emojis and strictly English visible UI strings (while AI command inputs & search support both Russian and English).
   - Inline confirmation UX for destructive closures (`confirm-card.js`) and Smart Tab Groups previews (`smart-group-card.js`).

## Offscreen RPC Protocol (`target: 'offscreen-ml'`)
- `ML_PING`: Returns runtime readiness, WebGPU availability, and startup error state.
- `ML_GET_MODELS_STATUS`: Returns WebGPU availability, per-model status (`loaded`/`local`/`cached`/`not_downloaded`), and live `activeDownload` progress.
- `ML_DOWNLOAD_MODEL`: Downloads & caches local models (and ONNX WASM binary if needed) with `popup-ml-progress` broadcasts.
- `ML_CLEAR_MODEL_CACHE`: Purges cached model entries in `transformers-cache`.
- `ML_ROUTE_COMMAND`: `{ prompt }` -> `{ ok, toolCall: { toolName, args }, device, modelSource, rawText }`.
- `ML_CLASSIFY_TABS`: `{ items: [{ id, text }] }` -> `{ ok, results: [{ id, categoryId, confidence, scores }], device }`.
- `ML_VAULT_SIMILARITY`: `{ query, items: [{ itemId, text }] }` -> `{ ok, rankings: [{ itemId, score }], device }`.

## Module Size & Clean Code Rules
- Source and CSS modules target `<= 350` lines with single cohesive responsibilities.
- Functions target `<= 40–45` lines.
- `src/utils/ml-schema.js` is the Single Source of Truth (SSOT) for semantic categories, input formatting, bilingual domain aliases, and FunctionGemma tool schemas.
