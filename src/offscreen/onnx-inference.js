/**
 * Pure ONNX / WebGPU Inference Runners (Tab Topic Classification, Vault Embeddings & FunctionGemma)
 */

import { SMART_CATEGORY_BY_LABEL_ID } from '../utils/ml-schema.js';
import { formatFunctionGemmaPrompt, parseFunctionGemmaOutput } from '../background/functiongemma-parser.js';

function softmax(arr) {
  let maxVal = -Infinity;
  for (let i = 0; i < arr.length; i++) {
    if (arr[i] > maxVal) maxVal = arr[i];
  }
  const exps = new Array(arr.length);
  let sum = 0;
  for (let i = 0; i < arr.length; i++) {
    const e = Math.exp(arr[i] - maxVal);
    exps[i] = e;
    sum += e;
  }
  for (let i = 0; i < arr.length; i++) {
    exps[i] = sum > 0 ? exps[i] / sum : 0;
  }
  return exps;
}

function cosineSimilarity(vecA, vecB) {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    dot += vecA[i] * vecB[i];
    normA += vecA[i] * vecA[i];
    normB += vecB[i] * vecB[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

export async function classifyTabBatch(runtime, items = []) {
  if (!Array.isArray(items) || items.length === 0) return { results: [], device: 'wasm' };
  const { tokenizer, model, device } = runtime;
  const texts = items.map((item) => String(item.text || 'unknown |  | Untitled'));
  const inputs = tokenizer(texts, { padding: true, truncation: true, max_length: 64 });
  const outputs = await model(inputs);

  const logitsData = outputs.logits.data;
  const numClasses = outputs.logits.dims[1] || 8;
  const results = [];

  for (let row = 0; row < items.length; row++) {
    const start = row * numClasses;
    const rowLogits = Array.from(logitsData.slice(start, start + numClasses));
    const probs = softmax(rowLogits);
    let bestIdx = 0;
    for (let c = 1; c < probs.length; c++) {
      if (probs[c] > probs[bestIdx]) bestIdx = c;
    }
    const cat = SMART_CATEGORY_BY_LABEL_ID[bestIdx] || SMART_CATEGORY_BY_LABEL_ID[7];
    results.push({
      id: items[row].id,
      categoryId: cat.id,
      confidence: Number(probs[bestIdx].toFixed(4)),
      scores: probs.map((p) => Number(p.toFixed(4)))
    });
  }
  return { results, device };
}

export async function rankVaultSimilarityBatch(runtime, query, items = []) {
  if (!query || !Array.isArray(items) || items.length === 0) {
    return { rankings: [], device: 'wasm' };
  }
  const { tokenizer, model, device } = runtime;
  const texts = [String(query), ...items.map((item) => String(item.text || ''))];
  const inputs = tokenizer(texts, { padding: true, truncation: true, max_length: 64 });
  const outputs = await model(inputs);

  const embTensor = outputs.sentence_embedding || outputs.attentions?.[0] || outputs.logits;
  const dim = embTensor.dims[1];
  const data = embTensor.data;
  const queryVec = data.slice(0, dim);

  const rankings = [];
  for (let i = 0; i < items.length; i++) {
    const itemVec = data.slice((i + 1) * dim, (i + 2) * dim);
    rankings.push({
      itemId: items[i].itemId,
      score: Number(cosineSimilarity(queryVec, itemVec).toFixed(4))
    });
  }
  rankings.sort((a, b) => b.score - a.score);
  return { rankings, device };
}

export async function routePromptWithFunctionGemma(runtime, prompt) {
  const { tokenizer, model, device, sourceLabel } = runtime;
  const formattedPrompt = formatFunctionGemmaPrompt(prompt);
  const inputs = tokenizer(formattedPrompt, { add_special_tokens: false });
  const inputLen = inputs.input_ids.dims[1];

  const outputIds = await model.generate({
    ...inputs,
    max_new_tokens: 96,
    do_sample: false
  });
  const generatedIds = Array.from(outputIds.data).slice(inputLen);
  const rawText = tokenizer.decode(generatedIds, { skip_special_tokens: false });
  const parsed = parseFunctionGemmaOutput(rawText);

  if (!parsed.ok) {
    return { ok: false, error: parsed.error, rawText, device, modelSource: sourceLabel };
  }
  return {
    ok: true,
    toolCall: { toolName: parsed.toolName, args: parsed.args },
    rawText,
    device,
    modelSource: sourceLabel
  };
}
