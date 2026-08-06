/**
 * AI Port Messaging Controller & Live Status Ticker
 */

import { escapeHtml } from '../utils/date-utils.js';
import { saveActiveAiState, clearActiveAiState } from './state-manager.js';
import { showInlineConfirmationCard, hideInlineConfirmationCard } from './confirm-card.js';

const tickerMessages = [
  'Checking AI status & scanning open tab context...',
  'Counting tab domains & calculating open durations...',
  'Asking local Gemini Nano model to analyze intent...',
  'Checking if model needs another cup of coffee...',
  'Searching for duplicate tabs across open windows...',
  'Grouping tabs into neat domain categories...',
  'Tokens streaming in real-time from Gemini Nano...',
  'Formatting analytical response & preparing action...',
  'Deciphering browser tab title hieroglyphs...',
  'Double-checking tab creation timestamps in storage...',
  'Running semantic classification on target query...',
  'Consulting extension service worker oracle...',
  'Optimizing layout preview for open tabs...',
  'Gemini Nano engine processing final tokens...',
  'Finalizing AI action and rendering stats...'
];

let tickerInterval = null;
let timerInterval = null;
let startTime = 0;
let currentTokenCount = 0;

export function setPipelineStep(stepNum, pipelineSteps) {
  pipelineSteps.forEach((stepEl, idx) => {
    if (!stepEl) return;
    const currentStep = idx + 1;
    if (currentStep < stepNum) {
      stepEl.className = 'pipeline-step completed';
    } else if (currentStep === stepNum) {
      stepEl.className = 'pipeline-step active';
    } else {
      stepEl.className = 'pipeline-step';
    }
  });
}

export function startStatusTicker(tickerText, aiLiveMetrics) {
  let msgIdx = 0;
  if (tickerText) tickerText.textContent = tickerMessages[0];

  if (tickerInterval) clearInterval(tickerInterval);
  tickerInterval = setInterval(() => {
    msgIdx = (msgIdx + 1) % tickerMessages.length;
    if (tickerText) {
      tickerText.style.opacity = '0';
      setTimeout(() => {
        tickerText.textContent = tickerMessages[msgIdx];
        tickerText.style.opacity = '1';
      }, 150);
    }
  }, 2400);

  startTime = Date.now();
  currentTokenCount = 0;
  if (timerInterval) clearInterval(timerInterval);
  timerInterval = setInterval(() => {
    const elapsedSec = ((Date.now() - startTime) / 1000).toFixed(1);
    if (aiLiveMetrics) {
      aiLiveMetrics.textContent = currentTokenCount > 0 
        ? `⏱️ ${elapsedSec}s | ${currentTokenCount} tokens` 
        : `⏱️ ${elapsedSec}s`;
    }
  }, 100);
}

export function stopStatusTicker() {
  if (tickerInterval) clearInterval(tickerInterval);
  if (timerInterval) clearInterval(timerInterval);
  tickerInterval = null;
  timerInterval = null;
}

export function processAiCommand(userPrompt, options) {
  const {
    scopeOption,
    elements: {
      btnAiSend,
      aiStatusDot,
      aiStatusBadge,
      aiLivePanel,
      aiOutputBox,
      aiOutputText,
      tickerText,
      aiLiveMetrics,
      pipelineSteps,
      searchInput,
      aiConfirmCard,
      confirmBadgeCount,
      confirmCardSummary,
      inlineDomainBreakdown,
      inlineTabsList,
      btnInlineConfirm
    },
    callbacks: {
      showToast,
      refreshUI
    }
  } = options;

  if (!userPrompt || !userPrompt.trim()) return;

  btnAiSend.disabled = true;
  hideInlineConfirmationCard(aiConfirmCard);
  clearActiveAiState();

  if (aiStatusDot) aiStatusDot.className = 'status-dot pulse';
  if (aiLivePanel) aiLivePanel.classList.remove('hidden');
  if (aiOutputBox) aiOutputBox.classList.remove('hidden');
  if (aiOutputText) {
    aiOutputText.innerHTML = `<em>✨ Preparing AI request for: "${escapeHtml(userPrompt)}"...</em>`;
  }

  setPipelineStep(1, pipelineSteps);
  startStatusTicker(tickerText, aiLiveMetrics);

  const port = chrome.runtime.connect({ name: 'ai_stream' });

  port.postMessage({
    type: 'START_AI_COMMAND',
    prompt: userPrompt,
    scope: scopeOption
  });

  port.onMessage.addListener(async (msg) => {
    if (msg.type === 'STATUS') {
      setPipelineStep(msg.step || 1, pipelineSteps);
      if (msg.stage === 'FALLBACK') {
        if (aiStatusDot) aiStatusDot.className = 'status-dot fallback';
        if (aiStatusBadge) aiStatusBadge.textContent = 'Fallback Mode';
      }
      if (tickerText && msg.message) {
        tickerText.textContent = msg.message;
      }
    } else if (msg.type === 'STREAM_CHUNK') {
      setPipelineStep(3, pipelineSteps);
      if (aiStatusDot) aiStatusDot.className = 'status-dot active-stream';
      currentTokenCount = Math.max(currentTokenCount + 1, Math.round(msg.rawLength / 4));
      if (aiOutputText) {
        aiOutputText.innerHTML = `<span class="source-badge nano">🤖 Gemini Nano</span> <strong>Streaming:</strong><br/><code>${escapeHtml(msg.chunkText)}</code>`;
        aiOutputBox.scrollTop = aiOutputBox.scrollHeight;
      }
    } else if (msg.type === 'COMPLETE') {
      stopStatusTicker();
      setPipelineStep(4, pipelineSteps);
      btnAiSend.disabled = false;

      const isFallback = !!msg.isFallback;
      console.log('[AI Controller] Stream COMPLETE:', msg);
      if (isFallback) {
        console.warn('[AI Controller] Fallback Triggered Reason:', msg.fallbackReason);
        console.warn('[AI Controller] Fallback Raw LLM Output:', msg.rawLlmResponse);
      }

      if (aiStatusDot) {
        aiStatusDot.className = isFallback ? 'status-dot fallback' : 'status-dot green';
      }
      if (aiStatusBadge) {
        aiStatusBadge.textContent = isFallback ? 'Fallback Engine Mode' : 'Gemini Nano Active';
      }

      if (aiOutputText) {
        const reasonTitle = msg.fallbackReason ? `Reason: ${escapeHtml(msg.fallbackReason)}` : 'Fallback Mode';
        const badgeHtml = isFallback
          ? `<span class="source-badge fallback" title="${reasonTitle}">⚡ Fallback Engine</span>`
          : `<span class="source-badge nano">🤖 Gemini Nano</span>`;
        aiOutputText.innerHTML = `${badgeHtml} <strong>AI Result:</strong> ${escapeHtml(msg.explanation)}${isFallback && msg.fallbackReason ? `<br/><small style="color:var(--text-dim);font-size:10px;">⚠️ ${escapeHtml(msg.fallbackReason)}</small>` : ''}`;
      }

      if (msg.filterTerm && searchInput) {
        searchInput.value = msg.filterTerm;
      } else if (!msg.filterTerm && searchInput) {
        searchInput.value = '';
      }

      if (msg.requiresConfirmation && msg.targetTabs && msg.targetTabs.length > 0) {
        showInlineConfirmationCard(msg, {
          aiConfirmCard,
          confirmBadgeCount,
          confirmCardSummary,
          inlineDomainBreakdown,
          inlineTabsList,
          btnInlineConfirm
        });
        showToast(`Confirmation required for ${msg.targetTabs.length} tab(s)`);
      } else if (msg.actionSummary) {
        showToast(msg.actionSummary);
      } else {
        showToast('AI Action completed!');
      }

      saveActiveAiState({
        userPrompt: userPrompt,
        explanation: msg.explanation,
        isFallback: isFallback,
        fallbackReason: msg.fallbackReason,
        requiresConfirmation: msg.requiresConfirmation,
        targetTabs: msg.targetTabs,
        domainBreakdown: msg.domainBreakdown
      });

      setTimeout(() => {
        pipelineSteps.forEach(el => el && el.classList.add('completed'));
      }, 300);

      if (refreshUI) await refreshUI();
      port.disconnect();
    } else if (msg.type === 'ERROR') {
      stopStatusTicker();
      btnAiSend.disabled = false;
      if (aiStatusDot) aiStatusDot.className = 'status-dot error';
      if (aiOutputText) {
        aiOutputText.textContent = `❌ AI Error: ${msg.error || 'Failed to process command'}`;
      }
      port.disconnect();
    }
  });

  port.onDisconnect.addListener(() => {
    stopStatusTicker();
    btnAiSend.disabled = false;
    if (chrome.runtime.lastError) {
      console.warn('AI Stream Port disconnected:', chrome.runtime.lastError.message);
    }
  });
}
