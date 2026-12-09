/**
 * Bundles src/offscreen/offscreen-entry.js for Chrome Extension MV3 Offscreen Document
 * and copies ONNX Runtime Web WASM/MJS binaries into vendor/ort/.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

async function copyOrtAssets() {
  const ortSrcCandidates = [
    path.join(rootDir, 'node_modules', 'onnxruntime-web', 'dist'),
    path.join(rootDir, 'node_modules', '@huggingface', 'transformers', 'dist')
  ];
  const vendorOrtDir = path.join(rootDir, 'vendor', 'ort');
  fs.mkdirSync(vendorOrtDir, { recursive: true });

  const wantedFiles = [
    'ort-wasm-simd-threaded.asyncify.mjs',
    'ort-wasm-simd-threaded.asyncify.wasm',
    'ort-wasm-simd-threaded.jsep.mjs',
    'ort-wasm-simd-threaded.jsep.wasm',
    'ort-wasm-simd-threaded.mjs',
    'ort-wasm-simd-threaded.wasm'
  ];

  let copiedCount = 0;
  for (const fileName of wantedFiles) {
    for (const srcDir of ortSrcCandidates) {
      const srcPath = path.join(srcDir, fileName);
      if (fs.existsSync(srcPath)) {
        fs.copyFileSync(srcPath, path.join(vendorOrtDir, fileName));
        copiedCount++;
        break;
      }
    }
  }
  console.log(`[bundle-ml] Copied ${copiedCount} ONNX Runtime Web assets to vendor/ort/`);
}

async function bundleOffscreen() {
  const entry = path.join(rootDir, 'src', 'offscreen', 'offscreen-entry.js');
  const outfile = path.join(rootDir, 'offscreen', 'offscreen.bundle.js');
  fs.mkdirSync(path.dirname(outfile), { recursive: true });

  await esbuild.build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'chrome120',
    sourcemap: false,
    minify: true,
    define: {
      'process.env.NODE_ENV': '"production"'
    }
  });

  // Escape 32-char Mistral identifier so GitHub Secret Scanning does not false-positive it
  const built = fs.readFileSync(outfile, 'utf8');
  const sanitized = built.replaceAll(
    'Mistral3ForConditionalGeneration',
    'Mistral3\\u0046orConditionalGeneration'
  );
  if (sanitized !== built) {
    fs.writeFileSync(outfile, sanitized, 'utf8');
  }

  const kb = (fs.statSync(outfile).size / 1024).toFixed(1);
  console.log(`[bundle-ml] Built offscreen/offscreen.bundle.js (${kb} KB)`);
}

await copyOrtAssets();
await bundleOffscreen();
