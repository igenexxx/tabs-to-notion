/**
 * Offscreen Document ML Runtime (WebGPU FunctionGemma 270M + ONNX int8 Tab Classifier)
 */

import {
  env,
  AutoTokenizer,
  AutoModelForSequenceClassification,
  AutoModelForCausalLM
} from '@huggingface/transformers';
import { ML_MODEL_CATALOG, SMART_CATEGORY_BY_LABEL_ID } from '../utils/ml-schema.js';
import { formatFunctionGemmaPrompt, parseFunctionGemmaOutput } from '../background/functiongemma-parser.js';
import {
  resolveModelSource,
  inspectModelCacheStatus,
  clearCachedModelEntries,
  createThrottledProgressReporter
} from './model-cache-manager.js';

env.backends.onnx.wasm.wasmPaths = chrome.runtime.getURL('vendor/ort/');
env.backends.onnx.wasm.numThreads = 1;
env.allowLocalModels = true;
env.localModelPath = chrome.runtime.getURL('models/');
env.allowRemoteModels = true;

let tabClassifierPromise = null;
let tabClassifierLoaded = false;
let functionGemmaPromise = null;
let functionGemmaLoaded = false;
let cachedHasWebGpu = null;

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

function softmax(arr) {
  let maxVal = -Infinity;
  for (let i = 0; i < arr.length; i++) {
    if (arr[i] > maxVal) maxVal = arr[i];
  }
  const exps = new Array(arr.length);
  let sum = 0;
  for (let i = 0; i < arr.length; i++) {
    const e = Math.exp(arr[i] - maxVal);
    exps[i] = e;
    sum += e;
  }
  for (let i = 0; i < arr.length; i++) {
    exps[i] = sum > 0 ? exps[i] / sum : 0;
  }
  return exps;
}

function cosineSimilarity(vecA, vecB) {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    dot += vecA[i] * vecB[i];
    normA += vecA[i] * vecA[i];
    normB += vecB[i] * vecB[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

function broadcastDownloadProgress(payload) {
  try {
    chrome.runtime.sendMessage({
      target: 'popup-ml-progress',
      type: 'ML_DOWNLOAD_PROGRESS',
      ...payload
    }).catch(() => {});
  } catch {}
}

async function getTabClassifier({ forceRemote = false, progressCallback = null } = {}) {
  if (forceRemote) {
    tabClassifierPromise = null;
    tabClassifierLoaded = false;
  }
  if (!tabClassifierPromise) {
    tabClassifierPromise = (async () => {
      const cfg = ML_MODEL_CATALOG.tab_classifier;
      const src = await resolveModelSource(
        cfg,
        globalThis.fetch,
        (rel) => chrome.runtime.getURL(rel),
        forceRemote
      );
      const opts = { local_files_only: src.localOnly, ...(progressCallback ? { progress_callback: progressCallback } : {}) };
      const tokenizer = await AutoTokenizer.from_pretrained(src.modelId, opts);
      const model = await AutoModelForSequenceClassification.from_pretrained(src.modelId, {
        dtype: cfg.dtype,
        device: 'wasm',
        ...opts
      });
      tabClassifierLoaded = true;
      return { tokenizer, model, device: 'wasm', sourceLabel: src.sourceLabel };
    })().catch((err) => {
      tabClassifierPromise = null;
      tabClassifierLoaded = false;
      throw err;
    });
  }
  return tabClassifierPromise;
}

async function getFunctionGemma({ forceRemote = false, progressCallback = null } = {}) {
  if (forceRemote) {
    functionGemmaPromise = null;
    functionGemmaLoaded = false;
  }
  if (!functionGemmaPromise) {
    functionGemmaPromise = (async () => {
      const cfg = ML_MODEL_CATALOG.functiongemma;
      const hasWebGpu = await probeWebGpu();
      const device = hasWebGpu ? 'webgpu' : 'wasm';
      const src = await resolveModelSource(
        cfg,
        globalThis.fetch,
        (rel) => chrome.runtime.getURL(rel),
        forceRemote
      );
      const opts = { local_files_only: src.localOnly, ...(progressCallback ? { progress_callback: progressCallback } : {}) };
      const tokenizer = await AutoTokenizer.from_pretrained(src.modelId, opts);
      const model = await AutoModelForCausalLM.from_pretrained(src.modelId, {
        dtype: cfg.dtype,
        device,
        ...opts
      });
      functionGemmaLoaded = true;
      return { tokenizer, model, device, sourceLabel: src.sourceLabel };
    })().catch((err) => {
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
  return { hasWebGpu, device: hasWebGpu ? 'webgpu' : 'wasm', models: [tabStatus, fgStatus] };
}

async function downloadRequestedModels(modelKey = 'all', forceRemote = false) {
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
}

async function runTabClassification(items = []) {
  if (!Array.isArray(items) || items.length === 0) return { results: [], device: 'wasm' };
  const { tokenizer, model, device } = await getTabClassifier();
  const texts = items.map((item) => String(item.text || 'unknown |  | Untitled'));
  const inputs = tokenizer(texts, { padding: true, truncation: true, max_length: 64 });
  const outputs = await model(inputs);

  const logitsData = outputs.logits.data;
  const numClasses = outputs.logits.dims[1] || 8;
  const results = [];

  for (let row = 0; row < items.length; row++) {
    const start = row * numClasses;
    const rowLogits = Array.from(logitsData.slice(start, start + numClasses));
    const probs = softmax(rowLogits);
    let bestIdx = 0;
    for (let c = 1; c < probs.length; c++) {
      if (probs[c] > probs[bestIdx]) bestIdx = c;
    }
    const cat = SMART_CATEGORY_BY_LABEL_ID[bestIdx] || SMART_CATEGORY_BY_LABEL_ID[7];
    results.push({
      id: items[row].id,
      categoryId: cat.id,
      confidence: Number(probs[bestIdx].toFixed(4)),
      scores: probs.map((p) => Number(p.toFixed(4)))
    });
  }
  return { results, device };
}

async function runVaultSimilarity(query, items = []) {
  if (!query || !Array.isArray(items) || items.length === 0) {
    return { rankings: [], device: 'wasm' };
  }
  const { tokenizer, model, device } = await getTabClassifier();
  const texts = [String(query), ...items.map((item) => String(item.text || ''))];
  const inputs = tokenizer(texts, { padding: true, truncation: true, max_length: 64 });
  const outputs = await model(inputs);

  const embTensor = outputs.sentence_embedding || outputs.attentions?.[0] || outputs.logits;
  const dim = embTensor.dims[1];
  const data = embTensor.data;
  const queryVec = data.slice(0, dim);

  const rankings = [];
  for (let i = 0; i < items.length; i++) {
    const itemVec = data.slice((i + 1) * dim, (i + 2) * dim);
    rankings.push({ itemId: items[i].itemId, score: Number(cosineSimilarity(queryVec, itemVec).toFixed(4)) });
  }
  rankings.sort((a, b) => b.score - a.score);
  return { rankings, device };
}

async function runFunctionGemmaCommand(prompt) {
  const { tokenizer, model, device, sourceLabel } = await getFunctionGemma();
  const formattedPrompt = formatFunctionGemmaPrompt(prompt);
  const inputs = tokenizer(formattedPrompt, { add_special_tokens: false });
  const inputLen = inputs.input_ids.dims[1];

  const outputIds = await model.generate({
    ...inputs,
    max_new_tokens: 96,
    do_sample: false
  });
  const generatedIds = Array.from(outputIds.data).slice(inputLen);
  const rawText = tokenizer.decode(generatedIds, { skip_special_tokens: false });
  const parsed = parseFunctionGemmaOutput(rawText);

  if (!parsed.ok) {
    return { ok: false, error: parsed.error, rawText, device, modelSource: sourceLabel };
  }
  return {
    ok: true,
    toolCall: { toolName: parsed.toolName, args: parsed.args },
    rawText,
    device,
    modelSource: sourceLabel
  };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.target !== 'offscreen-ml') return false;

  (async () => {
    try {
      switch (message.type) {
        case 'ML_PING': {
          const hasWebGpu = await probeWebGpu();
          sendResponse({ ok: true, hasWebGpu, ready: true });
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
          sendResponse({ ok: true, ...(await runTabClassification(message.items || [])) });
          break;
        }
        case 'ML_VAULT_SIMILARITY': {
          sendResponse({ ok: true, ...(await runVaultSimilarity(message.query, message.items || [])) });
          break;
        }
        case 'ML_ROUTE_COMMAND': {
          sendResponse(await runFunctionGemmaCommand(message.prompt));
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
