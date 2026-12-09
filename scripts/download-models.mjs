/**
 * Idempotent Hugging Face Hub ONNX model downloader for local offline inference.
 * Downloads only missing or size-mismatched files unless --force is specified.
 */

import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { ML_MODEL_CATALOG } from '../src/utils/ml-schema.js';

const DEFAULT_HF_BASE_URL = 'https://huggingface.co';

/**
 * Builds the public Hugging Face Hub resolve/main download URL for a model file.
 */
export function buildHfFileUrl(hfRepoId, filePath, baseUrl = DEFAULT_HF_BASE_URL) {
  const cleanRepo = String(hfRepoId || '').trim().replace(/^\/+|\/+$/g, '');
  const cleanFile = String(filePath || '').trim().replace(/^\/+/, '');
  const cleanBase = String(baseUrl || DEFAULT_HF_BASE_URL).trim().replace(/\/+$/, '');
  if (!cleanRepo) throw new Error('hfRepoId must be a non-empty string');
  if (!cleanFile) throw new Error('filePath must be a non-empty string');
  return `${cleanBase}/${cleanRepo}/resolve/main/${cleanFile}`;
}

/**
 * Resolves the requested model selector ('all' or a key in ML_MODEL_CATALOG).
 */
export function selectTargetModels(modelArg = 'all', catalog = ML_MODEL_CATALOG) {
  const normalized = String(modelArg ?? 'all').trim();
  if (!normalized || normalized === 'all') {
    return Object.values(catalog);
  }
  if (Object.hasOwn(catalog, normalized)) {
    return [catalog[normalized]];
  }
  const validKeys = ['all', ...Object.keys(catalog)].join(', ');
  throw new Error(`Unknown model "${normalized}". Valid options: ${validKeys}`);
}

/**
 * Determines whether an existing file on disk matches expected size and can be skipped.
 */
export function shouldSkipExistingFile(destPath, expectedSizeBytes, force = false, statFn = fs.statSync) {
  if (force) return false;
  let stat;
  try {
    stat = statFn(destPath);
  } catch {
    return false;
  }
  if (!stat || !stat.isFile()) return false;
  if (Number.isFinite(expectedSizeBytes) && expectedSizeBytes > 0) {
    return stat.size === expectedSizeBytes;
  }
  return stat.size > 0;
}

/**
 * Parses CLI flags (--force, --model=<key> or --model <key>).
 */
export function parseCliArgs(argv = process.argv.slice(2)) {
  const options = { model: 'all', force: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--force') {
      options.force = true;
    } else if (arg.startsWith('--model=')) {
      options.model = arg.slice('--model='.length);
    } else if (arg === '--model' && i + 1 < argv.length) {
      options.model = argv[++i];
    }
  }
  return options;
}

async function fetchRemoteSizeBytes(url, fetchFn) {
  try {
    const headRes = await fetchFn(url, { method: 'HEAD', redirect: 'follow' });
    if (!headRes?.ok) return 0;
    const rawSize =
      headRes.headers?.get?.('content-length') ||
      headRes.headers?.get?.('x-linked-size');
    const parsed = Number(rawSize);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

async function writeResponseToFile(res, tmpPath) {
  if (res.body && typeof res.body.getReader === 'function') {
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmpPath));
    return;
  }
  if (res.body && typeof res.body.pipe === 'function') {
    await pipeline(res.body, fs.createWriteStream(tmpPath));
    return;
  }
  if (typeof res.arrayBuffer === 'function') {
    const buf = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(tmpPath, buf);
    return;
  }
  throw new Error('Response body is neither a stream nor an ArrayBuffer');
}

/**
 * Downloads one file atomically via a .part temp file, skipping if already valid on disk.
 */
export async function downloadFileToDisk(url, destPath, { force = false, fetchFn = fetch } = {}) {
  if (!force && fs.existsSync(destPath)) {
    const remoteSize = await fetchRemoteSizeBytes(url, fetchFn);
    if (shouldSkipExistingFile(destPath, remoteSize, false)) {
      return { status: 'skipped', bytes: fs.statSync(destPath).size };
    }
  }

  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.part`;
  const res = await fetchFn(url, { method: 'GET', redirect: 'follow' });
  if (!res?.ok || (!res.body && typeof res.arrayBuffer !== 'function')) {
    throw new Error(`Failed to download ${url}: HTTP ${res?.status ?? 'unknown'}`);
  }

  try {
    await writeResponseToFile(res, tmpPath);
    fs.renameSync(tmpPath, destPath);
    return { status: 'downloaded', bytes: fs.statSync(destPath).size };
  } catch (err) {
    fs.rmSync(tmpPath, { force: true });
    throw err;
  }
}

/**
 * Downloads all selected model files into rootDir/<localDir>/.
 */
export async function downloadModels({
  model = 'all',
  force = false,
  rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
  fetchFn = fetch,
  logger = console
} = {}) {
  const models = selectTargetModels(model);
  let downloaded = 0;
  let skipped = 0;

  for (const spec of models) {
    logger.log(`[download-models] Checking ${spec.label} (${spec.hfRepoId})...`);
    for (const relFile of spec.files || []) {
      const url = buildHfFileUrl(spec.hfRepoId, relFile);
      const destPath = path.join(rootDir, spec.localDir, relFile);
      const result = await downloadFileToDisk(url, destPath, { force, fetchFn });
      const mb = (result.bytes / (1024 * 1024)).toFixed(2);
      if (result.status === 'skipped') {
        skipped++;
        logger.log(`  [skip] ${spec.localDir}/${relFile} (${mb} MB)`);
      } else {
        downloaded++;
        logger.log(`  [done] ${spec.localDir}/${relFile} (${mb} MB)`);
      }
    }
  }

  logger.log(`[download-models] Complete: ${downloaded} downloaded, ${skipped} skipped.`);
  return { downloaded, skipped };
}

const isMainEntry =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainEntry) {
  const opts = parseCliArgs();
  downloadModels(opts).catch((err) => {
    console.error(`[download-models] Error: ${err.message}`);
    process.exitCode = 1;
  });
}
