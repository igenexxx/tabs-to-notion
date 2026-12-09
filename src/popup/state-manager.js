/**
 * Local Storage AI State Persistence Manager
 */

import { renderIcon } from './icons.js';

export async function saveActiveAiState(payload) {
  try {
    await chrome.storage.local.set({
      active_ai_state: {
        timestamp: Date.now(),
        ...payload
      }
    });
  } catch (err) {
    console.warn('Failed to save active AI state:', err);
  }
}

export async function clearActiveAiState() {
  try {
    await chrome.storage.local.remove('active_ai_state');
  } catch (err) {
    console.warn('Failed to clear active AI state:', err);
  }
}

export function resolveEnginePresentation(stateOrMsg) {
  const isFallback = !!stateOrMsg?.isFallback;
  const source = stateOrMsg?.engineSource || (isFallback ? 'fallback' : 'gemini-nano');
  const device = stateOrMsg?.engineDevice ? String(stateOrMsg.engineDevice).toUpperCase() : '';

  if (isFallback || source === 'fallback') {
    return {
      statusClass: 'status-dot fallback',
      statusText: 'Fallback Mode',
      badgeHtml: `<span class="source-badge fallback">${renderIcon('bolt', 'md-icon--xs')}<span>Fallback Engine</span></span>`
    };
  }
  if (source === 'functiongemma') {
    const devLabel = device === 'WEBGPU' ? 'WebGPU' : (device || 'WASM');
    return {
      statusClass: 'status-dot green',
      statusText: `FunctionGemma ${devLabel}`,
      badgeHtml: `<span class="source-badge functiongemma">${renderIcon('spark', 'md-icon--xs')}<span>FunctionGemma ${devLabel}</span></span>`
    };
  }
  if (source === 'onnx-embedder') {
    return {
      statusClass: 'status-dot green',
      statusText: 'ONNX Semantic',
      badgeHtml: `<span class="source-badge functiongemma">${renderIcon('spark', 'md-icon--xs')}<span>ONNX Semantic</span></span>`
    };
  }
  return {
    statusClass: 'status-dot green',
    statusText: 'Gemini Nano',
    badgeHtml: `<span class="source-badge nano">${renderIcon('bot', 'md-icon--xs')}<span>Gemini Nano</span></span>`
  };
}

export async function restoreActiveAiState(options) {
  const {
    aiPromptInput,
    aiOutputBox,
    aiOutputText,
    aiLivePanel,
    aiStatusDot,
    aiStatusBadge,
    setPipelineStep,
    stopStatusTicker,
    showInlineConfirmationCard,
    showSmartGroupPreviewCard,
    escapeHtml
  } = options;

  try {
    const res = await chrome.storage.local.get('active_ai_state');
    const state = res.active_ai_state;
    if (!state) return;

    if (Date.now() - state.timestamp > 30 * 60 * 1000) {
      await clearActiveAiState();
      return;
    }

    if (state.userPrompt && aiPromptInput) {
      aiPromptInput.value = state.userPrompt;
    }

    if (aiOutputBox) aiOutputBox.classList.remove('hidden');
    if (aiLivePanel) aiLivePanel.classList.remove('hidden');
    if (setPipelineStep) setPipelineStep(4);
    if (stopStatusTicker) stopStatusTicker();

    const uiMeta = resolveEnginePresentation(state);
    if (aiStatusDot) aiStatusDot.className = uiMeta.statusClass;
    if (aiStatusBadge) aiStatusBadge.textContent = uiMeta.statusText;

    if (aiOutputText && state.explanation) {
      aiOutputText.innerHTML = `${uiMeta.badgeHtml} <strong>AI Result:</strong> ${escapeHtml(state.explanation)}`;
    }

    if (state.requiresConfirmation && state.targetTabs?.length > 0 && showInlineConfirmationCard) {
      showInlineConfirmationCard(state);
    }

    if (state.requiresSmartGroupConfirmation && state.proposedGroups?.length > 0 && showSmartGroupPreviewCard) {
      showSmartGroupPreviewCard({
        proposedGroups: state.proposedGroups,
        engine: state.smartGroupEngine || 'onnx-wasm'
      });
    }
  } catch (err) {
    console.warn('Failed to restore active AI state:', err);
  }
}
