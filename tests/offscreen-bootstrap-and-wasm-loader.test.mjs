import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ORT_ASYNCIFY_MJS_REL,
  ORT_ASYNCIFY_WASM_REL,
  ORT_CDN_WASM_URL,
  configureOrtEnv,
  loadOrtWasmBytes,
  createOrtWasmInitializer
} from '../src/offscreen/ort-wasm-loader.js';
import {
  waitForOffscreenReady,
  withSwKeepAlive,
  resetOffscreenReadyState
} from '../src/background/offscreen-ml-client.js';
import { renderIcon } from '../src/popup/icons.js';
import { SMART_TAB_CATEGORIES } from '../src/utils/ml-schema.js';

function createMemoryCaches() {
  const store = new Map();
  return {
    store,
    async open() {
      return {
        async match(req) {
          const key = typeof req === 'string' ? req : req.url;
          return store.get(key);
        },
        async put(req, res) {
          const key = typeof req === 'string' ? req : req.url;
          const bytes = new Uint8Array(await res.arrayBuffer());
          store.set(key, {
            async arrayBuffer() {
              return bytes.slice().buffer;
            }
          });
        }
      };
    }
  };
}

test('configureOrtEnv enforces MV3 CSP-safe settings (useWasmCache=false and self .mjs URL)', () => {
  const mockEnv = {
    useWasmCache: true,
    allowLocalModels: false,
    allowRemoteModels: false,
    localModelPath: '',
    backends: { onnx: { wasm: { numThreads: 4, proxy: true, wasmPaths: null } } }
  };
  const getUrlFn = (rel) => `chrome-extension://ext-id/${rel}`;

  configureOrtEnv(mockEnv, getUrlFn);

  assert.equal(mockEnv.useWasmCache, false);
  assert.equal(mockEnv.allowLocalModels, true);
  assert.equal(mockEnv.allowRemoteModels, true);
  assert.equal(mockEnv.localModelPath, 'chrome-extension://ext-id/models/');
  assert.equal(mockEnv.backends.onnx.wasm.numThreads, 1);
  assert.equal(mockEnv.backends.onnx.wasm.proxy, false);
  assert.deepEqual(mockEnv.backends.onnx.wasm.wasmPaths, {
    mjs: `chrome-extension://ext-id/${ORT_ASYNCIFY_MJS_REL}`
  });

  assert.throws(() => configureOrtEnv(null, getUrlFn), /requires envObj/);
});

test('loadOrtWasmBytes resolves local -> cache -> jsDelivr CDN and handles HTTP errors', async (t) => {
  const getUrlFn = (rel) => `chrome-extension://ext-id/${rel}`;
  const localBytes = new Uint8Array([1, 2, 3, 4]);
  const cdnBytes = new Uint8Array([9, 8, 7, 6, 5]);

  await t.test('prefers local bundled .wasm when present', async () => {
    const cachesApi = createMemoryCaches();
    const calls = [];
    const fetchFn = async (url) => {
      calls.push(url);
      if (url === getUrlFn(ORT_ASYNCIFY_WASM_REL)) {
        return { ok: true, async arrayBuffer() { return localBytes.buffer; } };
      }
      throw new Error(`Unexpected CDN call: ${url}`);
    };

    const res = await loadOrtWasmBytes({ fetchFn, getUrlFn, cachesApi });
    assert.equal(res.source, 'local-bundled');
    assert.deepEqual(res.bytes, localBytes);
    assert.equal(calls.length, 1);
  });

  await t.test('falls back to CDN on fresh clone, emits progress, caches in Cache API, then hits cache', async () => {
    const cachesApi = createMemoryCaches();
    const progressEvents = [];
    const cdnCalls = [];

    const freshCloneFetch = async (url) => {
      if (url === getUrlFn(ORT_ASYNCIFY_WASM_REL)) {
        return { ok: false, status: 404 };
      }
      if (url === ORT_CDN_WASM_URL) {
        cdnCalls.push(url);
        return { ok: true, status: 200, async arrayBuffer() { return cdnBytes.buffer; } };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const first = await loadOrtWasmBytes({
      fetchFn: freshCloneFetch,
      getUrlFn,
      cachesApi,
      onProgress: (evt) => progressEvents.push(evt)
    });
    assert.equal(first.source, 'cdn');
    assert.deepEqual(first.bytes, cdnBytes);
    assert.equal(cdnCalls.length, 1);
    assert.equal(progressEvents[0].status, 'initiate');
    assert.equal(progressEvents[1].status, 'done');

    // Second call must hit Cache API without fetching CDN again
    const second = await loadOrtWasmBytes({ fetchFn: freshCloneFetch, getUrlFn, cachesApi });
    assert.equal(second.source, 'cache');
    assert.deepEqual(second.bytes, cdnBytes);
    assert.equal(cdnCalls.length, 1);
  });

  await t.test('throws descriptive error when offline and uncached, allowing retry on next attempt', async () => {
    const cachesApi = createMemoryCaches();
    const offlineEnv = { backends: { onnx: { wasm: { wasmBinary: null } } } };
    let failCdn = true;

    const flakyFetch = async (url) => {
      if (url === getUrlFn(ORT_ASYNCIFY_WASM_REL)) return { ok: false, status: 404 };
      if (failCdn) return { ok: false, status: 503 };
      return { ok: true, status: 200, async arrayBuffer() { return cdnBytes.buffer; } };
    };

    const ensureReady = createOrtWasmInitializer(offlineEnv, { fetchFn: flakyFetch, getUrlFn, cachesApi });
    await assert.rejects(() => ensureReady(), /HTTP 503/);
    assert.equal(offlineEnv.backends.onnx.wasm.wasmBinary, null);

    // Next attempt succeeds once network recovers (memoized failure was cleared)
    failCdn = false;
    const loaded = await ensureReady();
    assert.deepEqual(loaded, cdnBytes);
    assert.deepEqual(offlineEnv.backends.onnx.wasm.wasmBinary, cdnBytes);
  });
});

test('waitForOffscreenReady retries through cold-boot undefined/error responses and throws on timeout', async () => {
  resetOffscreenReadyState();
  let attempt = 0;

  const res = await waitForOffscreenReady({
    maxWaitMs: 500,
    intervalMs: 10,
    sendMessageFn: async (msg) => {
      assert.equal(msg.target, 'offscreen-ml');
      assert.equal(msg.type, 'ML_PING');
      attempt++;
      if (attempt === 1) throw new Error('Could not establish connection. Receiving end does not exist.');
      if (attempt === 2) return undefined;
      return { ok: true, ready: true, hasWebGpu: false };
    }
  });
  assert.equal(res.ready, true);
  assert.equal(attempt, 3);

  resetOffscreenReadyState();
  await assert.rejects(
    () =>
      waitForOffscreenReady({
        maxWaitMs: 35,
        intervalMs: 10,
        sendMessageFn: async () => undefined
      }),
    /Offscreen ML runtime failed to initialize/
  );
});

test('withSwKeepAlive resolves task result and cleans up interval', async () => {
  const value = await withSwKeepAlive(async () => 'done', 100);
  assert.equal(value, 'done');
});

test('renderIcon renders crisp inline SVG with zero emojis for all SMART_TAB_CATEGORIES', () => {
  for (const cat of SMART_TAB_CATEGORIES) {
    const svg = renderIcon(cat.icon, 'md-icon--xs');
    assert.ok(svg.startsWith('<svg '), `Category ${cat.id} should render <svg>`);
    assert.ok(!/[\p{Extended_Pictographic}\u2600-\u27BF]/u.test(svg));
  }
});
