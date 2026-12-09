/**
 * Model Source Resolution, Cache Inspection, Cache Clearing & Download Progress Utilities
 */

import { ML_MODEL_CATALOG } from '../utils/ml-schema.js';

const TRANSFORMERS_CACHE_NAME = 'transformers-cache';

/**
 * Resolves whether a model should load from local extension assets or Hugging Face Hub.
 */
export async function resolveModelSource(modelCfg, fetchFn, getUrlFn, forceRemote = false) {
  if (!forceRemote && typeof fetchFn === 'function' && typeof getUrlFn === 'function') {
    try {
      const cfgUrl = getUrlFn(`${modelCfg.localDir}/config.json`);
      const res = await fetchFn(cfgUrl);
      if (res && res.ok) {
        return {
          modelId: getUrlFn(modelCfg.localDir),
          localOnly: true,
          sourceLabel: 'local-bundled'
        };
      }
    } catch {}
  }

  return {
    modelId: modelCfg.hfRepoId,
    localOnly: false,
    sourceLabel: 'hf-hub'
  };
}

async function hasLocalModelAssets(modelCfg, fetchFn, getUrlFn) {
  if (typeof fetchFn !== 'function' || typeof getUrlFn !== 'function') return false;
  try {
    const res = await fetchFn(getUrlFn(`${modelCfg.localDir}/config.json`));
    return Boolean(res && res.ok);
  } catch {
    return false;
  }
}

async function readCacheEntryBytes(cache, req) {
  try {
    const resp = await cache.match(req);
    if (!resp) return 0;
    const len = Number(resp.headers?.get?.('content-length') || 0);
    if (len > 0) return len;
    const buf = await resp.arrayBuffer();
    return buf.byteLength;
  } catch {
    return 0;
  }
}

/**
 * Inspects local bundle, Cache API ('transformers-cache'), and runtime loaded state.
 */
export async function inspectModelCacheStatus(
  modelCfg,
  { fetchFn, getUrlFn, cachesApi = globalThis.caches, isLoaded = false } = {}
) {
  const hasLocal = await hasLocalModelAssets(modelCfg, fetchFn, getUrlFn);
  let cachedBytes = 0;
  let hasRequiredRemoteCache = false;

  if (cachesApi && typeof cachesApi.open === 'function') {
    try {
      const cache = await cachesApi.open(TRANSFORMERS_CACHE_NAME);
      const keys = await cache.keys();
      for (const req of keys) {
        const url = typeof req === 'string' ? req : String(req?.url || '');
        if (!url.includes(modelCfg.hfRepoId)) continue;
        cachedBytes += await readCacheEntryBytes(cache, req);
        if (url.includes(modelCfg.requiredFile)) {
          hasRequiredRemoteCache = true;
        }
      }
    } catch {}
  }

  let state = 'not_downloaded';
  if (isLoaded) state = 'loaded';
  else if (hasLocal) state = 'local';
  else if (hasRequiredRemoteCache) state = 'cached';

  return {
    key: modelCfg.key,
    label: modelCfg.label,
    sizeMb: modelCfg.sizeMb,
    hfRepoId: modelCfg.hfRepoId,
    state,
    hasLocal,
    cachedMb: Number((cachedBytes / (1024 * 1024)).toFixed(1)),
    cachedBytes
  };
}

/**
 * Removes cached Hugging Face entries for one model key or all models from Cache API.
 */
export async function clearCachedModelEntries(modelKey = 'all', cachesApi = globalThis.caches) {
  if (!cachesApi || typeof cachesApi.open !== 'function') return 0;

  const targets = modelKey === 'all'
    ? Object.values(ML_MODEL_CATALOG).map((m) => m.hfRepoId)
    : (ML_MODEL_CATALOG[modelKey] ? [ML_MODEL_CATALOG[modelKey].hfRepoId] : []);

  if (targets.length === 0) return 0;

  let deletedCount = 0;
  try {
    const cache = await cachesApi.open(TRANSFORMERS_CACHE_NAME);
    const keys = await cache.keys();
    for (const req of keys) {
      const url = typeof req === 'string' ? req : String(req?.url || '');
      if (targets.some((repoId) => url.includes(repoId))) {
        const removed = await cache.delete(req);
        if (removed) deletedCount++;
      }
    }
  } catch {}

  return deletedCount;
}

/**
 * Creates a throttled callback normalizing transformers.js download progress events.
 */
export function createThrottledProgressReporter(modelKey, emitFn, intervalMs = 120) {
  let lastEmitMs = 0;
  return (info) => {
    if (!info || typeof emitFn !== 'function') return;
    const status = info.status || 'progress';
    const isTerminal = status === 'done' || status === 'ready' || status === 'initiate';
    const now = Date.now();
    if (!isTerminal && now - lastEmitMs < intervalMs) return;
    lastEmitMs = now;

    const loaded = Number(info.loaded || 0);
    const total = Number(info.total || 0);
    const progress = typeof info.progress === 'number'
      ? Math.round(info.progress)
      : (total > 0 ? Math.round((loaded / total) * 100) : 0);

    emitFn({
      modelKey,
      status,
      file: info.file || '',
      progress: Math.max(0, Math.min(100, progress)),
      loadedMb: Number((loaded / (1024 * 1024)).toFixed(1)),
      totalMb: Number((total / (1024 * 1024)).toFixed(1))
    });
  };
}
