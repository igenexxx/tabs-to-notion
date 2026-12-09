/**
 * Service Worker Client Bridge for the Offscreen WebGPU/WASM ML Document
 */

import { formatTabClassifierInput } from '../utils/ml-schema.js';

const OFFSCREEN_URL = 'offscreen/offscreen.html';
let creatingOffscreenPromise = null;

export async function ensureOffscreenDocument() {
  if (typeof chrome === 'undefined' || !chrome.offscreen) {
    throw new Error('chrome.offscreen API unavailable');
  }

  if (typeof chrome.runtime?.getContexts === 'function') {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)]
    });
    if (contexts.length > 0) return;
  }

  if (creatingOffscreenPromise) {
    await creatingOffscreenPromise;
    return;
  }

  creatingOffscreenPromise = chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ['WORKERS'],
    justification: 'Run local WebGPU FunctionGemma and ONNX tab topic classification'
  }).catch((err) => {
    // Ignore duplicate offscreen error if another caller created it concurrently
    if (!String(err?.message || '').includes('Only a single offscreen')) {
      throw err;
    }
  }).finally(() => {
    creatingOffscreenPromise = null;
  });

  await creatingOffscreenPromise;
}

async function sendOffscreenMlMessage(payload, timeoutMs = 45000) {
  await ensureOffscreenDocument();
  return Promise.race([
    chrome.runtime.sendMessage({ target: 'offscreen-ml', ...payload }),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`Offscreen ML timeout after ${timeoutMs}ms`)), timeoutMs)
    )
  ]);
}

export async function pingOffscreenMl() {
  try {
    return await sendOffscreenMlMessage({ type: 'ML_PING' }, 5000);
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

export async function routeCommandWithFunctionGemma(prompt) {
  return sendOffscreenMlMessage({ type: 'ML_ROUTE_COMMAND', prompt }, 45000);
}

export async function classifyTabsWithOnnx(tabs = []) {
  const items = tabs.map((t) => ({
    id: t.id,
    text: formatTabClassifierInput(t)
  }));
  return sendOffscreenMlMessage({ type: 'ML_CLASSIFY_TABS', items }, 25000);
}

export async function rankVaultItemsWithOnnx(query, items = []) {
  const compact = items.map((item) => ({
    itemId: item.itemId,
    text: formatTabClassifierInput(item)
  }));
  return sendOffscreenMlMessage({ type: 'ML_VAULT_SIMILARITY', query, items: compact }, 25000);
}

export async function getModelsStatus() {
  return sendOffscreenMlMessage({ type: 'ML_GET_MODELS_STATUS' }, 10000);
}

export async function downloadMlModels(modelKey = 'all', forceRemote = false) {
  return sendOffscreenMlMessage(
    { type: 'ML_DOWNLOAD_MODEL', modelKey, forceRemote },
    600000
  );
}

export async function clearMlModelCache(modelKey = 'all') {
  return sendOffscreenMlMessage({ type: 'ML_CLEAR_MODEL_CACHE', modelKey }, 15000);
}
