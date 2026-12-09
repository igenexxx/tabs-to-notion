# Domain Model — Tabs & Vault Manager

## Bounded Contexts

### 1. Tab Telemetry & Diagnostics Context
- **Responsibility**: Tracks open tab creation/update/last-active timestamps, detects duplicate URLs, probes tab resource consumption (JS heap / DOM weight), and enforces Duplicate Navigation Guard.
- **Ubiquitous Language**: `TabMetadata`, `ResourceProfile`, `StaleStatus`, `DuplicateGroup`, `NormalizedUrl`.
- **Invariants**:
  - Pinned, active, and grouped tabs always outrank ungrouped duplicates when deciding which tab to preserve.
  - System (`chrome://`, `chrome-extension://`) and file URLs are excluded from telemetry injection and automatic grouping.

### 2. Smart Semantic Grouping & Vault Vector Search Context
- **Responsibility**: Classifies browser tabs by semantic topic (`dev_code`, `ai_research`, `work_comms`, `shopping`, `media_social`, `finance`, `hardware_3d`, `news_reading`) using an on-device quantized ONNX transformer (`cointegrated/rubert-tiny2` fine-tuned) and produces semantic embeddings for Chrome Storage Vault search.
- **Ubiquitous Language**: `SmartTabCategory`, `SmartGroupProposal`, `ClassifierInput`, `VaultItem`, `SemanticRank`.
- **Invariants**:
  - **Cross-Window Tab Group Isolation**: Chrome's `chrome.tabs.group()` requires all `tabIds` in a single group call to belong to the exact same `windowId`. Tab grouping MUST always partition candidate tab IDs by `windowId`.
  - **Pinned & System Tab Immutability**: Pinned tabs and `chrome://` / `chrome-extension://` tabs are never auto-grouped into semantic groups.
  - **User Preview Before Mutation**: Smart Tab Groups always render an inline preview card with per-group toggles before modifying browser tab groups.

### 3. FunctionGemma Command Routing Context
- **Responsibility**: Translates natural-language commands (Russian and English) into typed, deterministic tool calls (`group_tabs`, `close_tabs`, `filter_tabs`, `discard_tabs`, `analyze_tabs`, `search_vault`) using fine-tuned `FunctionGemma 270M`, then resolves arguments deterministically against live browser state.
- **Ubiquitous Language**: `ToolDeclaration`, `FunctionCall`, `EscapedArg`, `DomainQueryAlias`, `AiActionResult`.
- **Invariants**:
  - **Deterministic Tab Resolution**: The LLM never fabricates or filters raw `tabIds`; all tab IDs, counts, and domain alias expansions (`gmail` -> `mail.google.com`) are computed deterministically by `tool-action-resolver.js`.
  - **Destructive Action Confirmation**: Any action resolving to `close_tabs` or `close_duplicates` requires explicit inline confirmation in the popup UI.

### 4. Offscreen WebGPU/WASM ML Runtime Context
- **Responsibility**: Hosts ONNX Runtime Web and `@huggingface/transformers` inside a persistent MV3 `chrome.offscreen` document where WebGPU and WASM execution are available (unlike ephemeral Service Workers).
- **Ubiquitous Language**: `OffscreenBridge`, `ExecutionDevice` (`webgpu` | `wasm`), `QuantizedModelArtifact`, `FallbackChain`.
- **Invariants**:
  - **Resilient Fallback Chain**: Chat routing attempts `Offscreen FunctionGemma 270M (WebGPU -> WASM)` -> `Chrome Built-In Gemini Nano` -> `Deterministic Bilingual Fallback Parser`.
  - **Single Offscreen Document**: `ensureOffscreenDocument()` serializes concurrent creation checks via an in-flight lock.
