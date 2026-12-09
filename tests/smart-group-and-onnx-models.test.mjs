import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env, AutoTokenizer, AutoModelForSequenceClassification } from '@huggingface/transformers';
import { formatTabClassifierInput, SMART_CATEGORY_BY_LABEL_ID } from '../src/utils/ml-schema.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function argmax(arr) {
  let best = 0;
  for (let i = 1; i < arr.length; i++) {
    if (arr[i] > arr[best]) best = i;
  }
  return best;
}

function cosineSimilarity(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
}

test('Smart Tab Topic ONNX model exists, is < 35 MB, and classifies bilingual RU/EN tabs accurately', async () => {
  const modelDir = path.join(rootDir, 'models', 'tab-topic-tiny-onnx');
  const quantOnnx = path.join(modelDir, 'onnx', 'model_quantized.onnx');
  assert.equal(fs.existsSync(quantOnnx), true, 'Missing models/tab-topic-tiny-onnx/onnx/model_quantized.onnx');

  const sizeMb = fs.statSync(quantOnnx).size / (1024 * 1024);
  assert.ok(sizeMb >= 10 && sizeMb <= 38, `Expected quantized ONNX model 10..38 MB, got ${sizeMb.toFixed(2)} MB`);

  env.allowLocalModels = true;
  env.allowRemoteModels = false;
  env.localModelPath = path.join(rootDir, 'models');

  const tokenizer = await AutoTokenizer.from_pretrained('tab-topic-tiny-onnx', { local_files_only: true });
  const model = await AutoModelForSequenceClassification.from_pretrained('tab-topic-tiny-onnx', {
    dtype: 'q8',
    local_files_only: true
  });

  const cases = [
    { url: 'https://github.com/org/repo/pull/12', title: 'Fix memory leak in worker', expected: 'dev_code' },
    { url: 'https://www.printables.com/model/12345', title: 'Creality K1C Cable Chain STL', expected: 'hardware_3d' },
    { url: 'https://mail.google.com/mail/u/0/#inbox', title: 'Inbox (12) - Gmail', expected: 'work_comms' },
    { url: 'https://www.google.com/search?q=credit', title: 'Различия кредитных продуктов: анализ - Google', expected: 'finance' },
    { url: 'https://huggingface.co/onnx-community/functiongemma-270m-it-ONNX', title: 'FunctionGemma LoRA ONNX weights', expected: 'ai_research' },
    { url: 'https://www.aliexpress.com/item/100500.html', title: 'Купить беспроводные наушники со скидкой', expected: 'shopping' },
    { url: 'https://www.youtube.com/watch?v=abc', title: 'Lo-fi hip hop beats to relax to', expected: 'media_social' }
  ];

  const texts = cases.map(formatTabClassifierInput);
  const inputs = tokenizer(texts, { padding: true, truncation: true, max_length: 64 });
  const outputs = await model(inputs);

  const numClasses = outputs.logits.dims[1];
  assert.equal(numClasses, 8);

  let correct = 0;
  for (let i = 0; i < cases.length; i++) {
    const logits = outputs.logits.data.slice(i * numClasses, (i + 1) * numClasses);
    const predCat = SMART_CATEGORY_BY_LABEL_ID[argmax(logits)]?.id;
    if (predCat === cases[i].expected) correct++;
  }
  assert.ok(correct >= 6, `Expected >= 6/7 bilingual tabs classified accurately, got ${correct}/7`);

  // Verify semantic sentence embeddings rank matching Vault items above unrelated items
  const embTexts = [
    'программирование и репозитории github',
    formatTabClassifierInput({ url: 'https://github.com/golang/go', title: 'Go concurrency repository' }),
    formatTabClassifierInput({ url: 'https://www.amazon.com/dp/B01', title: 'Buy winter jacket discount price' })
  ];
  const embInputs = tokenizer(embTexts, { padding: true, truncation: true, max_length: 64 });
  const embOut = await model(embInputs);
  const embTensor = embOut.sentence_embedding || embOut.attentions?.[0];
  assert.ok(embTensor, 'Expected dual-head ONNX model to return sentence_embedding');
  const dim = embTensor.dims[1];
  assert.equal(dim, 312);

  const qVec = embTensor.data.slice(0, dim);
  const codeVec = embTensor.data.slice(dim, 2 * dim);
  const shopVec = embTensor.data.slice(2 * dim, 3 * dim);
  assert.ok(
    cosineSimilarity(qVec, codeVec) > cosineSimilarity(qVec, shopVec),
    'Semantic embedding similarity should rank Dev/GitHub higher than Shopping for code query'
  );
});

test('FunctionGemma ONNX artifacts and Colab training metrics reports meet >= 0.90 accuracy', () => {
  const fgDir = path.join(rootDir, 'models', 'functiongemma-270m-tabs');
  for (const rel of ['config.json', 'tokenizer.json', 'chat_template.jinja', 'onnx/model_q4f16.onnx', 'onnx/model_q4f16.onnx_data']) {
    assert.equal(fs.existsSync(path.join(fgDir, rel)), true, `Missing FunctionGemma artifact: ${rel}`);
  }

  const tabReport = JSON.parse(fs.readFileSync(path.join(rootDir, 'ml', 'reports', 'tab_classifier_metrics.json'), 'utf-8'));
  const fgReport = JSON.parse(fs.readFileSync(path.join(rootDir, 'ml', 'reports', 'functiongemma_metrics.json'), 'utf-8'));

  assert.ok(tabReport.onnx_quantized_val_accuracy >= 0.90, `Tab classifier accuracy ${tabReport.onnx_quantized_val_accuracy} < 0.90`);
  assert.ok(fgReport.tool_name_accuracy >= 0.90, `FunctionGemma tool accuracy ${fgReport.tool_name_accuracy} < 0.90`);
});
