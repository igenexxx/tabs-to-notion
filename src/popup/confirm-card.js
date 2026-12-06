/**
 * Inline Confirmation Card Controller for Tab Closures
 */

import { escapeHtml } from '../utils/date-utils.js';
import { clearActiveAiState } from './state-manager.js';

let pendingCloseTabIds = [];

export function showInlineConfirmationCard(data, elements) {
  const {
    aiConfirmCard,
    confirmBadgeCount,
    confirmCardSummary,
    inlineDomainBreakdown,
    inlineTabsList,
    btnInlineConfirm
  } = elements;

  if (!data.targetTabs || data.targetTabs.length === 0) return;

  pendingCloseTabIds = data.targetTabs.map(t => t.id);

  if (confirmBadgeCount) {
    confirmBadgeCount.textContent = `${data.targetTabs.length} tab(s)`;
  }

  if (confirmCardSummary) {
    confirmCardSummary.textContent = data.explanation || `Found ${data.targetTabs.length} tab(s) to close. Review list below:`;
  }

  // Render Domain Analytics Breakdown
  if (inlineDomainBreakdown) {
    inlineDomainBreakdown.innerHTML = '';
    for (const [dom, count] of Object.entries(data.domainBreakdown || {})) {
      const chip = document.createElement('span');
      chip.className = 'domain-chip';
      chip.textContent = `${dom} (${count})`;
      inlineDomainBreakdown.appendChild(chip);
    }
  }

  // Render Preview Tab List (including Pinned, Active, and Tab Group badges)
  if (inlineTabsList) {
    inlineTabsList.innerHTML = '';
    for (const tab of data.targetTabs) {
      const item = document.createElement('div');
      item.className = 'close-tab-item';
      item.style.cursor = 'pointer';

      const statusFlags = [];
      if (tab.pinned) statusFlags.push('📌 Pinned');
      if (tab.active) statusFlags.push('🟢 Active');
      if (tab.group && tab.group.title) statusFlags.push(`🗂️ ${escapeHtml(tab.group.title)}`);

      const flagsHtml = statusFlags.length > 0
        ? ` <span style="color:var(--accent-purple);font-weight:600;">· ${statusFlags.join(' · ')}</span>`
        : '';

      item.innerHTML = `
        <span class="close-tab-title" title="${escapeHtml(tab.title)}">${escapeHtml(tab.title)}</span>
        <span class="close-tab-domain" title="${escapeHtml(tab.url)}">🌐 ${escapeHtml(tab.domain)}${flagsHtml}</span>
      `;
      item.addEventListener('click', async () => {
        try {
          const targetTab = await chrome.tabs.get(tab.id);
          if (targetTab && targetTab.id) {
            await chrome.tabs.update(targetTab.id, { active: true });
            if (targetTab.windowId) {
              await chrome.windows.update(targetTab.windowId, { focused: true });
            }
          }
        } catch (err) {
          console.warn(`Failed to activate tab ${tab.id}:`, err);
        }
      });
      inlineTabsList.appendChild(item);
    }
  }

  if (btnInlineConfirm) {
    btnInlineConfirm.textContent = `Confirm & Close ${data.targetTabs.length} Tab(s)`;
  }

  if (aiConfirmCard) {
    aiConfirmCard.classList.remove('hidden');
  }
}

export function hideInlineConfirmationCard(aiConfirmCard) {
  if (aiConfirmCard) {
    aiConfirmCard.classList.add('hidden');
  }
  pendingCloseTabIds = [];
}

export function initConfirmCardHandlers(elements, callbacks) {
  const { btnInlineCancel, btnInlineConfirm, aiConfirmCard } = elements;
  const { showToast, refreshUI } = callbacks;

  if (btnInlineCancel) {
    btnInlineCancel.addEventListener('click', () => {
      hideInlineConfirmationCard(aiConfirmCard);
      clearActiveAiState();
      showToast('Tab closure cancelled.');
    });
  }

  if (btnInlineConfirm) {
    btnInlineConfirm.addEventListener('click', async () => {
      if (pendingCloseTabIds.length > 0) {
        btnInlineConfirm.disabled = true;
        btnInlineConfirm.textContent = 'Closing...';

        try {
          const closedCount = pendingCloseTabIds.length;
          await chrome.tabs.remove(pendingCloseTabIds);
          showToast(`Closed ${closedCount} tab(s)!`);
          hideInlineConfirmationCard(aiConfirmCard);
          await clearActiveAiState();
          if (refreshUI) await refreshUI();
        } catch (err) {
          console.error('Failed to close tabs:', err);
          showToast('Failed to close tabs');
        } finally {
          btnInlineConfirm.disabled = false;
        }
      }
    });
  }
}
