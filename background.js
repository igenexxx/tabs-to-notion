/**
 * Background Service Worker Entry Point
 */

import { extractDomain } from './src/utils/domain-utils.js';
import { evaluateStaleStatus } from './src/utils/tab-diagnostics.js';
import { getAllSavedItems, saveSnapshotFromTabs, normalizeGroupMetadata } from './src/utils/vault-storage.js';
import { initTabTracker, getTabMetadataMap } from './src/background/tab-tracker.js';
import { checkPromptApiAvailability, runGeminiStreamingInference } from './src/background/gemini-engine.js';
import { fallbackIntentParser } from './src/background/fallback-parser.js';
import { enrichAiResultTabIds, executeAiActionInBackground } from './src/background/tab-executor.js';
import { probeTabsResources, discardTabsInBackground, getCachedResourceProfile } from './src/background/resource-probe.js';
import { restoreSingleTab, restoreTabsBatch } from './src/background/tab-restorer.js';
import { searchVaultWithGemini } from './src/background/vault-search-engine.js';
import {
  initDuplicateNavGuard,
  initOmniboxTabSearch,
  switchToExistingTab,
  markDuplicatePairDismissed
} from './src/background/duplicate-nav-guard.js';

// Initialize background listeners
initTabTracker();
initDuplicateNavGuard();
initOmniboxTabSearch();

async function getGroupsMap(queryOpts = {}) {
  const map = new Map();
  if (chrome.tabGroups && typeof chrome.tabGroups.query === 'function') {
    try {
      const groups = await chrome.tabGroups.query(queryOpts);
      for (const g of groups) {
        map.set(g.id, g);
      }
    } catch {}
  }
  return map;
}

function buildCompactTabsContext(tabs, metaMap, groupsMap, nowMs = Date.now()) {
  return tabs.slice(0, 35).map(t => {
    const meta = metaMap.get(t.id) || {};
    const createdIso = meta.createdAt || new Date(nowMs).toISOString();
    const createdMs = new Date(createdIso).getTime();
    const ageMinutes = Math.max(0, Math.round((nowMs - createdMs) / (1000 * 60)));

    let ageStr = `${ageMinutes}m`;
    if (ageMinutes >= 1440) {
      ageStr = `${(ageMinutes / 1440).toFixed(1)}d`;
    } else if (ageMinutes >= 60) {
      ageStr = `${(ageMinutes / 60).toFixed(1)}h`;
    }

    const staleInfo = evaluateStaleStatus(t, meta, nowMs, 24);
    const resProfile = getCachedResourceProfile(t.id);
    const ramTag = resProfile?.jsHeapMb != null ? `, ram:${resProfile.jsHeapMb}MB` : (t.discarded ? ', sleeping' : '');
    const grp = (t.groupId != null && t.groupId !== -1) ? groupsMap.get(t.groupId) : null;
    const grpTag = grp ? ` [grp:${grp.title || grp.id}]` : '';

    const cleanTitle = (t.title || 'Untitled').slice(0, 42);
    const domain = extractDomain(t.url);
    return `#${t.id} [open:${ageStr}, ${staleInfo.idleLabel}${ramTag}] "${cleanTitle}" | ${domain}${grpTag}`;
  }).join('\n');
}

// Listen for one-shot background messages
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (!request || !request.action) return false;

  if (request.action === 'PROCESS_AI_COMMAND') {
    processAiCommandInBackground(request.prompt, request.scope).then(sendResponse);
    return true;
  }

  if (request.action === 'PROBE_TABS_RESOURCES') {
    (async () => {
      const queryOpts = request.scope === 'current' ? { currentWindow: true } : {};
      const tabs = await chrome.tabs.query(queryOpts);
      const profiles = await probeTabsResources(tabs);
      sendResponse({ ok: true, profiles });
    })();
    return true;
  }

  if (request.action === 'DISCARD_TABS') {
    discardTabsInBackground(request.tabIds || []).then(res => sendResponse({ ok: true, ...res }));
    return true;
  }

  if (request.action === 'ARCHIVE_AND_CLOSE_TABS') {
    (async () => {
      try {
        const targetIdSet = new Set(request.tabIds || []);
        const allTabs = await chrome.tabs.query({});
        const targetTabs = allTabs.filter(t => targetIdSet.has(t.id));
        if (targetTabs.length === 0) {
          sendResponse({ ok: false, reason: 'No matching tabs to archive.' });
          return;
        }
        const [groupsMap, metaMap] = await Promise.all([
          getGroupsMap({}),
          getTabMetadataMap(targetTabs)
        ]);
        const snapshot = await saveSnapshotFromTabs(targetTabs, groupsMap, metaMap, {
          scope: 'archive',
          name: request.snapshotName || undefined
        });
        await chrome.tabs.remove(targetTabs.map(t => t.id));
        sendResponse({
          ok: true,
          archivedCount: targetTabs.length,
          snapshotId: snapshot.id,
          snapshotName: snapshot.name
        });
      } catch (err) {
        sendResponse({ ok: false, reason: err.message });
      }
    })();
    return true;
  }

  if (request.action === 'RESTORE_SINGLE_TAB') {
    restoreSingleTab(request.item, request.options || {}).then(sendResponse);
    return true;
  }

  if (request.action === 'RESTORE_TABS_BATCH') {
    restoreTabsBatch(request.items || [], request.options || {}).then(sendResponse);
    return true;
  }

  if (request.action === 'SWITCH_TO_EXISTING_TAB') {
    switchToExistingTab(request).then(sendResponse);
    return true;
  }

  if (request.action === 'DISMISS_DUPLICATE_BANNER') {
    markDuplicatePairDismissed(request.duplicateTabId, request.normUrl);
    sendResponse({ ok: true });
    return false;
  }

  return false;
});

// Port streaming connection handler for real-time token streaming
chrome.runtime.onConnect.addListener((port) => {
  if (port.name === 'ai_stream') {
    port.onMessage.addListener(async (msg) => {
      if (msg.type === 'START_AI_COMMAND') {
        await processAiCommandStreaming(msg.prompt, msg.scope, port);
      } else if (msg.type === 'START_VAULT_AI_COMMAND') {
        await processVaultAiCommandStreaming(msg.prompt, msg.snapshotId, msg.windowTarget, port);
      }
    });
  }
});

async function processVaultAiCommandStreaming(userPrompt, snapshotId, windowTarget, port) {
  const safePost = (payload) => {
    try {
      port.postMessage(payload);
    } catch {}
  };

  safePost({
    type: 'STATUS',
    stage: 'SCANNING_CONTEXT',
    step: 1,
    message: 'Loading saved snapshots & group metadata from Chrome Storage...'
  });

  const { items } = await getAllSavedItems(snapshotId || 'all');
  const searchRes = await searchVaultWithGemini(items, userPrompt, safePost);

  let actionSummary = '';
  if (searchRes.action === 'restore_vault' && searchRes.matchedItemIds.length > 0) {
    const idSet = new Set(searchRes.matchedItemIds);
    const toRestore = items.filter(i => idSet.has(i.itemId));
    const restoreStats = await restoreTabsBatch(toRestore, {
      windowTarget: windowTarget || 'current',
      preserveGroups: true
    });
    actionSummary = `Restored ${restoreStats.restoredCount} tab(s)` +
      (restoreStats.restoredGroupsCount > 0 ? ` in ${restoreStats.restoredGroupsCount} group(s)` : '') + '!';
  }

  safePost({
    type: 'COMPLETE',
    isVaultResult: true,
    action: searchRes.action,
    matchedItemIds: searchRes.matchedItemIds || [],
    explanation: searchRes.explanation,
    isFallback: searchRes.isFallback,
    fallbackReason: searchRes.fallbackReason,
    rawLlmResponse: searchRes.rawResponse || '',
    actionSummary
  });
}

async function processAiCommandStreaming(userPrompt, scopeOption, port) {
  const safePost = (payload) => {
    try {
      port.postMessage(payload);
    } catch (err) {
      console.warn('Port disconnected while sending status update:', err);
    }
  };

  safePost({
    type: 'STATUS',
    stage: 'SCANNING_CONTEXT',
    step: 1,
    message: 'Scanning open tabs, groups & resource telemetry...'
  });

  const isCurrentWindow = scopeOption === 'current';
  const queryOpts = isCurrentWindow ? { currentWindow: true } : {};
  const [tabs, groupsMap] = await Promise.all([
    chrome.tabs.query(queryOpts),
    getGroupsMap(queryOpts)
  ]);

  // Refresh lightweight telemetry cache so AI knows heavy tabs
  await probeTabsResources(tabs);
  const metaMap = await getTabMetadataMap(tabs);

  const aiAvail = await checkPromptApiAvailability();
  let aiResult = null;
  let rawResponse = '';
  let isFallback = false;
  let fallbackReason = null;

  if (aiAvail.isAvailable) {
    try {
      safePost({
        type: 'STATUS',
        stage: 'INIT_MODEL',
        step: 2,
        message: 'Initializing local Gemini Nano model session...'
      });

      const compactTabsList = buildCompactTabsContext(tabs, metaMap, groupsMap, Date.now());
      const result = await runGeminiStreamingInference(compactTabsList, userPrompt, safePost);
      aiResult = result.aiResult;
      rawResponse = result.rawResponse;
    } catch (llmErr) {
      console.error('[Gemini Nano SW Failure] Model prompt or JSON parse error:', llmErr);

      isFallback = true;
      fallbackReason = llmErr.message || 'JSON parse error';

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

  aiResult = enrichAiResultTabIds(aiResult, userPrompt, tabs);

  let requiresConfirmation = false;
  let targetTabs = [];
  let domainBreakdown = {};
  let actionSummary = '';

  if (
    (aiResult.action === 'close_tabs' || aiResult.action === 'close_duplicates') &&
    aiResult.tabIds &&
    aiResult.tabIds.length > 0
  ) {
    requiresConfirmation = true;
    const tabSet = new Set(aiResult.tabIds);
    targetTabs = tabs.filter(t => tabSet.has(t.id)).map(t => {
      const dom = extractDomain(t.url);
      domainBreakdown[dom] = (domainBreakdown[dom] || 0) + 1;
      const rawGrp = (t.groupId != null && t.groupId !== -1) ? groupsMap.get(t.groupId) : null;
      return {
        id: t.id,
        title: t.title || 'Untitled',
        url: t.url || '',
        domain: dom,
        pinned: Boolean(t.pinned),
        active: Boolean(t.active),
        group: rawGrp ? normalizeGroupMetadata(rawGrp, t.windowId) : null
      };
    });
  } else {
    actionSummary = await executeAiActionInBackground(aiResult, tabs);
  }

  safePost({
    type: 'COMPLETE',
    action: aiResult.action,
    explanation: aiResult.explanation,
    filterTerm: aiResult.filterTerm || null,
    tabIds: aiResult.tabIds || [],
    isFallback,
    fallbackReason,
    rawLlmResponse: rawResponse,
    requiresConfirmation,
    targetTabs,
    domainBreakdown,
    actionSummary
  });
}

async function processAiCommandInBackground(userPrompt, scopeOption) {
  const isCurrentWindow = scopeOption === 'current';
  const queryOpts = isCurrentWindow ? { currentWindow: true } : {};
  const [tabs, groupsMap] = await Promise.all([
    chrome.tabs.query(queryOpts),
    getGroupsMap(queryOpts)
  ]);

  await probeTabsResources(tabs);
  const metaMap = await getTabMetadataMap(tabs);

  const aiAvail = await checkPromptApiAvailability();
  let aiResult = null;

  if (aiAvail.isAvailable) {
    try {
      const compactTabsList = buildCompactTabsContext(tabs, metaMap, groupsMap, Date.now());
      const result = await runGeminiStreamingInference(compactTabsList, userPrompt, () => {});
      aiResult = result.aiResult;
    } catch {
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
