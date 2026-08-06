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

// Handle incoming messages from popup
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

// Execute AI processing in background Service Worker
async function processAiCommandInBackground(userPrompt, scopeOption) {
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

  if (aiAvail.isAvailable) {
    try {
      const contextTabs = tabs.map(t => ({
        id: t.id,
        title: t.title,
        url: t.url,
        domain: extractDomain(t.url)
      }));

      const systemPrompt = `You are a Chrome Tab Manager AI running in a background service worker.
Open tabs: ${JSON.stringify(contextTabs.slice(0, 35))}
Return ONLY raw JSON in format:
{
  "action": "group_by_domain" | "close_duplicates" | "filter" | "pin_tabs" | "summarize",
  "groupTitle": "Title",
  "filterTerm": "term",
  "tabIds": [1, 2],
  "explanation": "Human readable response"
}`;

      const session = await globalThis.LanguageModel.create({
        initialPrompts: [{ role: 'system', content: systemPrompt }]
      });

      const rawResponse = await session.prompt(`Action for: ${userPrompt}`);
      session.destroy();

      aiResult = JSON.parse(rawResponse.trim().replace(/^```json/, '').replace(/```$/, ''));
    } catch (llmErr) {
      console.warn('LanguageModel prompt error in SW, falling back to intent parser:', llmErr);
      aiResult = fallbackIntentParser(userPrompt, tabs);
    }
  } else {
    aiResult = fallbackIntentParser(userPrompt, tabs);
  }

  // Execute tab/group actions directly in background worker
  const actionSummary = await executeAiActionInBackground(aiResult, tabs);
  return {
    action: aiResult.action,
    explanation: aiResult.explanation,
    filterTerm: aiResult.filterTerm || null,
    actionSummary
  };
}

// Intent parser fallback running in SW
function fallbackIntentParser(userPrompt, tabs) {
  const promptLower = userPrompt.toLowerCase();

  if (promptLower.includes('group') && (promptLower.includes('domain') || promptLower.includes('host'))) {
    return {
      action: 'group_by_domain',
      explanation: 'Grouped all open tabs by their domain name.'
    };
  }

  if (promptLower.includes('close') && (promptLower.includes('duplicate') || promptLower.includes('same'))) {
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
      explanation: duplicateIds.length > 0 
        ? `Found and closed ${duplicateIds.length} duplicate tab(s).` 
        : 'No duplicate tabs were found.'
    };
  }

  if (promptLower.includes('status') || promptLower.includes('summarize') || promptLower.includes('summary')) {
    const domainsCount = new Set(tabs.map(t => extractDomain(t.url))).size;
    return {
      action: 'summarize',
      explanation: `Currently managing ${tabs.length} open tabs across ${domainsCount} unique domains in background worker.`
    };
  }

  if (promptLower.startsWith('filter') || promptLower.startsWith('search')) {
    const term = promptLower.replace(/^(filter|search)\s*/, '').trim();
    return {
      action: 'filter',
      filterTerm: term,
      explanation: `Filtered preview for "${term}".`
    };
  }

  return {
    action: 'filter',
    filterTerm: userPrompt.trim(),
    explanation: `Filtered preview for "${userPrompt.trim()}".`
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
