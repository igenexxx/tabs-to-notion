/**
 * Background Service Worker for Tabs & Groups JSON Exporter
 * - Tracks tab creation and last update timestamps in chrome.storage.local.
 * - Handles Prompt API (Gemini Nano) and AI Tab Management in background service worker
 *   to avoid blocking the popup UI event loop.
 */

// Helper to get tab metadata storage key
const getStorageKey = (tabId) => `tab_meta_${tabId}`;

// Helper to extract clean domain hostname
function extractDomain(urlStr) {
  if (!urlStr) return 'unknown';
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol === 'chrome:' || parsed.protocol === 'chrome-extension:') {
      return 'System & Extensions';
    }
    if (parsed.protocol === 'file:') {
      return 'Local Files';
    }
    return parsed.hostname || 'other';
  } catch {
    return 'other';
  }
}

// Initialize timestamp tracking for all open tabs on extension install/update
chrome.runtime.onInstalled.addListener(async () => {
  try {
    const tabs = await chrome.tabs.query({});
    const now = new Date().toISOString();
    const storageData = {};

    for (const tab of tabs) {
      if (tab.id) {
        const key = getStorageKey(tab.id);
        const existing = await chrome.storage.local.get(key);
        if (!existing[key]) {
          storageData[key] = {
            createdAt: now,
            updatedAt: now
          };
        }
      }
    }

    if (Object.keys(storageData).length > 0) {
      await chrome.storage.local.set(storageData);
    }
  } catch (error) {
    console.error('Error initializing tab metadata storage:', error);
  }
});

// Track when a tab is created
chrome.tabs.onCreated.addListener(async (tab) => {
  if (!tab.id) return;
  try {
    const now = new Date().toISOString();
    const key = getStorageKey(tab.id);
    await chrome.storage.local.set({
      [key]: {
        createdAt: now,
        updatedAt: now
      }
    });
  } catch (error) {
    console.error(`Error saving metadata for created tab ${tab.id}:`, error);
  }
});

// Track when a tab is updated (e.g. navigation, title change, URL change)
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
  if (!changeInfo.url && !changeInfo.title && changeInfo.status !== 'complete') {
    return;
  }
  try {
    const now = new Date().toISOString();
    const key = getStorageKey(tabId);
    const result = await chrome.storage.local.get(key);
    const existing = result[key] || { createdAt: now };

    await chrome.storage.local.set({
      [key]: {
        createdAt: existing.createdAt || now,
        updatedAt: now
      }
    });
  } catch (error) {
    console.error(`Error updating metadata for tab ${tabId}:`, error);
  }
});

// Clean up storage when tab is closed
chrome.tabs.onRemoved.addListener(async (tabId) => {
  try {
    const key = getStorageKey(tabId);
    await chrome.storage.local.remove(key);
  } catch (error) {
    console.error(`Error removing metadata for closed tab ${tabId}:`, error);
  }
});

/* ========================================================================== */
/*                      BACKGROUND SERVICE WORKER AI ENGINE                  */
/* ========================================================================== */

// Check Prompt API availability in Service Worker context
async function checkPromptApiAvailability() {
  if (typeof globalThis.LanguageModel !== 'undefined') {
    try {
      const availability = await globalThis.LanguageModel.availability();
      if (availability !== 'unavailable') {
        return { isAvailable: true, statusText: 'Gemini Nano Active (Service Worker)' };
      }
    } catch (err) {
      console.warn('LanguageModel check error in Service Worker:', err);
    }
  }
  return { isAvailable: false, statusText: 'AI Engine Ready (Service Worker)' };
}

// Handle long-lived Port connection for real-time AI status & token streaming
chrome.runtime.onConnect.addListener((port) => {
  if (port.name === 'ai_stream') {
    port.onMessage.addListener(async (msg) => {
      if (msg.type === 'START_AI_COMMAND') {
        try {
          await processAiCommandStreaming(msg.prompt, msg.scope, port);
        } catch (err) {
          console.error('Service Worker AI Streaming error:', err);
          try {
            port.postMessage({ type: 'ERROR', error: err.message || 'Processing failed' });
          } catch {}
        }
      }
    });
  }
});

// Handle incoming one-shot messages from popup (legacy/fallback)
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'AI_CHECK_AVAILABILITY') {
    checkPromptApiAvailability().then(res => sendResponse(res));
    return true; // async channel open
  }

  if (message.type === 'AI_PROCESS_COMMAND') {
    (async () => {
      try {
        const result = await processAiCommandInBackground(message.prompt, message.scope);
        sendResponse({ success: true, ...result });
      } catch (err) {
        console.error('Service Worker AI error:', err);
        sendResponse({ success: false, error: err.message });
      }
    })();
    return true; // async channel open
  }
});

// Robust helper function to extract and parse JSON from LLM output
function extractAndParseJson(text) {
  if (!text || typeof text !== 'string') {
    throw new Error('Empty or non-string response received from LanguageModel');
  }

  const trimmed = text.trim();

  // 1. Try direct parse
  try {
    return JSON.parse(trimmed);
  } catch {}

  // 2. Try removing markdown codeblocks ```json ... ```
  const unwrapped = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(unwrapped);
  } catch {}

  // 3. Extract JSON object delimited by first '{' and last '}'
  const startIdx = trimmed.indexOf('{');
  const endIdx = trimmed.lastIndexOf('}');

  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const jsonSubstring = trimmed.slice(startIdx, endIdx + 1);
    try {
      return JSON.parse(jsonSubstring);
    } catch (err) {
      throw new Error(`Extracted JSON block parse failed: ${err.message} (Substring: "${jsonSubstring.slice(0, 100)}...")`);
    }
  }

  throw new Error(`No valid JSON object delimiters '{...}' found in output: "${trimmed.slice(0, 100)}..."`);
}

// Execute AI processing with real-time Port status updates and token streaming
async function processAiCommandStreaming(userPrompt, scopeOption, port) {
  const safePost = (payload) => {
    try {
      port.postMessage(payload);
    } catch (err) {
      console.warn('Port disconnected while sending status update:', err);
    }
  };

  // Stage 1: Context collection
  safePost({
    type: 'STATUS',
    stage: 'SCANNING_CONTEXT',
    step: 1,
    message: 'Scanning open tabs & workspace metadata...'
  });

  const isCurrentWindow = scopeOption === 'current';
  const queryOpts = isCurrentWindow ? { currentWindow: true } : {};
  const tabs = await chrome.tabs.query(queryOpts);

  let groupsMap = new Map();
  if (chrome.tabGroups && typeof chrome.tabGroups.query === 'function') {
    try {
      const groups = await chrome.tabGroups.query(queryOpts);
      for (const g of groups) groupsMap.set(g.id, g);
    } catch {}
  }

  const aiAvail = await checkPromptApiAvailability();
  let aiResult = null;
  let rawResponse = '';
  let isFallback = false;
  let fallbackReason = null;
  let rawLlmResponse = null;

  if (aiAvail.isAvailable) {
    try {
      // Stage 2: Initializing Gemini Nano session
      safePost({
        type: 'STATUS',
        stage: 'INIT_MODEL',
        step: 2,
        message: 'Initializing local Gemini Nano model session...'
      });

      // Fetch tab timestamp metadata and build token-efficient context list
      const allStorage = await chrome.storage.local.get(null);
      const nowMs = Date.now();

      const compactTabsList = tabs.slice(0, 35).map(t => {
        const meta = allStorage[`tab_meta_${t.id}`] || {};
        const createdIso = meta.createdAt || new Date().toISOString();
        const createdMs = new Date(createdIso).getTime();
        const ageMinutes = Math.max(0, Math.round((nowMs - createdMs) / (1000 * 60)));

        let ageStr = `${ageMinutes}m ago`;
        if (ageMinutes >= 1440) {
          ageStr = `${(ageMinutes / 1440).toFixed(1)}d ago`;
        } else if (ageMinutes >= 60) {
          ageStr = `${(ageMinutes / 60).toFixed(1)}h ago`;
        }

        const cleanTitle = (t.title || 'Untitled').slice(0, 45);
        const domain = extractDomain(t.url);
        return `#${t.id} [${ageStr}] "${cleanTitle}" | ${domain}`;
      }).join('\n');

      const systemPrompt = `You are a Chrome Tab Analytics & Management AI.
Open tabs context:
${compactTabsList}

Return ONLY raw JSON in this format:
{
  "action": "close_tabs" | "close_duplicates" | "group_by_domain" | "filter" | "pin_tabs" | "answer" | "summarize",
  "explanation": "Direct analytical answer or description of action taken",
  "filterTerm": null,
  "tabIds": []
}

Rules:
- When asked which tabs have been open the longest / oldest tabs / висят дольше всего, analyze the age (e.g. 3.2d ago) and list the top oldest tabs with titles and how long they've been open in 'explanation'.
- If user requests to close/remove tabs matching a domain or keyword, set action="close_tabs" and tabIds=[...].
- If user asks a question, set action="answer", provide direct concise answer in 'explanation', tabIds=[], and filterTerm=null.
- Output MUST be valid JSON starting with '{' and ending with '}'. Do NOT output plain text without JSON!`;

      const session = await globalThis.LanguageModel.create({
        initialPrompts: [{ role: 'system', content: systemPrompt }]
      });

      // Stage 3: Inference & Token Streaming
      safePost({
        type: 'STATUS',
        stage: 'PROMPTING',
        step: 3,
        message: 'Streaming response from Gemini Nano model...'
      });

      const promptText = `Action for: ${userPrompt}`;
      console.log('[Gemini Nano SW] Sending prompt:', promptText);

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
        } catch (streamErr) {
          console.warn('[Gemini Nano SW] promptStreaming generator error:', streamErr);
        }
      }

      // If promptStreaming yielded no JSON delimiters '{...}', retry with non-streaming session.prompt()
      if (!rawResponse || !rawResponse.includes('{')) {
        console.log('[Gemini Nano SW] Streaming returned truncated response. Retrying with session.prompt()...');
        rawResponse = await session.prompt(promptText);
        safePost({
          type: 'STREAM_CHUNK',
          chunkText: rawResponse,
          rawLength: rawResponse.length
        });
      }

      session.destroy();
      console.log('[Gemini Nano SW] Raw response received:', rawResponse);

      aiResult = extractAndParseJson(rawResponse);
      console.log('[Gemini Nano SW] Successfully parsed AI result:', aiResult);
    } catch (llmErr) {
      console.error('[Gemini Nano SW Failure] Model prompt or JSON parse error:', llmErr);
      console.error('[Gemini Nano SW Failure] Raw output was:', rawResponse);

      isFallback = true;
      fallbackReason = llmErr.message || 'JSON parse error';
      rawLlmResponse = rawResponse;

      safePost({
        type: 'STATUS',
        stage: 'FALLBACK',
        step: 3,
        message: `Fallback mode active: ${fallbackReason.slice(0, 50)}...`
      });
      aiResult = await fallbackIntentParser(userPrompt, tabs);
    }
  } else {
    isFallback = true;
    fallbackReason = 'LanguageModel Prompt API is unavailable in browser context';
    safePost({
      type: 'STATUS',
      stage: 'FALLBACK',
      step: 3,
      message: 'LanguageModel API unavailable, utilizing fallback intent engine...'
    });
    aiResult = await fallbackIntentParser(userPrompt, tabs);
  }

  // Programmatically enrich tabIds for duplicate tab closure and keyword tab closure
  aiResult = enrichAiResultTabIds(aiResult, userPrompt, tabs);

  // Check if action requires user confirmation (tab closure actions)
  let requiresConfirmation = false;
  let targetTabs = [];
  let domainBreakdown = {};
  let actionSummary = '';

  if ((aiResult.action === 'close_tabs' || aiResult.action === 'close_duplicates') && aiResult.tabIds && aiResult.tabIds.length > 0) {
    requiresConfirmation = true;
    const tabSet = new Set(aiResult.tabIds);
    targetTabs = tabs.filter(t => tabSet.has(t.id)).map(t => {
      const dom = extractDomain(t.url);
      domainBreakdown[dom] = (domainBreakdown[dom] || 0) + 1;
      return {
        id: t.id,
        title: t.title || 'Untitled',
        url: t.url || '',
        domain: dom
      };
    });

    safePost({
      type: 'STATUS',
      stage: 'CONFIRMATION_REQUIRED',
      step: 4,
      message: 'Tab closure requires user confirmation...'
    });
  } else {
    // Stage 4: Executing Tab Mutations
    safePost({
      type: 'STATUS',
      stage: 'EXECUTING_ACTION',
      step: 4,
      message: 'Executing tab operations & updating window layout...'
    });

    actionSummary = await executeAiActionInBackground(aiResult, tabs);
  }

  safePost({
    type: 'COMPLETE',
    success: true,
    action: aiResult.action,
    explanation: aiResult.explanation,
    filterTerm: aiResult.filterTerm || null,
    actionSummary,
    requiresConfirmation,
    targetTabs,
    domainBreakdown,
    isFallback,
    fallbackReason,
    rawLlmResponse,
    source: isFallback ? 'fallback_engine' : 'gemini_nano'
  });
}

// Execute AI processing in background Service Worker (Legacy wrapper)
async function processAiCommandInBackground(userPrompt, scopeOption) {
  const isCurrentWindow = scopeOption === 'current';
  const queryOpts = isCurrentWindow ? { currentWindow: true } : {};
  const tabs = await chrome.tabs.query(queryOpts);

  const aiAvail = await checkPromptApiAvailability();
  let aiResult = null;

  if (aiAvail.isAvailable) {
    try {
      const contextTabs = tabs.map(t => ({
        id: t.id,
        title: t.title,
        url: t.url,
        domain: extractDomain(t.url)
      }));

      const systemPrompt = `You are a Chrome Tab Analytics & Management AI running in a background service worker.
Open tabs context: ${JSON.stringify(contextTabs.slice(0, 45))}

You can answer analytical questions about open tabs OR perform tab management operations.
Return ONLY raw JSON in format:
{
  "action": "close_tabs" | "close_duplicates" | "group_by_domain" | "filter" | "pin_tabs" | "answer" | "summarize",
  "explanation": "Direct analytical answer or description of action taken",
  "filterTerm": null,
  "tabIds": []
}

Rules:
- If user requests to close/remove tabs matching a domain or keyword (e.g. "close tabs with gmail", "close youtube"), set action="close_tabs", populate "tabIds" with matching tab IDs, and set filterTerm=null.
- If user asks a question (e.g., "What is the most used domain?", "How many tabs?", "What domains are open?"), set action="answer", provide a direct concise answer in 'explanation', and set filterTerm=null.
- Do NOT set filterTerm unless the user explicitly requests to filter or search tabs preview list!`;

      const session = await globalThis.LanguageModel.create({
        initialPrompts: [{ role: 'system', content: systemPrompt }]
      });

      const rawResponse = await session.prompt(`Action for: ${userPrompt}`);
      session.destroy();

      aiResult = JSON.parse(rawResponse.trim().replace(/^```json/, '').replace(/```$/, ''));
    } catch (llmErr) {
      console.warn('LanguageModel prompt error in SW, falling back to intent parser:', llmErr);
      aiResult = await fallbackIntentParser(userPrompt, tabs);
    }
  } else {
    aiResult = await fallbackIntentParser(userPrompt, tabs);
  }

  aiResult = enrichAiResultTabIds(aiResult, userPrompt, tabs);
  const actionSummary = await executeAiActionInBackground(aiResult, tabs);
  return {
    action: aiResult.action,
    explanation: aiResult.explanation,
    filterTerm: aiResult.filterTerm || null,
    actionSummary
  };
}

// Programmatically enrich tabIds for duplicate tab closure and keyword tab closure
function enrichAiResultTabIds(aiResult, userPrompt, tabs) {
  if (!aiResult) return aiResult;

  const promptLower = (userPrompt || '').toLowerCase();
  const isDuplicateReq = aiResult.action === 'close_duplicates' || 
                         promptLower.includes('duplicat') || 
                         promptLower.includes('дублик') || 
                         promptLower.includes('повтор');

  if (isDuplicateReq) {
    aiResult.action = 'close_duplicates';
    const seenUrls = new Set();
    const duplicateIds = [];
    for (const t of tabs) {
      if (t.url && seenUrls.has(t.url)) {
        duplicateIds.push(t.id);
      } else if (t.url) {
        seenUrls.add(t.url);
      }
    }
    aiResult.tabIds = duplicateIds;
    if (duplicateIds.length === 0) {
      aiResult.explanation = 'No duplicate tabs were found across open windows.';
    } else {
      aiResult.explanation = `Found ${duplicateIds.length} duplicate tab(s) ready to close.`;
    }
    return aiResult;
  }

  if (aiResult.action === 'close_tabs' && (!aiResult.tabIds || aiResult.tabIds.length === 0)) {
    const term = promptLower
      .replace(/^(could you please |please |can you |would you |можешь |пожалуйста |закрой |закрыть |удали |удалить |убрать |delete |close |remove )+/gi, '')
      .replace(/(все|всех|всеми|табки|табок|вкладки|вкладок|tabs?|with|matching|about|on|for)+/gi, '')
      .trim();

    if (term) {
      const matchingTabs = tabs.filter(t => {
        const dom = extractDomain(t.url).toLowerCase();
        const title = (t.title || '').toLowerCase();
        const url = (t.url || '').toLowerCase();
        return dom.includes(term) || title.includes(term) || url.includes(term);
      });
      aiResult.tabIds = matchingTabs.map(t => t.id);
      if (aiResult.tabIds.length > 0) {
        aiResult.explanation = `Found ${aiResult.tabIds.length} tab(s) matching "${term}".`;
      }
    }
  }

  return aiResult;
}

// Intent parser fallback running in SW
async function fallbackIntentParser(userPrompt, tabs) {
  const promptLower = userPrompt.toLowerCase();

  // Oldest tabs / tabs open longest (e.g. "какие вкладки висят дольше всего", "oldest tabs", "open longest")
  if (promptLower.includes('дольше') || promptLower.includes('висят') || promptLower.includes('давние') || promptLower.includes('старые') || promptLower.includes('oldest') || promptLower.includes('longest')) {
    try {
      const allStorage = await chrome.storage.local.get(null);
      const nowMs = Date.now();
      const tabAges = tabs.map(t => {
        const meta = allStorage[`tab_meta_${t.id}`] || {};
        const createdIso = meta.createdAt || new Date().toISOString();
        const createdMs = new Date(createdIso).getTime();
        const ageMinutes = Math.max(0, Math.round((nowMs - createdMs) / (1000 * 60)));
        return {
          title: t.title || 'Untitled',
          domain: extractDomain(t.url),
          ageMinutes
        };
      });

      tabAges.sort((a, b) => b.ageMinutes - a.ageMinutes);
      const topOldest = tabAges.slice(0, 5);

      const itemsStr = topOldest.map((t, idx) => {
        let ageStr = `${t.ageMinutes}m`;
        if (t.ageMinutes >= 1440) ageStr = `${(t.ageMinutes / 1440).toFixed(1)}d`;
        else if (t.ageMinutes >= 60) ageStr = `${(t.ageMinutes / 60).toFixed(1)}h`;
        return `${idx + 1}. ${t.title.slice(0, 30)} (${t.domain}) - open ${ageStr}`;
      }).join(', ');

      return {
        action: 'answer',
        filterTerm: null,
        explanation: `Top open tabs (longest active): ${itemsStr}`
      };
    } catch (err) {
      console.warn('Failed to calculate tab age analytics:', err);
    }
  }

  // Tab grouping
  if ((promptLower.includes('group') || promptLower.includes('групп')) && (promptLower.includes('domain') || promptLower.includes('host') || promptLower.includes('домен'))) {
    return {
      action: 'group_by_domain',
      filterTerm: null,
      explanation: 'Grouped all open tabs by their domain name.'
    };
  }

  // Close specific tabs or duplicates (English + Russian)
  const isCloseCmd = promptLower.includes('close') || promptLower.includes('remove') || promptLower.includes('delete') ||
                     promptLower.includes('закр') || promptLower.includes('удал') || promptLower.includes('убер') || promptLower.includes('очист');

  if (isCloseCmd) {
    if (promptLower.includes('duplicate') || promptLower.includes('same') || promptLower.includes('дублик') || promptLower.includes('повтор')) {
      const seenUrls = new Set();
      const duplicateIds = [];
      for (const t of tabs) {
        if (seenUrls.has(t.url)) {
          duplicateIds.push(t.id);
        } else {
          seenUrls.add(t.url);
        }
      }
      return {
        action: 'close_duplicates',
        tabIds: duplicateIds,
        filterTerm: null,
        explanation: duplicateIds.length > 0 
          ? `Found and closed ${duplicateIds.length} duplicate tab(s).` 
          : 'No duplicate tabs were found.'
      };
    }

    // Extract match keyword (e.g. "close tabs with gmail", "можешь закрыть все табки gmail?")
    const matchTerm = promptLower
      .replace(/^(could you please |please |can you |would you |можешь |пожалуйста |закрой |закрыть |удали |убрать |delete |close |remove )+/gi, '')
      .replace(/(все|всех|всеми|табки|табок|вкладки|вкладок|tabs?|with|matching|about|on|for)+/gi, '')
      .trim();

    if (matchTerm) {
      const matchingTabs = tabs.filter(t => {
        const domain = extractDomain(t.url).toLowerCase();
        const title = (t.title || '').toLowerCase();
        const url = (t.url || '').toLowerCase();
        return domain.includes(matchTerm) || title.includes(matchTerm) || url.includes(matchTerm);
      });
      const matchingIds = matchingTabs.map(t => t.id);

      return {
        action: 'close_tabs',
        tabIds: matchingIds,
        filterTerm: null,
        explanation: matchingIds.length > 0
          ? `Closed ${matchingIds.length} tab(s) matching "${matchTerm}".`
          : `No open tabs found matching "${matchTerm}".`
      };
    }
  }

  // Domain analytics (e.g. "most used domain", "самый популярный домен")
  if (promptLower.includes('most used') || promptLower.includes('top domain') || promptLower.includes('popular') || promptLower.includes('самый') || promptLower.includes('частый') || promptLower.includes('популяр')) {
    const domainCounts = new Map();
    for (const t of tabs) {
      const d = extractDomain(t.url);
      domainCounts.set(d, (domainCounts.get(d) || 0) + 1);
    }

    let topDomain = 'none';
    let maxCount = 0;
    for (const [domain, count] of domainCounts.entries()) {
      if (count > maxCount) {
        maxCount = count;
        topDomain = domain;
      }
    }

    const pct = tabs.length > 0 ? Math.round((maxCount / tabs.length) * 100) : 0;
    return {
      action: 'answer',
      filterTerm: null,
      explanation: `The most used domain is "${topDomain}" with ${maxCount} open tab(s) (${pct}% of total tabs).`
    };
  }

  // Summary or count questions
  if (promptLower.includes('status') || promptLower.includes('summarize') || promptLower.includes('summary') || promptLower.includes('how many')) {
    const domainCounts = new Set(tabs.map(t => extractDomain(t.url))).size;
    return {
      action: 'answer',
      filterTerm: null,
      explanation: `Currently managing ${tabs.length} open tab(s) across ${domainCounts} unique domain(s).`
    };
  }

  // Explicit filter/search commands
  if (promptLower.startsWith('filter ') || promptLower.startsWith('search ') || promptLower.startsWith('find ')) {
    const term = promptLower.replace(/^(filter|search|find)\s*/, '').trim();
    return {
      action: 'filter',
      filterTerm: term,
      explanation: `Filtered preview for "${term}".`
    };
  }

  // General analytical answer fallback for any other questions
  const domainCounts = new Map();
  for (const t of tabs) {
    const d = extractDomain(t.url);
    domainCounts.set(d, (domainCounts.get(d) || 0) + 1);
  }
  let topDomain = 'none';
  let maxCount = 0;
  for (const [domain, count] of domainCounts.entries()) {
    if (count > maxCount) {
      maxCount = count;
      topDomain = domain;
    }
  }

  return {
    action: 'answer',
    filterTerm: null,
    explanation: `Analyzed ${tabs.length} open tab(s). Top domain is "${topDomain}" with ${maxCount} tab(s).`
  };
}

// Execute tab/group mutations in background service worker
async function executeAiActionInBackground(aiResult, tabs) {
  if (!aiResult) return '';

  switch (aiResult.action) {
    case 'group_by_domain': {
      const domainMap = new Map();
      for (const t of tabs) {
        const d = extractDomain(t.url);
        if (d === 'System & Extensions' || d === 'Local Files') continue;
        if (!domainMap.has(d)) domainMap.set(d, []);
        domainMap.get(d).push(t.id);
      }

      const colors = ['blue', 'purple', 'green', 'yellow', 'pink', 'cyan', 'orange'];
      let colorIdx = 0;
      let createdGroups = 0;

      for (const [domain, tIds] of domainMap.entries()) {
        if (tIds.length >= 2) {
          try {
            const groupId = await chrome.tabs.group({ tabIds: tIds });
            await chrome.tabGroups.update(groupId, {
              title: domain,
              color: colors[colorIdx % colors.length]
            });
            colorIdx++;
            createdGroups++;
          } catch (gErr) {
            console.warn('Background tab grouping error:', gErr);
          }
        }
      }
      return `Created ${createdGroups} domain groups`;
    }

    case 'close_tabs': {
      if (aiResult.tabIds && aiResult.tabIds.length > 0) {
        await chrome.tabs.remove(aiResult.tabIds);
        return `Closed ${aiResult.tabIds.length} tab(s)`;
      }
      return 'No matching tabs found to close';
    }

    case 'close_duplicates': {
      if (aiResult.tabIds && aiResult.tabIds.length > 0) {
        await chrome.tabs.remove(aiResult.tabIds);
        return `Closed ${aiResult.tabIds.length} tab(s)`;
      }
      return 'No duplicates found';
    }

    case 'pin_tabs': {
      if (aiResult.tabIds) {
        for (const tid of aiResult.tabIds) {
          await chrome.tabs.update(tid, { pinned: true });
        }
        return `Pinned ${aiResult.tabIds.length} tab(s)`;
      }
      return '';
    }

    default:
      return '';
  }
}
