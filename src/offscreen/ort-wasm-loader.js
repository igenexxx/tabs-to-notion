/**
 * ONNX Runtime Web WASM Environment & Zero-Build Binary Loader
 * Ensures Chrome MV3 CSP compliance (self-hosted .mjs + Cache API/CDN .wasm fallback).
 */

export const ORT_EXACT_VERSION = '1.31.0-dev.20260914-8d85527a0';
export const ORT_ASYNCIFY_MJS_REL = 'vendor/ort/ort-wasm-simd-threaded.asyncify.mjs';
export const ORT_ASYNCIFY_WASM_REL = 'vendor/ort/ort-wasm-simd-threaded.asyncify.wasm';
export const ORT_CDN_WASM_URL =
  `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_EXACT_VERSION}/dist/ort-wasm-simd-threaded.asyncify.wasm`;

const TRANSFORMERS_CACHE_NAME = 'transformers-cache';

/**
 * Configures transformers.js env for Chrome Extension MV3 CSP safety.
 * Disables blob:-rewriting of the ORT .mjs factory while keeping single-threaded WASM.
 */
export function configureOrtEnv(envObj, getUrlFn) {
  if (!envObj || typeof getUrlFn !== 'function') {
    throw new Error('configureOrtEnv requires envObj and getUrlFn');
  }
  envObj.useWasmCache = false;
  envObj.allowLocalModels = true;
  envObj.localModelPath = getUrlFn('models/');
  envObj.allowRemoteModels = true;

  if (envObj.backends?.onnx?.wasm) {
    envObj.backends.onnx.wasm.numThreads = 1;
    envObj.backends.onnx.wasm.proxy = false;
    envObj.backends.onnx.wasm.wasmPaths = {
      mjs: getUrlFn(ORT_ASYNCIFY_MJS_REL)
    };
  }
}

async function tryLoadLocalWasm(fetchFn, getUrlFn) {
  if (typeof fetchFn !== 'function' || typeof getUrlFn !== 'function') return null;
  try {
    const res = await fetchFn(getUrlFn(ORT_ASYNCIFY_WASM_REL));
    if (!res?.ok) return null;
    const buf = await res.arrayBuffer();
    if (!buf || buf.byteLength === 0) return null;
    return { bytes: new Uint8Array(buf), source: 'local-bundled' };
  } catch {
    return null;
  }
}

async function tryLoadCachedWasm(cachesApi) {
  if (!cachesApi || typeof cachesApi.open !== 'function') return null;
  try {
    const cache = await cachesApi.open(TRANSFORMERS_CACHE_NAME);
    const cached = await cache.match(ORT_CDN_WASM_URL);
    if (!cached) return null;
    const buf = await cached.arrayBuffer();
    if (!buf || buf.byteLength === 0) return null;
    return { bytes: new Uint8Array(buf), source: 'cache' };
  } catch {
    return null;
  }
}

async function storeWasmInCache(cachesApi, bytes) {
  if (!cachesApi || typeof cachesApi.open !== 'function' || typeof Response === 'undefined') {
    return;
  }
  try {
    const cache = await cachesApi.open(TRANSFORMERS_CACHE_NAME);
    await cache.put(
      ORT_CDN_WASM_URL,
      new Response(bytes, {
        headers: {
          'content-type': 'application/wasm',
          'content-length': String(bytes.byteLength)
        }
      })
    );
  } catch {
    // Cache storage errors are non-fatal for runtime execution
  }
}

/**
 * Resolves the ONNX Runtime Web WASM binary in priority order:
 * 1) Local extension bundle, 2) Browser Cache API, 3) jsDelivr CDN (then cached).
 */
export async function loadOrtWasmBytes({
  fetchFn = globalThis.fetch,
  getUrlFn,
  cachesApi = globalThis.caches,
  onProgress = null
} = {}) {
  const localHit = await tryLoadLocalWasm(fetchFn, getUrlFn);
  if (localHit) return localHit;

  const cacheHit = await tryLoadCachedWasm(cachesApi);
  if (cacheHit) return cacheHit;

  if (typeof fetchFn !== 'function') {
    throw new Error('Fetch API unavailable for ONNX WASM download');
  }

  onProgress?.({
    modelKey: 'onnx_runtime',
    status: 'initiate',
    file: 'ort-wasm-simd-threaded.asyncify.wasm',
    progress: 8,
    loadedMb: 0,
    totalMb: 26
  });

  const cdnRes = await fetchFn(ORT_CDN_WASM_URL, { redirect: 'follow' });
  if (!cdnRes?.ok) {
    throw new Error(
      `Failed to download ONNX WASM runtime (HTTP ${cdnRes?.status ?? 'network error'})`
    );
  }

  const buf = await cdnRes.arrayBuffer();
  const bytes = new Uint8Array(buf);
  await storeWasmInCache(cachesApi, bytes);

  onProgress?.({
    modelKey: 'onnx_runtime',
    status: 'done',
    file: 'ort-wasm-simd-threaded.asyncify.wasm',
    progress: 100,
    loadedMb: 26,
    totalMb: 26
  });

  return { bytes, source: 'cdn' };
}

/**
 * Creates a memoized one-shot initializer populating env.backends.onnx.wasm.wasmBinary.
 */
export function createOrtWasmInitializer(envObj, defaultDeps = {}) {
  let initPromise = null;

  return async function ensureOrtWasmReady(onProgress = null) {
    if (envObj?.backends?.onnx?.wasm?.wasmBinary?.byteLength > 0) {
      return envObj.backends.onnx.wasm.wasmBinary;
    }
    if (!initPromise) {
      initPromise = loadOrtWasmBytes({ ...defaultDeps, onProgress })
        .then(({ bytes }) => {
          if (envObj?.backends?.onnx?.wasm) {
            envObj.backends.onnx.wasm.wasmBinary = bytes;
          }
          return bytes;
        })
        .catch((err) => {
          initPromise = null;
          throw err;
        });
    }
    return initPromise;
  };
}
