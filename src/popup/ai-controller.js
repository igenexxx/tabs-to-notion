/**
 * AI Port Messaging Controller & Live Status Ticker (Open Tabs + Saved Vault Search)
 */

import { escapeHtml } from '../utils/date-utils.js';
import { renderIcon } from './icons.js';
import {
  saveActiveAiState,
  clearActiveAiState,
  resolveEnginePresentation
} from './state-manager.js';
import { showInlineConfirmationCard, hideInlineConfirmationCard } from './confirm-card.js';
import { showSmartGroupPreviewCard, hideSmartGroupPreviewCard } from './smart-group-card.js';

const tickerMessages = [
  'Checking local ML runtime & scanning tab context...',
  'Counting domains, groups & idle durations...',
  'Routing intent with local FunctionGemma 270M...',
  'Classifying tab topics with ONNX transformer...',
  'Matching semantic topics & timestamps in Vault...',
  'Resolving exact tab IDs deterministically...',
  'Formatting analytical response & preparing preview...'
];

let tickerInterval = null;
let timerInterval = null;
let startTime = 0;
let currentTokenCount = 0;

export function setPipelineStep(stepNum, pipelineSteps) {
  pipelineSteps.forEach((stepEl, idx) => {
    if (!stepEl) return;
    const currentStep = idx + 1;
    if (currentStep < stepNum) stepEl.className = 'pipeline-step completed';
    else if (currentStep === stepNum) stepEl.className = 'pipeline-step active';
    else stepEl.className = 'pipeline-step';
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
      const label = currentTokenCount > 0
        ? `${elapsedSec}s | ${currentTokenCount} tokens`
        : `${elapsedSec}s`;
      aiLiveMetrics.innerHTML = `${renderIcon('schedule', 'md-icon--xs')}<span>${label}</span>`;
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
    mode = 'open',
    scopeOption,
    vaultSnapshotId = 'all',
    vaultWindowTarget = 'current',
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
      btnInlineConfirm,
      smartGroupCard,
      smartGroupBadge,
      smartGroupSummary,
      smartGroupsPreviewList,
      btnApplySmartGroups
    },
    callbacks: {
      showToast,
      refreshUI,
      onDiagnosticAction,
      onVaultAiResult
    }
  } = options;

  if (!userPrompt || !userPrompt.trim()) return;

  btnAiSend.disabled = true;
  hideInlineConfirmationCard(aiConfirmCard);
  hideSmartGroupPreviewCard(smartGroupCard);
  clearActiveAiState();

  if (aiStatusDot) aiStatusDot.className = 'status-dot pulse';
  if (aiLivePanel) aiLivePanel.classList.remove('hidden');
  if (aiOutputBox) aiOutputBox.classList.remove('hidden');
  if (aiOutputText) {
    aiOutputText.innerHTML = `<em>Preparing local AI request for: "${escapeHtml(userPrompt)}"...</em>`;
  }

  setPipelineStep(1, pipelineSteps);
  startStatusTicker(tickerText, aiLiveMetrics);

  const port = chrome.runtime.connect({ name: 'ai_stream' });

  if (mode === 'vault') {
    port.postMessage({
      type: 'START_VAULT_AI_COMMAND',
      prompt: userPrompt,
      snapshotId: vaultSnapshotId,
      windowTarget: vaultWindowTarget
    });
  } else {
    port.postMessage({
      type: 'START_AI_COMMAND',
      prompt: userPrompt,
      scope: scopeOption
    });
  }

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
        aiOutputText.innerHTML = `<span class="source-badge nano">${renderIcon('bot', 'md-icon--xs')}<span>Gemini Nano</span></span> <strong>Streaming:</strong><br/><code>${escapeHtml(msg.chunkText)}</code>`;
        aiOutputBox.scrollTop = aiOutputBox.scrollHeight;
      }
    } else if (msg.type === 'COMPLETE') {
      stopStatusTicker();
      setPipelineStep(4, pipelineSteps);
      btnAiSend.disabled = false;

      const isFallback = !!msg.isFallback;
      const uiMeta = resolveEnginePresentation(msg);

      if (aiStatusDot) aiStatusDot.className = uiMeta.statusClass;
      if (aiStatusBadge) aiStatusBadge.textContent = uiMeta.statusText;

      if (aiOutputText) {
        const noteHtml = isFallback && msg.fallbackReason
          ? `<br/><small style="color:var(--text-dim);font-size:10px;">Fallback note: ${escapeHtml(msg.fallbackReason)}</small>`
          : '';
        aiOutputText.innerHTML = `${uiMeta.badgeHtml} <strong>AI Result:</strong> ${escapeHtml(msg.explanation)}${noteHtml}`;
      }

      if (msg.isVaultResult) {
        if (onVaultAiResult) onVaultAiResult(msg);
        showToast(msg.actionSummary || `Matched ${(msg.matchedItemIds || []).length} saved tab(s)`);
        setTimeout(() => pipelineSteps.forEach((el) => el && el.classList.add('completed')), 300);
        port.disconnect();
        return;
      }

      if (msg.action === 'filter_stale' && onDiagnosticAction) onDiagnosticAction('stale');
      else if (msg.action === 'filter_heavy' && onDiagnosticAction) onDiagnosticAction('heavy');

      if (searchInput) {
        searchInput.value = msg.filterTerm || '';
      }

      if (msg.requiresSmartGroupConfirmation && msg.proposedGroups?.length > 0) {
        showSmartGroupPreviewCard(
          { proposedGroups: msg.proposedGroups, engine: msg.smartGroupEngine || 'onnx-wasm' },
          { smartGroupCard, smartGroupBadge, smartGroupSummary, smartGroupsPreviewList, btnApplySmartGroups }
        );
        showToast(`Previewing ${msg.proposedGroups.length} Smart Group(s)`);
      } else if (msg.requiresConfirmation && msg.targetTabs?.length > 0) {
        showInlineConfirmationCard(msg, {
          aiConfirmCard,
          confirmBadgeCount,
          confirmCardSummary,
          inlineDomainBreakdown,
          inlineTabsList,
          btnInlineConfirm
        });
        showToast(`Confirmation required for ${msg.targetTabs.length} tab(s)`);
      } else {
        showToast(msg.actionSummary || 'AI Action completed!');
      }

      saveActiveAiState({
        userPrompt,
        explanation: msg.explanation,
        isFallback,
        fallbackReason: msg.fallbackReason,
        engineSource: msg.engineSource,
        engineDevice: msg.engineDevice,
        requiresConfirmation: msg.requiresConfirmation,
        requiresSmartGroupConfirmation: msg.requiresSmartGroupConfirmation,
        proposedGroups: msg.proposedGroups,
        smartGroupEngine: msg.smartGroupEngine,
        targetTabs: msg.targetTabs,
        domainBreakdown: msg.domainBreakdown
      });

      setTimeout(() => pipelineSteps.forEach((el) => el && el.classList.add('completed')), 300);
      if (refreshUI) await refreshUI();
      port.disconnect();
    } else if (msg.type === 'ERROR') {
      stopStatusTicker();
      btnAiSend.disabled = false;
      if (aiStatusDot) aiStatusDot.className = 'status-dot error';
      if (aiOutputText) {
        aiOutputText.textContent = `AI Error: ${msg.error || 'Failed to process command'}`;
      }
      port.disconnect();
    }
  });

  port.onDisconnect.addListener(() => {
    stopStatusTicker();
    btnAiSend.disabled = false;
  });
}
