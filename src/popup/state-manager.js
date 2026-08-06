/**
 * Local Storage AI State Persistence Manager
 */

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

    const isFallback = !!state.isFallback;
    if (aiStatusDot) {
      aiStatusDot.className = isFallback ? 'status-dot fallback' : 'status-dot green';
    }
    if (aiStatusBadge) {
      aiStatusBadge.textContent = isFallback ? 'Fallback Engine Mode' : 'Gemini Nano Active';
    }

    if (aiOutputText && state.explanation) {
      const badgeHtml = isFallback
        ? `<span class="source-badge fallback">⚡ Fallback Engine</span>`
        : `<span class="source-badge nano">🤖 Gemini Nano</span>`;
      aiOutputText.innerHTML = `${badgeHtml} <strong>AI Result:</strong> ${escapeHtml(state.explanation)}`;
    }

    if (state.requiresConfirmation && state.targetTabs && state.targetTabs.length > 0 && showInlineConfirmationCard) {
      showInlineConfirmationCard(state);
    }
  } catch (err) {
    console.warn('Failed to restore active AI state:', err);
  }
}
