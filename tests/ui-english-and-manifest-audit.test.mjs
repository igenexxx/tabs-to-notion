import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function collectUiFiles(dir, exts) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectUiFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

test('UI English Compliance Audit: zero Cyrillic characters in popup HTML and UI modules', () => {
  const popupHtml = fs.readFileSync(path.join(rootDir, 'popup', 'popup.html'), 'utf-8');
  assert.equal(/[а-яА-ЯёЁ]/.test(popupHtml), false, 'popup/popup.html must contain zero Cyrillic text');

  const uiFiles = [
    path.join(rootDir, 'popup', 'popup.js'),
    ...collectUiFiles(path.join(rootDir, 'src', 'popup'), ['.js'])
  ];
  for (const filePath of uiFiles) {
    const content = fs.readFileSync(filePath, 'utf-8');
    // Strip single-line and block comments before checking rendered UI strings
    const stripped = content
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    const match = stripped.match(/[а-яА-ЯёЁ]+/);
    assert.equal(
      Boolean(match),
      false,
      `${path.relative(rootDir, filePath)} contains non-English UI text: ${match?.[0]}`
    );
  }
});

test('Manifest V3 Integrity: permissions, CSP, web_accessible_resources, and referenced files exist', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'manifest.json'), 'utf-8'));
  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.permissions.includes('offscreen'));
  assert.ok(manifest.permissions.includes('tabs'));
  assert.ok(manifest.permissions.includes('tabGroups'));
  assert.ok(manifest.content_security_policy?.extension_pages?.includes("'wasm-unsafe-eval'"));

  const warResources = (manifest.web_accessible_resources || []).flatMap((r) => r.resources || []);
  assert.ok(warResources.includes('vendor/ort/*'));
  assert.ok(warResources.includes('models/*'));

  const mustExist = [
    manifest.background.service_worker,
    manifest.action.default_popup,
    'offscreen/offscreen.html',
    'offscreen/offscreen.bundle.js',
    'vendor/ort/ort-wasm-simd-threaded.asyncify.wasm',
    'vendor/ort/ort-wasm-simd-threaded.jsep.wasm'
  ];
  for (const rel of mustExist) {
    assert.equal(fs.existsSync(path.join(rootDir, rel)), true, `Missing required extension asset: ${rel}`);
  }
});

test('Clean Code Check: all new non-test JS modules obey <= 350 line limit', () => {
  const newModules = [
    'src/utils/ml-schema.js',
    'src/utils/vault-date-filter.js',
    'src/background/functiongemma-parser.js',
    'src/background/tool-action-resolver.js',
    'src/background/offscreen-ml-client.js',
    'src/background/smart-grouper.js',
    'src/background/ai-command-orchestrator.js',
    'src/background/vault-search-engine.js',
    'src/offscreen/offscreen-entry.js',
    'src/offscreen/model-cache-manager.js',
    'src/popup/smart-group-card.js',
    'src/popup/model-manager-panel.js',
    'src/popup/state-manager.js',
    'src/popup/ai-controller.js',
    'background.js'
  ];

  for (const rel of newModules) {
    const lines = fs.readFileSync(path.join(rootDir, rel), 'utf-8').split('\n').length;
    assert.ok(lines <= 350, `${rel} has ${lines} lines (> 350 limit)`);
  }
});
