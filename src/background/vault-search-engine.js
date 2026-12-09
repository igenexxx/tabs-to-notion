/**
 * Semantic & Multi-Parameter Search Engine for Chrome Storage Vault.
 * Primary: On-device ONNX Embeddings (rubert-tiny2 fine-tuned) + Date/Attribute Pre-Filtering.
 * Secondary: Chrome Built-In Gemini Nano, with resilient bilingual lexical fallback.
 */

import { parseDateConstraints, matchesDateConstraint } from '../utils/vault-date-filter.js';
import { checkPromptApiAvailability, getLanguageModelApi, extractAndParseJson } from './gemini-engine.js';
import { rankVaultItemsWithOnnx } from './offscreen-ml-client.js';

export { parseDateConstraints, matchesDateConstraint };

const TOPIC_SYNONYMS = [
  { triggers: ['видео', 'ролик', 'ютуб', 'стрим', 'video', 'watch', 'stream', 'movie'], targets: ['youtube.com', 'youtu.be', 'vimeo.com', 'twitch.tv', 'netflix.com', 'video'] },
  { triggers: ['почт', 'письм', 'мейл', 'mail', 'email', 'inbox'], targets: ['mail.google.com', 'gmail', 'outlook', 'mail.ru', 'proton.me'] },
  { triggers: ['код', 'разработ', 'программ', 'репозитор', 'гит', 'баг', 'dev', 'code', 'repo', 'programming', 'api'], targets: ['github.com', 'gitlab.com', 'stackoverflow.com', 'localhost', 'npmjs.com', 'developer.mozilla.org', 'dev'] },
  { triggers: ['документ', 'док', 'стать', 'заметк', 'база знаний', 'doc', 'docs', 'note', 'wiki', 'article', 'paper'], targets: ['docs.google.com', 'notion.so', 'confluence', 'wikipedia.org', 'medium.com', 'habr.com', 'arxiv.org', 'docs'] },
  { triggers: ['дизайн', 'макет', 'интерфейс', 'design', 'ui', 'ux', 'mockup'], targets: ['figma.com', 'canva.com', 'dribbble.com', 'behance.net'] },
  { triggers: ['покупк', 'магаз', 'маркет', 'заказ', 'товар', 'shop', 'store', 'buy', 'order'], targets: ['amazon', 'ozon.ru', 'wildberries', 'ebay.com', 'aliexpress', 'market'] },
  { triggers: ['чат', 'мессендж', 'соцсет', 'форум', 'chat', 'social', 'message'], targets: ['telegram', 't.me', 'slack.com', 'discord.com', 'reddit.com', 'x.com', 'twitter.com', 'linkedin.com'] },
  { triggers: ['баз', 'данн', 'sql', 'database', 'db', 'query'], targets: ['postgres', 'mysql', 'mongodb', 'bigquery', 'supabase', 'firebase', 'sql', 'database'] }
];

const STOP_WORDS = new Set([
  'найди', 'найти', 'покажи', 'показать', 'ищи', 'поиск', 'вкладка', 'вкладки', 'вкладок',
  'табка', 'табки', 'табок', 'табку', 'сохраненные', 'сохранённые', 'из', 'хранилища',
  'архива', 'про', 'о', 'об', 'с', 'со', 'за', 'на', 'в', 'во', 'по', 'для', 'все', 'мои',
  'которые', 'были', 'где', 'или', 'и', 'открой', 'открыть', 'восстанови', 'восстановить',
  'сегодня', 'вчера', 'позавчера', 'неделю', 'неделе', 'дней', 'дня', 'день', 'часов', 'часа',
  'последние', 'этой', 'прошлой', 'группы', 'группа', 'группе', 'закрепленные', 'закреплённые',
  'find', 'search', 'show', 'me', 'saved', 'tab', 'tabs', 'from', 'storage', 'vault', 'about',
  'with', 'on', 'in', 'for', 'the', 'all', 'my', 'open', 'restore', 'today', 'yesterday',
  'last', 'past', 'this', 'week', 'days', 'day', 'hours', 'hour', 'group', 'pinned'
]);

function detectRestoreIntent(promptLower) {
  return (
    promptLower.includes('восстанов') ||
    promptLower.includes('открой') ||
    promptLower.includes('открыть') ||
    promptLower.startsWith('restore ') ||
    promptLower.startsWith('open ')
  );
}

function extractVaultFilters(items, userPrompt, now) {
  const promptLower = String(userPrompt || '').toLowerCase().trim();
  const isRestore = detectRestoreIntent(promptLower);
  const dateConstraint = parseDateConstraints(promptLower, now);
  const wantsPinned = promptLower.includes('pinned') || promptLower.includes('закреп');

  let explicitGroupTerm = null;
  const grpMatch = promptLower.match(/(?:групп[аыеу]|group)\s+["«]?([a-zа-яё0-9_-]+)["»]?/i);
  if (grpMatch?.[1]) {
    explicitGroupTerm = grpMatch[1].toLowerCase();
  }

  let pool = items.filter((item) => matchesDateConstraint(item, dateConstraint));
  if (wantsPinned) pool = pool.filter((item) => Boolean(item.pinned));
  if (explicitGroupTerm) {
    pool = pool.filter((item) =>
      item.group && (
        String(item.group.title || '').toLowerCase().includes(explicitGroupTerm) ||
        String(item.group.color || '').toLowerCase().includes(explicitGroupTerm)
      )
    );
  }

  const cleanedPrompt = promptLower
    .replace(/\b20\d{2}-\d{2}-\d{2}\b/g, ' ')
    .replace(/\b\d{1,2}\.\d{1,2}\.20\d{2}\b/g, ' ')
    .replace(/[^\p{L}\p{N}._-]+/gu, ' ');

  const rawTokens = cleanedPrompt
    .split(/\s+/)
    .filter((tok) => tok.length >= 2 && !STOP_WORDS.has(tok) && !/^\d+$/.test(tok))
    .filter((tok) => tok !== explicitGroupTerm);

  return { isRestore, dateConstraint, wantsPinned, explicitGroupTerm, pool, rawTokens };
}

function scoreVaultItemLexically(item, rawTokens, expandedTargets) {
  const haystack = [
    item.title || '', item.domain || '', item.url || '',
    item.group?.title || '', item.group?.color || '', item.snapshotName || ''
  ].join(' ').toLowerCase();

  let score = 0;
  for (const token of rawTokens) {
    const stem = token.length > 5 ? token.slice(0, -1) : token;
    if (haystack.includes(token)) score += 3;
    else if (stem.length >= 3 && haystack.includes(stem)) score += 2;
  }
  for (const syn of expandedTargets) {
    if (haystack.includes(syn)) score += 2;
  }
  return score;
}

/**
 * Offline semantic + date + group + attribute search over saved Vault items.
 */
export function fallbackVaultSearch(items = [], userPrompt = '', now = new Date()) {
  const { isRestore, dateConstraint, wantsPinned, explicitGroupTerm, pool, rawTokens } =
    extractVaultFilters(items, userPrompt, now);

  if (rawTokens.length === 0) {
    const matchedIds = pool.map((i) => i.itemId);
    const filterDesc = [
      dateConstraint.hasDateConstraint ? `date: ${dateConstraint.label}` : null,
      wantsPinned ? 'pinned' : null,
      explicitGroupTerm ? `group "${explicitGroupTerm}"` : null
    ].filter(Boolean).join(', ');

    return {
      action: isRestore ? 'restore_vault' : 'filter_vault',
      matchedItemIds: matchedIds,
      explanation: matchedIds.length > 0
        ? `Found ${matchedIds.length} saved tab(s)${filterDesc ? ` (${filterDesc})` : ''}.`
        : `No saved tabs matched${filterDesc ? ` (${filterDesc})` : ''}.`
    };
  }

  const expandedTargets = new Set();
  for (const token of rawTokens) {
    for (const entry of TOPIC_SYNONYMS) {
      if (entry.triggers.some((tr) => token.includes(tr) || tr.includes(token))) {
        entry.targets.forEach((t) => expandedTargets.add(t));
      }
    }
  }

  const scored = pool
    .map((item) => ({ item, score: scoreVaultItemLexically(item, rawTokens, expandedTargets) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score);

  const matchedItemIds = scored.map((s) => s.item.itemId);
  return {
    action: isRestore ? 'restore_vault' : 'filter_vault',
    matchedItemIds,
    explanation: matchedItemIds.length > 0
      ? `Found ${matchedItemIds.length} saved tab(s) matching "${userPrompt}".`
      : `No saved tabs matched "${userPrompt}".`
  };
}

/**
 * Searches saved Vault items using local ONNX Embeddings (rubert-tiny2),
 * falling back to Gemini Nano or lexical bilingual fallback.
 */
export async function searchVaultWithGemini(
  items = [],
  userPrompt = '',
  safePost = () => {},
  now = new Date()
) {
  if (!items || items.length === 0) {
    return {
      action: 'filter_vault',
      matchedItemIds: [],
      explanation: 'Chrome Storage Vault is currently empty. Save a snapshot first!',
      isFallback: false,
      fallbackReason: null,
      engineSource: 'onnx-embedder',
      rawResponse: ''
    };
  }

  const { isRestore, dateConstraint, pool, rawTokens } = extractVaultFilters(items, userPrompt, now);
  if (pool.length === 0) {
    return {
      action: 'filter_vault',
      matchedItemIds: [],
      explanation: dateConstraint.hasDateConstraint
        ? `No saved tabs found for period (${dateConstraint.label}).`
        : 'No saved tabs matched the selected attributes.',
      isFallback: false,
      fallbackReason: null,
      engineSource: 'onnx-embedder',
      rawResponse: ''
    };
  }

  if (rawTokens.length === 0) {
    const fb = fallbackVaultSearch(items, userPrompt, now);
    return { ...fb, isFallback: false, fallbackReason: null, engineSource: 'onnx-embedder', rawResponse: '' };
  }

  // 1. Primary: Local ONNX Vector Similarity blended with lexical recall
  try {
    safePost({
      type: 'STATUS',
      stage: 'INIT_MODEL',
      step: 2,
      message: 'Computing semantic similarity with local ONNX transformer...'
    });
    const onnxRes = await rankVaultItemsWithOnnx(rawTokens.join(' '), pool.slice(0, 120));
    if (onnxRes && onnxRes.ok && Array.isArray(onnxRes.rankings) && onnxRes.rankings.length > 0) {
      const lexicalIds = new Set(fallbackVaultSearch(pool, userPrompt, now).matchedItemIds);
      const vectorIds = onnxRes.rankings
        .filter((r) => r.score >= 0.48 || (r.score >= 0.36 && lexicalIds.has(r.itemId)))
        .slice(0, 30)
        .map((r) => r.itemId);

      const merged = Array.from(new Set([...lexicalIds, ...vectorIds]));
      return {
        action: isRestore ? 'restore_vault' : 'filter_vault',
        matchedItemIds: merged,
        explanation: merged.length > 0
          ? `Found ${merged.length} saved tab(s) via ONNX semantic search.`
          : `No saved tabs semantically matched "${userPrompt}".`,
        isFallback: false,
        fallbackReason: null,
        engineSource: 'onnx-embedder',
        engineDevice: onnxRes.device || 'wasm',
        rawResponse: ''
      };
    }
  } catch {}

  // 2. Secondary: Gemini Nano Prompt API if available
  const aiAvail = await checkPromptApiAvailability();
  if (aiAvail.isAvailable) {
    try {
      const lm = getLanguageModelApi();
      const batchItems = pool.slice(0, 45);
      const compactCatalog = batchItems.map((item, idx) =>
        `#${idx} [${(item.savedAt || '').slice(0, 10)}] "${(item.title || 'Untitled').slice(0, 50)}" | ${item.domain}`
      ).join('\n');
      const session = await lm.create({
        initialPrompts: [{
          role: 'system',
          content: `Search saved tabs:\n${compactCatalog}\nReturn ONLY JSON: {"action":"filter_vault"|"restore_vault","matchedIndices":[0],"explanation":"..."}`
        }]
      });
      const rawResponse = await session.prompt(`Query: ${userPrompt}`);
      session.destroy();
      const parsed = extractAndParseJson(rawResponse);
      const matchedItemIds = (Array.isArray(parsed.matchedIndices) ? parsed.matchedIndices : [])
        .map(Number)
        .filter((n) => Number.isInteger(n) && n >= 0 && n < batchItems.length)
        .map((n) => batchItems[n].itemId);
      return {
        action: (parsed.action === 'restore_vault' || isRestore) ? 'restore_vault' : 'filter_vault',
        matchedItemIds,
        explanation: parsed.explanation || `Found ${matchedItemIds.length} matching saved tab(s).`,
        isFallback: false,
        fallbackReason: null,
        engineSource: 'gemini-nano',
        rawResponse
      };
    } catch {}
  }

  // 3. Deterministic Bilingual Fallback
  const fb = fallbackVaultSearch(items, userPrompt, now);
  return {
    ...fb,
    isFallback: true,
    fallbackReason: 'ONNX Vault embedder & Gemini Nano unavailable',
    engineSource: 'fallback',
    rawResponse: ''
  };
}
