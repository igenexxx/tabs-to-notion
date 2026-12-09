/**
 * Offscreen Document ML Runtime (WebGPU FunctionGemma 270M + ONNX int8 Tab Classifier)
 */

import {
  env,
  AutoTokenizer,
  AutoModelForSequenceClassification,
  AutoModelForCausalLM
} from '@huggingface/transformers';
import { ML_MODEL_CATALOG } from '../utils/ml-schema.js';
import {
  resolveModelSource,
  inspectModelCacheStatus,
  clearCachedModelEntries,
  createThrottledProgressReporter
} from './model-cache-manager.js';
import { configureOrtEnv, createOrtWasmInitializer } from './ort-wasm-loader.js';
import {
  classifyTabBatch,
  rankVaultSimilarityBatch,
  routePromptWithFunctionGemma
} from './onnx-inference.js';

let envInitError = null;
try {
  configureOrtEnv(env, (rel) => chrome.runtime.getURL(rel));
} catch (err) {
  envInitError = err;
}

const ensureOrtWasmReady = createOrtWasmInitializer(env, {
  getUrlFn: (rel) => chrome.runtime.getURL(rel)
});

let tabClassifierPromise = null;
let tabClassifierLoaded = false;
let functionGemmaPromise = null;
let functionGemmaLoaded = false;
let cachedHasWebGpu = null;
let modelLoadChain = Promise.resolve();
let inFlightDownloadPromise = null;

const activeDownload = {
  inProgress: false,
  modelKey: null,
  file: '',
  progress: 0,
  loadedMb: 0,
  totalMb: 0
};

function runSerializedLoad(fn) {
  const next = modelLoadChain.then(fn, fn);
  modelLoadChain = next.catch(() => {});
  return next;
}

async function probeWebGpu() {
  if (cachedHasWebGpu !== null) return cachedHasWebGpu;
  try {
    if (typeof navigator !== 'undefined' && navigator.gpu) {
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      cachedHasWebGpu = Boolean(adapter);
      return cachedHasWebGpu;
    }
  } catch {}
  cachedHasWebGpu = false;
  return false;
}

function broadcastDownloadProgress(payload) {
  if (payload) {
    activeDownload.modelKey = payload.modelKey ?? activeDownload.modelKey;
    activeDownload.file = payload.file ?? activeDownload.file;
    activeDownload.progress = Number(payload.progress ?? activeDownload.progress);
    activeDownload.loadedMb = Number(payload.loadedMb ?? activeDownload.loadedMb);
    activeDownload.totalMb = Number(payload.totalMb ?? activeDownload.totalMb);
  }
  try {
    chrome.runtime.sendMessage({
      target: 'popup-ml-progress',
      type: 'ML_DOWNLOAD_PROGRESS',
      ...payload
    }).catch(() => {});
  } catch {}
}

async function getTabClassifier({ forceRemote = false, progressCallback = null } = {}) {
  if (envInitError) throw envInitError;
  if (forceRemote) {
    tabClassifierPromise = null;
    tabClassifierLoaded = false;
  }
  if (!tabClassifierPromise) {
    tabClassifierPromise = runSerializedLoad(async () => {
      await ensureOrtWasmReady(progressCallback ? (evt) => broadcastDownloadProgress(evt) : null);
      const cfg = ML_MODEL_CATALOG.tab_classifier;
      const src = await resolveModelSource(
        cfg,
        globalThis.fetch,
        (rel) => chrome.runtime.getURL(rel),
        forceRemote
      );
      env.allowLocalModels = Boolean(src.localOnly);
      const opts = {
        local_files_only: src.localOnly,
        ...(progressCallback ? { progress_callback: progressCallback } : {})
      };
      const tokenizer = await AutoTokenizer.from_pretrained(src.modelId, opts);
      const model = await AutoModelForSequenceClassification.from_pretrained(src.modelId, {
        dtype: cfg.dtype,
        device: 'wasm',
        ...opts
      });
      tabClassifierLoaded = true;
      return { tokenizer, model, device: 'wasm', sourceLabel: src.sourceLabel };
    }).catch((err) => {
      tabClassifierPromise = null;
      tabClassifierLoaded = false;
      throw err;
    });
  }
  return tabClassifierPromise;
}

async function getFunctionGemma({ forceRemote = false, progressCallback = null } = {}) {
  if (envInitError) throw envInitError;
  if (forceRemote) {
    functionGemmaPromise = null;
    functionGemmaLoaded = false;
  }
  if (!functionGemmaPromise) {
    functionGemmaPromise = runSerializedLoad(async () => {
      await ensureOrtWasmReady(progressCallback ? (evt) => broadcastDownloadProgress(evt) : null);
      const cfg = ML_MODEL_CATALOG.functiongemma;
      const hasWebGpu = await probeWebGpu();
      let device = hasWebGpu ? 'webgpu' : 'wasm';
      const src = await resolveModelSource(
        cfg,
        globalThis.fetch,
        (rel) => chrome.runtime.getURL(rel),
        forceRemote
      );
      env.allowLocalModels = Boolean(src.localOnly);
      const opts = {
        local_files_only: src.localOnly,
        ...(progressCallback ? { progress_callback: progressCallback } : {})
      };
      const tokenizer = await AutoTokenizer.from_pretrained(src.modelId, opts);
      let model;
      try {
        model = await AutoModelForCausalLM.from_pretrained(src.modelId, {
          dtype: cfg.dtype,
          device,
          ...opts
        });
      } catch (gpuErr) {
        if (device !== 'webgpu') throw gpuErr;
        cachedHasWebGpu = false;
        device = 'wasm';
        model = await AutoModelForCausalLM.from_pretrained(src.modelId, {
          dtype: cfg.dtype,
          device: 'wasm',
          ...opts
        });
      }
      functionGemmaLoaded = true;
      return { tokenizer, model, device, sourceLabel: src.sourceLabel };
    }).catch((err) => {
      functionGemmaPromise = null;
      functionGemmaLoaded = false;
      throw err;
    });
  }
  return functionGemmaPromise;
}

async function collectAllModelsStatus() {
  const hasWebGpu = await probeWebGpu();
  const fetchFn = globalThis.fetch;
  const getUrlFn = (rel) => chrome.runtime.getURL(rel);
  const [tabStatus, fgStatus] = await Promise.all([
    inspectModelCacheStatus(ML_MODEL_CATALOG.tab_classifier, {
      fetchFn, getUrlFn, isLoaded: tabClassifierLoaded
    }),
    inspectModelCacheStatus(ML_MODEL_CATALOG.functiongemma, {
      fetchFn, getUrlFn, isLoaded: functionGemmaLoaded
    })
  ]);
  return {
    hasWebGpu,
    device: hasWebGpu ? 'webgpu' : 'wasm',
    models: [tabStatus, fgStatus],
    activeDownload: { ...activeDownload }
  };
}

async function downloadRequestedModels(modelKey = 'all', forceRemote = false) {
  if (inFlightDownloadPromise) {
    return inFlightDownloadPromise;
  }
  activeDownload.inProgress = true;
  activeDownload.modelKey = modelKey;
  activeDownload.progress = 2;

  inFlightDownloadPromise = (async () => {
    try {
      const keys = modelKey === 'all' ? ['tab_classifier', 'functiongemma'] : [modelKey];
      for (const key of keys) {
        const reporter = createThrottledProgressReporter(key, broadcastDownloadProgress, 120);
        if (key === 'tab_classifier') {
          await getTabClassifier({ forceRemote, progressCallback: reporter });
          reporter({ status: 'ready', progress: 100, file: ML_MODEL_CATALOG.tab_classifier.requiredFile });
        } else if (key === 'functiongemma') {
          await getFunctionGemma({ forceRemote, progressCallback: reporter });
          reporter({ status: 'ready', progress: 100, file: ML_MODEL_CATALOG.functiongemma.requiredFile });
        }
      }
      return collectAllModelsStatus();
    } finally {
      activeDownload.inProgress = false;
      activeDownload.modelKey = null;
      activeDownload.file = '';
      activeDownload.progress = 0;
      activeDownload.loadedMb = 0;
      activeDownload.totalMb = 0;
      inFlightDownloadPromise = null;
    }
  })();

  return inFlightDownloadPromise;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.target !== 'offscreen-ml') return false;

  (async () => {
    try {
      switch (message.type) {
        case 'ML_PING': {
          const hasWebGpu = await probeWebGpu();
          sendResponse({ ok: true, hasWebGpu, ready: true, initError: envInitError?.message || null });
          break;
        }
        case 'ML_GET_MODELS_STATUS': {
          sendResponse({ ok: true, ...(await collectAllModelsStatus()) });
          break;
        }
        case 'ML_DOWNLOAD_MODEL': {
          const res = await downloadRequestedModels(message.modelKey || 'all', Boolean(message.forceRemote));
          sendResponse({ ok: true, ...res });
          break;
        }
        case 'ML_CLEAR_MODEL_CACHE': {
          const key = message.modelKey || 'all';
          if (key === 'all' || key === 'tab_classifier') {
            tabClassifierPromise = null;
            tabClassifierLoaded = false;
          }
          if (key === 'all' || key === 'functiongemma') {
            functionGemmaPromise = null;
            functionGemmaLoaded = false;
          }
          const deletedEntries = await clearCachedModelEntries(key);
          const status = await collectAllModelsStatus();
          sendResponse({ ok: true, deletedEntries, ...status });
          break;
        }
        case 'ML_CLASSIFY_TABS': {
          const rt = await getTabClassifier();
          sendResponse({ ok: true, ...(await classifyTabBatch(rt, message.items || [])) });
          break;
        }
        case 'ML_VAULT_SIMILARITY': {
          const rt = await getTabClassifier();
          sendResponse({ ok: true, ...(await rankVaultSimilarityBatch(rt, message.query, message.items || [])) });
          break;
        }
        case 'ML_ROUTE_COMMAND': {
          const rt = await getFunctionGemma();
          sendResponse(await routePromptWithFunctionGemma(rt, message.prompt));
          break;
        }
        default:
          sendResponse({ ok: false, error: `Unknown offscreen ML message: ${message.type}` });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
  })();

  return true;
});
