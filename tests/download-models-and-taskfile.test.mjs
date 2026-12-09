import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ML_MODEL_CATALOG } from '../src/utils/ml-schema.js';
import {
  buildHfFileUrl,
  selectTargetModels,
  shouldSkipExistingFile,
  parseCliArgs,
  downloadFileToDisk
} from '../scripts/download-models.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('ML_MODEL_CATALOG defines non-empty files lists containing requiredFile', () => {
  for (const [key, spec] of Object.entries(ML_MODEL_CATALOG)) {
    assert.ok(Array.isArray(spec.files) && spec.files.length > 0, `${key} should list files`);
    assert.ok(
      spec.files.includes(spec.requiredFile),
      `${key} files list must include requiredFile (${spec.requiredFile})`
    );
  }
});

test('buildHfFileUrl constructs valid resolve/main URLs and rejects empty inputs', () => {
  const validCases = [
    {
      name: 'standard repo and nested file',
      repo: 'igenexxx/tabs-topic-tiny-onnx',
      file: 'onnx/model_quantized.onnx',
      base: undefined,
      want: 'https://huggingface.co/igenexxx/tabs-topic-tiny-onnx/resolve/main/onnx/model_quantized.onnx'
    },
    {
      name: 'trims trailing slash on baseUrl and leading slash on file',
      repo: '/igenexxx/tabs-functiongemma-270m-onnx/',
      file: '/config.json',
      base: 'https://mirror.example.com/',
      want: 'https://mirror.example.com/igenexxx/tabs-functiongemma-270m-onnx/resolve/main/config.json'
    }
  ];

  for (const tc of validCases) {
    assert.equal(buildHfFileUrl(tc.repo, tc.file, tc.base), tc.want, tc.name);
  }

  const invalidCases = [
    { repo: '', file: 'config.json' },
    { repo: 'igenexxx/repo', file: '' },
    { repo: '   ', file: 'config.json' }
  ];
  for (const tc of invalidCases) {
    assert.throws(() => buildHfFileUrl(tc.repo, tc.file), /must be a non-empty string/);
  }
});

test('selectTargetModels supports all, single keys, and rejects unknown keys', () => {
  assert.equal(selectTargetModels('all').length, Object.keys(ML_MODEL_CATALOG).length);
  assert.equal(selectTargetModels('').length, Object.keys(ML_MODEL_CATALOG).length);
  assert.equal(selectTargetModels(undefined).length, Object.keys(ML_MODEL_CATALOG).length);
  assert.deepEqual(
    selectTargetModels('tab_classifier').map((m) => m.key),
    ['tab_classifier']
  );
  assert.deepEqual(
    selectTargetModels('functiongemma').map((m) => m.key),
    ['functiongemma']
  );
  assert.throws(() => selectTargetModels('nonexistent_model'), /Unknown model/);
});

test('shouldSkipExistingFile handles force, missing files, size match/mismatch, and zero-byte files', () => {
  const mkStat = (size, isFile = true) => () => ({ size, isFile: () => isFile });
  const throwMissing = () => {
    throw new Error('ENOENT');
  };

  const cases = [
    { name: 'force bypasses skip', expected: 100, force: true, statFn: mkStat(100), want: false },
    { name: 'missing file is not skipped', expected: 100, force: false, statFn: throwMissing, want: false },
    { name: 'directory is not skipped', expected: 100, force: false, statFn: mkStat(100, false), want: false },
    { name: 'exact size matches remote', expected: 2048, force: false, statFn: mkStat(2048), want: true },
    { name: 'size mismatch re-downloads', expected: 2048, force: false, statFn: mkStat(1024), want: false },
    { name: 'unknown remote size skips non-empty', expected: 0, force: false, statFn: mkStat(512), want: true },
    { name: 'zero-byte file re-downloads', expected: 0, force: false, statFn: mkStat(0), want: false }
  ];

  for (const tc of cases) {
    assert.equal(shouldSkipExistingFile('/tmp/fake.onnx', tc.expected, tc.force, tc.statFn), tc.want, tc.name);
  }
});

test('parseCliArgs parses --force and --model flags', () => {
  assert.deepEqual(parseCliArgs([]), { model: 'all', force: false });
  assert.deepEqual(parseCliArgs(['--force', '--model=tab_classifier']), {
    model: 'tab_classifier',
    force: true
  });
  assert.deepEqual(parseCliArgs(['--model', 'functiongemma']), {
    model: 'functiongemma',
    force: false
  });
});

test('downloadFileToDisk downloads atomically, skips matching files, re-downloads mismatches, and cleans temp on HTTP error', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tabs-dl-test-'));
  try {
    const dest = path.join(tmpRoot, 'onnx', 'model.onnx');
    const url = 'https://huggingface.co/igenexxx/test/resolve/main/onnx/model.onnx';
    const payload = new Uint8Array([1, 2, 3, 4, 5, 6]);
    const calls = [];

    const okFetch = async (_u, opts) => {
      calls.push(opts.method);
      if (opts.method === 'HEAD') {
        return { ok: true, headers: new Headers({ 'content-length': String(payload.byteLength) }) };
      }
      return {
        ok: true,
        status: 200,
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(payload);
            controller.close();
          }
        })
      };
    };

    const first = await downloadFileToDisk(url, dest, { fetchFn: okFetch });
    assert.equal(first.status, 'downloaded');
    assert.equal(first.bytes, payload.byteLength);
    assert.equal(fs.existsSync(`${dest}.part`), false);
    assert.deepEqual(new Uint8Array(fs.readFileSync(dest)), payload);

    const second = await downloadFileToDisk(url, dest, { fetchFn: okFetch });
    assert.equal(second.status, 'skipped');
    assert.deepEqual(calls, ['GET', 'HEAD']);

    // Size mismatch triggers re-download
    const mismatchFetch = async (_u, opts) => {
      if (opts.method === 'HEAD') {
        return { ok: true, headers: new Headers({ 'x-linked-size': '999' }) };
      }
      const nextPayload = new Uint8Array([9, 8]);
      return {
        ok: true,
        status: 200,
        async arrayBuffer() {
          return nextPayload.buffer;
        }
      };
    };
    const third = await downloadFileToDisk(url, dest, { fetchFn: mismatchFetch });
    assert.equal(third.status, 'downloaded');
    assert.equal(third.bytes, 2);

    // HTTP error throws and leaves no .part file
    const errDest = path.join(tmpRoot, 'missing.onnx');
    const errFetch = async () => ({ ok: false, status: 404, body: null });
    await assert.rejects(() => downloadFileToDisk(url, errDest, { fetchFn: errFetch }), /HTTP 404/);
    assert.equal(fs.existsSync(`${errDest}.part`), false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Taskfile.yml exists and defines core initialization and maintenance tasks', () => {
  const taskfilePath = path.join(ROOT_DIR, 'Taskfile.yml');
  assert.ok(fs.existsSync(taskfilePath), 'Taskfile.yml must exist at repository root');
  const content = fs.readFileSync(taskfilePath, 'utf8');

  assert.match(content, /^version:\s*'3'/m);
  for (const taskName of ['initialize:', 'install:', 'build:ml:', 'download:models:', 'test:', 'clean:']) {
    assert.ok(content.includes(taskName), `Taskfile.yml must define ${taskName}`);
  }
});
