import test from 'node:test';
import assert from 'node:assert/strict';

import { ML_MODEL_CATALOG } from '../src/utils/ml-schema.js';
import {
  resolveModelSource,
  inspectModelCacheStatus,
  clearCachedModelEntries,
  createThrottledProgressReporter
} from '../src/offscreen/model-cache-manager.js';

function createMockCaches(initialEntries = {}) {
  const store = new Map(Object.entries(initialEntries));
  return {
    async open() {
      return {
        async keys() {
          return Array.from(store.keys()).map((url) => ({ url }));
        },
        async match(req) {
          const url = typeof req === 'string' ? req : req.url;
          const bytes = store.get(url);
          if (bytes == null) return undefined;
          return {
            headers: { get: (name) => (name === 'content-length' ? String(bytes) : null) },
            async arrayBuffer() {
              return new ArrayBuffer(bytes);
            }
          };
        },
        async delete(req) {
          const url = typeof req === 'string' ? req : req.url;
          return store.delete(url);
        }
      };
    }
  };
}

test('ML_MODEL_CATALOG targets igenexxx Hugging Face repositories', () => {
  assert.equal(ML_MODEL_CATALOG.tab_classifier.hfRepoId, 'igenexxx/tabs-topic-tiny-onnx');
  assert.equal(ML_MODEL_CATALOG.functiongemma.hfRepoId, 'igenexxx/tabs-functiongemma-270m-onnx');
  assert.equal(ML_MODEL_CATALOG.tab_classifier.dtype, 'q8');
  assert.equal(ML_MODEL_CATALOG.functiongemma.dtype, 'q4f16');
});

test('resolveModelSource prefers local bundle when available and switches to HF Hub when missing or forced', async () => {
  const getUrlFn = (rel) => `chrome-extension://ext/${rel}`;
  const okFetch = async () => ({ ok: true });
  const missFetch = async () => ({ ok: false });

  const localRes = await resolveModelSource(ML_MODEL_CATALOG.tab_classifier, okFetch, getUrlFn, false);
  assert.equal(localRes.localOnly, true);
  assert.equal(localRes.sourceLabel, 'local-bundled');

  const forcedRes = await resolveModelSource(ML_MODEL_CATALOG.tab_classifier, okFetch, getUrlFn, true);
  assert.equal(forcedRes.localOnly, false);
  assert.equal(forcedRes.modelId, 'igenexxx/tabs-topic-tiny-onnx');

  const fallbackRes = await resolveModelSource(ML_MODEL_CATALOG.functiongemma, missFetch, getUrlFn, false);
  assert.equal(fallbackRes.localOnly, false);
  assert.equal(fallbackRes.modelId, 'igenexxx/tabs-functiongemma-270m-onnx');
});

test('inspectModelCacheStatus & clearCachedModelEntries report and purge transformers-cache entries', async () => {
  const cachesApi = createMockCaches({
    'https://huggingface.co/igenexxx/tabs-functiongemma-270m-onnx/resolve/main/onnx/model_q4f16.onnx_data': 420 * 1024 * 1024,
    'https://huggingface.co/igenexxx/tabs-topic-tiny-onnx/resolve/main/onnx/model_quantized.onnx': 28 * 1024 * 1024
  });
  const missFetch = async () => ({ ok: false });
  const getUrlFn = (rel) => `chrome-extension://ext/${rel}`;

  const fgCached = await inspectModelCacheStatus(ML_MODEL_CATALOG.functiongemma, {
    fetchFn: missFetch,
    getUrlFn,
    cachesApi,
    isLoaded: false
  });
  assert.equal(fgCached.state, 'cached');
  assert.equal(fgCached.cachedMb, 420);

  const deletedFg = await clearCachedModelEntries('functiongemma', cachesApi);
  assert.equal(deletedFg, 1);

  const fgAfter = await inspectModelCacheStatus(ML_MODEL_CATALOG.functiongemma, {
    fetchFn: missFetch,
    getUrlFn,
    cachesApi,
    isLoaded: false
  });
  assert.equal(fgAfter.state, 'not_downloaded');

  // Unrelated model entry stays intact until cleared
  const tabStillCached = await inspectModelCacheStatus(ML_MODEL_CATALOG.tab_classifier, {
    fetchFn: missFetch,
    getUrlFn,
    cachesApi,
    isLoaded: false
  });
  assert.equal(tabStillCached.state, 'cached');
});

test('createThrottledProgressReporter emits terminal events immediately and throttles mid-stream ticks', () => {
  const events = [];
  const report = createThrottledProgressReporter('functiongemma', (e) => events.push(e), 5000);

  report({ status: 'initiate', file: 'onnx/model_q4f16.onnx_data' });
  report({ status: 'progress', file: 'onnx/model_q4f16.onnx_data', loaded: 50 * 1024 * 1024, total: 100 * 1024 * 1024 });
  report({ status: 'progress', file: 'onnx/model_q4f16.onnx_data', loaded: 60 * 1024 * 1024, total: 100 * 1024 * 1024 });
  report({ status: 'done', file: 'onnx/model_q4f16.onnx_data', progress: 100 });

  assert.equal(events.length, 2);
  assert.equal(events[0].status, 'initiate');
  assert.equal(events[1].status, 'done');
  assert.equal(events[1].progress, 100);
});
