/**
 * AI Command Orchestrator (FunctionGemma WebGPU/WASM -> Gemini Nano -> Fallback Parser)
 */

import { extractDomain } from '../utils/domain-utils.js';
import { evaluateStaleStatus } from '../utils/tab-diagnostics.js';
import { getAllSavedItems, normalizeGroupMetadata } from '../utils/vault-storage.js';
import { getTabMetadataMap } from './tab-tracker.js';
import { checkPromptApiAvailability, runGeminiStreamingInference } from './gemini-engine.js';
import { fallbackIntentParser } from './fallback-parser.js';
import { enrichAiResultTabIds, executeAiActionInBackground } from './tab-executor.js';
import { probeTabsResources, getCachedResourceProfile } from './resource-probe.js';
import { restoreTabsBatch } from './tab-restorer.js';
import { searchVaultWithGemini } from './vault-search-engine.js';
import { routeCommandWithFunctionGemma } from './offscreen-ml-client.js';
import { resolveToolCallToAiResult } from './tool-action-resolver.js';
import { buildSmartGroupProposal } from './smart-grouper.js';

export async function getGroupsMap(queryOpts = {}) {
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
  return tabs.slice(0, 35).map((t) => {
    const meta = metaMap.get(t.id) || {};
    const createdMs = new Date(meta.createdAt || new Date(nowMs).toISOString()).getTime();
    const ageMinutes = Math.max(0, Math.round((nowMs - createdMs) / 60000));
    let ageStr = `${ageMinutes}m`;
    if (ageMinutes >= 1440) ageStr = `${(ageMinutes / 1440).toFixed(1)}d`;
    else if (ageMinutes >= 60) ageStr = `${(ageMinutes / 60).toFixed(1)}h`;

    const staleInfo = evaluateStaleStatus(t, meta, nowMs, 24);
    const resProfile = getCachedResourceProfile(t.id);
    const ramTag = resProfile?.jsHeapMb != null ? `, ram:${resProfile.jsHeapMb}MB` : (t.discarded ? ', sleeping' : '');
    const grp = (t.groupId != null && t.groupId !== -1) ? groupsMap.get(t.groupId) : null;
    const grpTag = grp ? ` [grp:${grp.title || grp.id}]` : '';
    const cleanTitle = (t.title || 'Untitled').slice(0, 42);
    return `#${t.id} [open:${ageStr}, ${staleInfo.idleLabel}${ramTag}] "${cleanTitle}" | ${extractDomain(t.url)}${grpTag}`;
  }).join('\n');
}

async function resolveOpenTabsIntent(userPrompt, tabs, metaMap, groupsMap, safePost) {
  let aiResult = null;
  let rawResponse = '';
  let isFallback = false;
  let fallbackReason = null;
  let engineSource = 'fallback';
  let engineDevice = 'js';

  // 1. Primary: Local FunctionGemma 270M in WebGPU/WASM Offscreen document
  try {
    safePost({
      type: 'STATUS',
      stage: 'INIT_MODEL',
      step: 2,
      message: 'Routing intent with local FunctionGemma 270M (WebGPU/WASM)...'
    });
    const fgRes = await routeCommandWithFunctionGemma(userPrompt);
    if (fgRes && fgRes.ok && fgRes.toolCall) {
      const resolved = resolveToolCallToAiResult(fgRes.toolCall, userPrompt, tabs, metaMap);
      if (resolved) {
        aiResult = resolved;
        rawResponse = fgRes.rawText || '';
        engineSource = 'functiongemma';
        engineDevice = fgRes.device || 'wasm';
        safePost({
          type: 'STATUS',
          stage: 'PROMPTING',
          step: 3,
          message: `FunctionGemma (${engineDevice.toUpperCase()}) called ${fgRes.toolCall.toolName}()`
        });
        return { aiResult, rawResponse, isFallback, fallbackReason, engineSource, engineDevice };
      }
    }
    fallbackReason = fgRes?.error || 'FunctionGemma returned unrecognized tool call';
  } catch (fgErr) {
    fallbackReason = fgErr?.message || 'Offscreen FunctionGemma unavailable';
  }

  // 2. Secondary: Chrome Built-In Gemini Nano
  const aiAvail = await checkPromptApiAvailability();
  if (aiAvail.isAvailable) {
    try {
      safePost({
        type: 'STATUS',
        stage: 'INIT_MODEL',
        step: 2,
        message: 'Falling back to Chrome Built-In Gemini Nano...'
      });
      const compactTabsList = buildCompactTabsContext(tabs, metaMap, groupsMap, Date.now());
      const result = await runGeminiStreamingInference(compactTabsList, userPrompt, safePost);
      aiResult = result.aiResult;
      rawResponse = result.rawResponse;
      engineSource = 'gemini-nano';
      engineDevice = 'chrome-builtin';
      fallbackReason = null;
      return { aiResult, rawResponse, isFallback, fallbackReason, engineSource, engineDevice };
    } catch (llmErr) {
      fallbackReason = `${fallbackReason ? `${fallbackReason}; ` : ''}${llmErr.message || 'Gemini Nano error'}`;
    }
  }

  // 3. Deterministic Bilingual Fallback Parser
  isFallback = true;
  safePost({
    type: 'STATUS',
    stage: 'FALLBACK',
    step: 3,
    message: 'Utilizing deterministic bilingual fallback parser...'
  });
  aiResult = await fallbackIntentParser(userPrompt, tabs);
  return { aiResult, rawResponse, isFallback, fallbackReason, engineSource, engineDevice };
}

export async function processVaultAiCommandStreaming(userPrompt, snapshotId, windowTarget, port) {
  const safePost = (payload) => {
    try { port.postMessage(payload); } catch {}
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
    const toRestore = items.filter((i) => idSet.has(i.itemId));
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
    engineSource: searchRes.engineSource || (searchRes.isFallback ? 'fallback' : 'onnx-embedder'),
    engineDevice: searchRes.engineDevice || 'wasm',
    rawLlmResponse: searchRes.rawResponse || '',
    actionSummary
  });
}

export async function processAiCommandStreaming(userPrompt, scopeOption, port) {
  const safePost = (payload) => {
    try { port.postMessage(payload); } catch {}
  };

  safePost({
    type: 'STATUS',
    stage: 'SCANNING_CONTEXT',
    step: 1,
    message: 'Scanning open tabs, groups & resource telemetry...'
  });

  const queryOpts = scopeOption === 'current' ? { currentWindow: true } : {};
  const [tabs, groupsMap] = await Promise.all([chrome.tabs.query(queryOpts), getGroupsMap(queryOpts)]);
  await probeTabsResources(tabs);
  const metaMap = await getTabMetadataMap(tabs);

  const outcome = await resolveOpenTabsIntent(userPrompt, tabs, metaMap, groupsMap, safePost);
  let aiResult = enrichAiResultTabIds(outcome.aiResult, userPrompt, tabs);

  let requiresConfirmation = false;
  let requiresSmartGroupConfirmation = false;
  let proposedGroups = [];
  let smartGroupEngine = null;
  let targetTabs = [];
  const domainBreakdown = {};
  let actionSummary = '';

  if (aiResult.action === 'group_smart') {
    safePost({
      type: 'STATUS',
      stage: 'PROMPTING',
      step: 3,
      message: 'Classifying tabs semantically with local ONNX transformer...'
    });
    const proposal = await buildSmartGroupProposal(tabs);
    requiresSmartGroupConfirmation = proposal.proposedGroups.length > 0;
    proposedGroups = proposal.proposedGroups;
    smartGroupEngine = proposal.engine;
    aiResult.explanation = proposedGroups.length > 0
      ? `Classified ${proposal.classifiedCount} tab(s) into ${proposedGroups.length} Smart Group(s) (${proposal.engine}).`
      : 'No groupable open tabs found (pinned and system tabs are skipped).';
  } else if (
    (aiResult.action === 'close_tabs' || aiResult.action === 'close_duplicates') &&
    aiResult.tabIds?.length > 0
  ) {
    requiresConfirmation = true;
    const tabSet = new Set(aiResult.tabIds);
    targetTabs = tabs.filter((t) => tabSet.has(t.id)).map((t) => {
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
    isFallback: outcome.isFallback,
    fallbackReason: outcome.fallbackReason,
    engineSource: outcome.engineSource,
    engineDevice: outcome.engineDevice,
    rawLlmResponse: outcome.rawResponse,
    requiresConfirmation,
    requiresSmartGroupConfirmation,
    proposedGroups,
    smartGroupEngine,
    targetTabs,
    domainBreakdown,
    actionSummary
  });
}

export async function processAiCommandInBackground(userPrompt, scopeOption) {
  const queryOpts = scopeOption === 'current' ? { currentWindow: true } : {};
  const [tabs, groupsMap] = await Promise.all([chrome.tabs.query(queryOpts), getGroupsMap(queryOpts)]);
  await probeTabsResources(tabs);
  const metaMap = await getTabMetadataMap(tabs);

  const outcome = await resolveOpenTabsIntent(userPrompt, tabs, metaMap, groupsMap, () => {});
  const aiResult = enrichAiResultTabIds(outcome.aiResult, userPrompt, tabs);
  const actionSummary = aiResult.action === 'group_smart'
    ? 'Smart grouping requires preview confirmation in popup.'
    : await executeAiActionInBackground(aiResult, tabs);
  return {
    action: aiResult.action,
    explanation: aiResult.explanation,
    filterTerm: aiResult.filterTerm || null,
    engineSource: outcome.engineSource,
    actionSummary
  };
}
