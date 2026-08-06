/**
 * Background Service Worker Entry Point
 */

import { extractDomain } from './src/utils/domain-utils.js';
import { initTabTracker } from './src/background/tab-tracker.js';
import { checkPromptApiAvailability, runGeminiStreamingInference } from './src/background/gemini-engine.js';
import { fallbackIntentParser } from './src/background/fallback-parser.js';
import { enrichAiResultTabIds, executeAiActionInBackground } from './src/background/tab-executor.js';

// Initialize tab metadata storage tracking
initTabTracker();

// Listen for one-shot background messages
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'PROCESS_AI_COMMAND') {
    processAiCommandInBackground(request.prompt, request.scope).then(result => {
      sendResponse(result);
    });
    return true;
  }
});

// Port streaming connection handler for real-time token streaming
chrome.runtime.onConnect.addListener((port) => {
  if (port.name === 'ai_stream') {
    port.onMessage.addListener(async (msg) => {
      if (msg.type === 'START_AI_COMMAND') {
        await processAiCommandStreaming(msg.prompt, msg.scope, port);
      }
    });
  }
});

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
  const tabs = await chrome.tabs.query(queryOpts);

  const aiAvail = await checkPromptApiAvailability();
  let aiResult = null;

  if (aiAvail.isAvailable) {
    try {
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

      const result = await runGeminiStreamingInference(compactTabsList, userPrompt, () => {});
      aiResult = result.aiResult;
    } catch (llmErr) {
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
