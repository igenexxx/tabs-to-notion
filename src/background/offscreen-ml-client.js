/**
 * Service Worker Client Bridge for the Offscreen WebGPU/WASM ML Document
 */

import { formatTabClassifierInput } from '../utils/ml-schema.js';

const OFFSCREEN_URL = 'offscreen/offscreen.html';
let creatingOffscreenPromise = null;
let offscreenReady = false;

export function resetOffscreenReadyState() {
  offscreenReady = false;
}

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

  offscreenReady = false;
  if (creatingOffscreenPromise) {
    await creatingOffscreenPromise;
    return;
  }

  creatingOffscreenPromise = chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ['WORKERS'],
    justification: 'Run local WebGPU FunctionGemma and ONNX tab topic classification'
  }).catch((err) => {
    if (!String(err?.message || '').includes('Only a single offscreen')) {
      throw err;
    }
  }).finally(() => {
    creatingOffscreenPromise = null;
  });

  await creatingOffscreenPromise;
}

/**
 * Polls ML_PING until the offscreen module script finishes booting and registers listeners.
 */
export async function waitForOffscreenReady({
  sendMessageFn = (msg) => chrome.runtime.sendMessage(msg),
  maxWaitMs = 6000,
  intervalMs = 80
} = {}) {
  const deadline = Date.now() + maxWaitMs;
  let lastErr = null;

  while (Date.now() < deadline) {
    try {
      const res = await sendMessageFn({ target: 'offscreen-ml', type: 'ML_PING' });
      if (res && res.ok && res.ready) {
        offscreenReady = true;
        return res;
      }
      lastErr = res?.error || 'Offscreen ML listener returned empty response';
    } catch (err) {
      lastErr = err?.message || String(err);
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }

  offscreenReady = false;
  throw new Error(
    `Offscreen ML runtime failed to initialize (${lastErr || 'timeout'}). Reload extension in chrome://extensions.`
  );
}

/**
 * Keeps the MV3 Service Worker awake during long model downloads or WebGPU compilation.
 */
export async function withSwKeepAlive(taskFn, intervalMs = 20000) {
  const timer = setInterval(() => {
    try {
      chrome.runtime?.getPlatformInfo?.(() => {});
    } catch {}
  }, intervalMs);

  try {
    return await taskFn();
  } finally {
    clearInterval(timer);
  }
}

async function sendOffscreenMlMessage(payload, timeoutMs = 45000) {
  await ensureOffscreenDocument();
  if (!offscreenReady && payload.type !== 'ML_PING') {
    await waitForOffscreenReady();
  }

  const sendOnce = () =>
    Promise.race([
      chrome.runtime.sendMessage({ target: 'offscreen-ml', ...payload }),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`Offscreen ML timeout after ${timeoutMs}ms`)), timeoutMs)
      )
    ]);

  let res = await sendOnce();
  if (res === undefined && payload.type !== 'ML_PING') {
    offscreenReady = false;
    await waitForOffscreenReady();
    res = await sendOnce();
  }
  if (res === undefined) {
    offscreenReady = false;
    throw new Error('Offscreen ML runtime returned no response.');
  }
  return res;
}

export async function pingOffscreenMl() {
  try {
    const res = await sendOffscreenMlMessage({ type: 'ML_PING' }, 5000);
    if (res?.ok && res?.ready) offscreenReady = true;
    return res;
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

export async function routeCommandWithFunctionGemma(prompt) {
  return withSwKeepAlive(() =>
    sendOffscreenMlMessage({ type: 'ML_ROUTE_COMMAND', prompt }, 45000)
  );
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
  return withSwKeepAlive(() =>
    sendOffscreenMlMessage({ type: 'ML_DOWNLOAD_MODEL', modelKey, forceRemote }, 600000)
  );
}

export async function clearMlModelCache(modelKey = 'all') {
  return sendOffscreenMlMessage({ type: 'ML_CLEAR_MODEL_CACHE', modelKey }, 15000);
}
