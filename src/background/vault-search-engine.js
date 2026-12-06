/**
 * Semantic & Multi-Parameter Search Engine for Chrome Storage Vault
 * Powered by local Gemini Nano (LanguageModel API) with resilient bilingual fallback.
 */

import { checkPromptApiAvailability, getLanguageModelApi, extractAndParseJson } from './gemini-engine.js';

const TOPIC_SYNONYMS = [
  {
    triggers: ['видео', 'ролик', 'ютуб', 'стрим', 'video', 'watch', 'stream', 'movie'],
    targets: ['youtube.com', 'youtu.be', 'vimeo.com', 'twitch.tv', 'netflix.com', 'video']
  },
  {
    triggers: ['почт', 'письм', 'мейл', 'mail', 'email', 'inbox'],
    targets: ['mail.google.com', 'gmail', 'outlook', 'mail.ru', 'proton.me']
  },
  {
    triggers: ['код', 'разработ', 'программ', 'репозитор', 'гит', 'баг', 'dev', 'code', 'repo', 'programming', 'api'],
    targets: ['github.com', 'gitlab.com', 'stackoverflow.com', 'localhost', 'npmjs.com', 'developer.mozilla.org', 'dev']
  },
  {
    triggers: ['документ', 'док', 'стать', 'заметк', 'база знаний', 'doc', 'docs', 'note', 'wiki', 'article', 'paper'],
    targets: ['docs.google.com', 'notion.so', 'confluence', 'wikipedia.org', 'medium.com', 'habr.com', 'arxiv.org', 'docs']
  },
  {
    triggers: ['дизайн', 'макет', 'интерфейс', 'design', 'ui', 'ux', 'mockup'],
    targets: ['figma.com', 'canva.com', 'dribbble.com', 'behance.net']
  },
  {
    triggers: ['покупк', 'магаз', 'маркет', 'заказ', 'товар', 'shop', 'store', 'buy', 'order'],
    targets: ['amazon', 'ozon.ru', 'wildberries', 'ebay.com', 'aliexpress', 'market']
  },
  {
    triggers: ['чат', 'мессендж', 'соцсет', 'форум', 'chat', 'social', 'message'],
    targets: ['telegram', 't.me', 'slack.com', 'discord.com', 'reddit.com', 'x.com', 'twitter.com', 'linkedin.com']
  },
  {
    triggers: ['баз', 'данн', 'sql', 'database', 'db', 'query'],
    targets: ['postgres', 'mysql', 'mongodb', 'bigquery', 'supabase', 'firebase', 'sql', 'database']
  }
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

function startOfLocalDayMs(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0).getTime();
}

function endOfLocalDayMs(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999).getTime();
}

/**
 * Extracts temporal constraints from Russian or English natural-language queries.
 */
export function parseDateConstraints(query = '', now = new Date()) {
  const lower = String(query || '').toLowerCase();
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMs = nowDate.getTime();

  // Explicit YYYY-MM-DD
  const isoMatch = lower.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (isoMatch) {
    const d = new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]));
    return {
      hasDateConstraint: true,
      fromMs: startOfLocalDayMs(d),
      toMs: endOfLocalDayMs(d),
      label: `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`
    };
  }

  // Explicit DD.MM.YYYY
  const ruDateMatch = lower.match(/\b(\d{1,2})\.(\d{1,2})\.(20\d{2})\b/);
  if (ruDateMatch) {
    const d = new Date(Number(ruDateMatch[3]), Number(ruDateMatch[2]) - 1, Number(ruDateMatch[1]));
    return {
      hasDateConstraint: true,
      fromMs: startOfLocalDayMs(d),
      toMs: endOfLocalDayMs(d),
      label: `${ruDateMatch[1]}.${ruDateMatch[2]}.${ruDateMatch[3]}`
    };
  }

  // Day before yesterday ("позавчера")
  if (lower.includes('позавчера') || lower.includes('day before yesterday')) {
    const d = new Date(nowMs - 2 * 86400000);
    return {
      hasDateConstraint: true,
      fromMs: startOfLocalDayMs(d),
      toMs: endOfLocalDayMs(d),
      label: 'day before yesterday'
    };
  }

  // Yesterday ("вчера")
  if (lower.includes('вчера') || lower.includes('yesterday')) {
    const d = new Date(nowMs - 86400000);
    return {
      hasDateConstraint: true,
      fromMs: startOfLocalDayMs(d),
      toMs: endOfLocalDayMs(d),
      label: 'yesterday'
    };
  }

  // Today ("сегодня")
  if (lower.includes('сегодня') || lower.includes('today')) {
    return {
      hasDateConstraint: true,
      fromMs: startOfLocalDayMs(nowDate),
      toMs: endOfLocalDayMs(nowDate),
      label: 'today'
    };
  }

  // Relative N days / hours ("за последние 3 дня", "last 7 days", "за 12 часов")
  const relDaysMatch = lower.match(/(?:за\s+(?:последние\s+)?|last\s+|past\s+)(\d+)\s*(дн|ден|day)/i);
  if (relDaysMatch) {
    const days = Math.max(1, parseInt(relDaysMatch[1], 10));
    return {
      hasDateConstraint: true,
      fromMs: nowMs - days * 86400000,
      toMs: nowMs,
      label: `last ${days}d`
    };
  }

  const relHoursMatch = lower.match(/(?:за\s+(?:последние\s+)?|last\s+|past\s+)(\d+)\s*(час|hour|h\b)/i);
  if (relHoursMatch) {
    const hours = Math.max(1, parseInt(relHoursMatch[1], 10));
    return {
      hasDateConstraint: true,
      fromMs: nowMs - hours * 3600000,
      toMs: nowMs,
      label: `last ${hours}h`
    };
  }

  // Last week ("на прошлой неделе" / "last week")
  if (lower.includes('прошлой недел') || lower.includes('last week')) {
    return {
      hasDateConstraint: true,
      fromMs: nowMs - 14 * 86400000,
      toMs: nowMs - 7 * 86400000,
      label: 'last week'
    };
  }

  // This week ("на этой неделе" / "за неделю" / "this week")
  if (lower.includes('этой недел') || lower.includes('за недел') || lower.includes('this week')) {
    return {
      hasDateConstraint: true,
      fromMs: nowMs - 7 * 86400000,
      toMs: nowMs,
      label: 'this week'
    };
  }

  return { hasDateConstraint: false, fromMs: null, toMs: null, label: null };
}

export function matchesDateConstraint(item, constraint) {
  if (!constraint || !constraint.hasDateConstraint) return true;
  const timestamps = [item?.savedAt, item?.createdAt, item?.updatedAt]
    .filter(Boolean)
    .map(ts => new Date(ts).getTime())
    .filter(ms => !Number.isNaN(ms));

  if (timestamps.length === 0) return false;
  return timestamps.some(ms => ms >= constraint.fromMs && ms <= constraint.toMs);
}

function detectRestoreIntent(promptLower) {
  return (
    promptLower.includes('восстанов') ||
    promptLower.includes('открой') ||
    promptLower.includes('открыть') ||
    promptLower.startsWith('restore ') ||
    promptLower.startsWith('open ')
  );
}

/**
 * Offline semantic + date + group + attribute search over saved Vault items.
 */
export function fallbackVaultSearch(items = [], userPrompt = '', now = new Date()) {
  const promptLower = String(userPrompt || '').toLowerCase().trim();
  const isRestore = detectRestoreIntent(promptLower);
  const dateConstraint = parseDateConstraints(promptLower, now);
  const wantsPinned = promptLower.includes('pinned') || promptLower.includes('закреп');

  // Explicit group name extraction if mentioned ("группы Dev", "group Work")
  let explicitGroupTerm = null;
  const grpMatch = promptLower.match(/(?:групп[аыеу]|group)\s+["«]?([a-zа-яё0-9_-]+)["»]?/i);
  if (grpMatch && grpMatch[1]) {
    explicitGroupTerm = grpMatch[1].toLowerCase();
  }

  let pool = items.filter(item => matchesDateConstraint(item, dateConstraint));
  if (wantsPinned) {
    pool = pool.filter(item => Boolean(item.pinned));
  }
  if (explicitGroupTerm) {
    pool = pool.filter(item =>
      item.group && (
        String(item.group.title || '').toLowerCase().includes(explicitGroupTerm) ||
        String(item.group.color || '').toLowerCase().includes(explicitGroupTerm)
      )
    );
  }

  // Extract keywords excluding stop words and date literals
  const cleanedPrompt = promptLower
    .replace(/\b20\d{2}-\d{2}-\d{2}\b/g, ' ')
    .replace(/\b\d{1,2}\.\d{1,2}\.20\d{2}\b/g, ' ')
    .replace(/[^\p{L}\p{N}._-]+/gu, ' ');

  const rawTokens = cleanedPrompt
    .split(/\s+/)
    .filter(tok => tok.length >= 2 && !STOP_WORDS.has(tok) && !/^\d+$/.test(tok))
    .filter(tok => tok !== explicitGroupTerm);

  if (rawTokens.length === 0) {
    const matchedIds = pool.map(i => i.itemId);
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

  // Expand synonyms for semantic topic matching
  const expandedTargets = new Set();
  for (const token of rawTokens) {
    for (const entry of TOPIC_SYNONYMS) {
      if (entry.triggers.some(tr => token.includes(tr) || tr.includes(token))) {
        for (const target of entry.targets) {
          expandedTargets.add(target);
        }
      }
    }
  }

  const scored = [];
  for (const item of pool) {
    const haystack = [
      item.title || '',
      item.domain || '',
      item.url || '',
      item.group?.title || '',
      item.group?.color || '',
      item.snapshotName || ''
    ].join(' ').toLowerCase();

    let score = 0;
    for (const token of rawTokens) {
      const stem = token.length > 5 ? token.slice(0, -1) : token;
      if (haystack.includes(token)) {
        score += 3;
      } else if (stem.length >= 3 && haystack.includes(stem)) {
        score += 2;
      }
    }

    for (const syn of expandedTargets) {
      if (haystack.includes(syn)) {
        score += 2;
      }
    }

    if (score > 0) {
      scored.push({ item, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const matchedItemIds = scored.map(s => s.item.itemId);

  return {
    action: isRestore ? 'restore_vault' : 'filter_vault',
    matchedItemIds,
    explanation: matchedItemIds.length > 0
      ? `Found ${matchedItemIds.length} saved tab(s) matching "${userPrompt}".`
      : `No saved tabs matched "${userPrompt}".`
  };
}

/**
 * Searches saved Vault items using Chrome's local Gemini Nano model (with chunking & date pre-filtering),
 * falling back seamlessly to fallbackVaultSearch if Gemini Nano is unavailable.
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
      rawResponse: ''
    };
  }

  const dateConstraint = parseDateConstraints(userPrompt, now);
  const candidatePool = dateConstraint.hasDateConstraint
    ? items.filter(i => matchesDateConstraint(i, dateConstraint))
    : items;

  if (candidatePool.length === 0) {
    return {
      action: 'filter_vault',
      matchedItemIds: [],
      explanation: `No saved tabs found for period (${dateConstraint.label}).`,
      isFallback: false,
      fallbackReason: null,
      rawResponse: ''
    };
  }

  const aiAvail = await checkPromptApiAvailability();
  if (!aiAvail.isAvailable) {
    safePost({
      type: 'STATUS',
      stage: 'FALLBACK',
      step: 3,
      message: 'Gemini Nano unavailable, searching Vault with semantic/date fallback engine...'
    });
    const fb = fallbackVaultSearch(items, userPrompt, now);
    return {
      ...fb,
      isFallback: true,
      fallbackReason: aiAvail.reason || 'LanguageModel Prompt API unavailable',
      rawResponse: ''
    };
  }

  try {
    const lm = getLanguageModelApi();
    safePost({
      type: 'STATUS',
      stage: 'INIT_MODEL',
      step: 2,
      message: 'Initializing Gemini Nano for semantic Vault search...'
    });

    // Limit candidate list to 45 items (pre-ranked by fallback if pool is huge)
    let batchItems = candidatePool;
    if (candidatePool.length > 45) {
      const preRanked = fallbackVaultSearch(candidatePool, userPrompt, now);
      if (preRanked.matchedItemIds.length > 0) {
        const idSet = new Set(preRanked.matchedItemIds);
        const prioritized = candidatePool.filter(i => idSet.has(i.itemId));
        const rest = candidatePool.filter(i => !idSet.has(i.itemId));
        batchItems = [...prioritized, ...rest].slice(0, 45);
      } else {
        batchItems = candidatePool.slice(0, 45);
      }
    }

    const compactCatalog = batchItems.map((item, idx) => {
      const createdDay = (item.createdAt || '').slice(0, 10);
      const savedDay = (item.savedAt || '').slice(0, 10);
      const grpStr = item.group ? ` [group:${item.group.title}(${item.group.color})]` : '';
      const pinStr = item.pinned ? ' [pinned]' : '';
      const cleanTitle = (item.title || 'Untitled').slice(0, 55);
      return `#${idx} [created:${createdDay}, saved:${savedDay}] "${cleanTitle}" | ${item.domain}${grpStr}${pinStr}`;
    }).join('\n');

    const todayIso = (now instanceof Date ? now : new Date(now)).toISOString().slice(0, 10);
    const systemPrompt = `You are a Semantic Tab Archive Search AI. Today is ${todayIso}.
Saved tabs catalog:
${compactCatalog}

Find saved tabs matching the user's request by semantic meaning/topic, dates (created/saved), domain, group name, or pinned status.
Return ONLY valid JSON:
{
  "action": "filter_vault" | "restore_vault",
  "matchedIndices": [0, 2],
  "explanation": "Concise explanation of matched saved tabs"
}
Rules:
- Use "restore_vault" ONLY if the user explicitly asks to open/restore ("восстанови", "открой", "restore", "open"). Otherwise use "filter_vault".
- Put integer indices (#0, #1, ...) of matching tabs into "matchedIndices".`;

    const session = await lm.create({
      initialPrompts: [{ role: 'system', content: systemPrompt }]
    });

    safePost({
      type: 'STATUS',
      stage: 'PROMPTING',
      step: 3,
      message: 'Searching saved tabs by meaning & dates with Gemini Nano...'
    });

    const promptText = `Search query: ${userPrompt}`;
    let rawResponse = '';

    if (typeof session.promptStreaming === 'function') {
      try {
        const stream = session.promptStreaming(promptText);
        for await (const chunk of stream) {
          rawResponse = chunk;
          safePost({
            type: 'STREAM_CHUNK',
            chunkText: chunk,
            rawLength: chunk.length
          });
        }
      } catch {}
    }

    if (!rawResponse || !rawResponse.includes('{')) {
      rawResponse = await session.prompt(promptText);
      safePost({
        type: 'STREAM_CHUNK',
        chunkText: rawResponse,
        rawLength: rawResponse.length
      });
    }

    session.destroy();
    const parsed = extractAndParseJson(rawResponse);
    const indices = Array.isArray(parsed.matchedIndices) ? parsed.matchedIndices : [];
    const matchedItemIds = indices
      .map(n => Number(n))
      .filter(n => Number.isInteger(n) && n >= 0 && n < batchItems.length)
      .map(n => batchItems[n].itemId);

    const isRestore = parsed.action === 'restore_vault' || detectRestoreIntent(userPrompt.toLowerCase());

    return {
      action: isRestore ? 'restore_vault' : 'filter_vault',
      matchedItemIds,
      explanation: parsed.explanation || `Found ${matchedItemIds.length} matching saved tab(s).`,
      isFallback: false,
      fallbackReason: null,
      rawResponse
    };
  } catch (err) {
    console.warn('[Vault Search] Gemini Nano failed, switching to fallback:', err);
    const fb = fallbackVaultSearch(items, userPrompt, now);
    return {
      ...fb,
      isFallback: true,
      fallbackReason: err.message || 'Model parse error',
      rawResponse: ''
    };
  }
}
