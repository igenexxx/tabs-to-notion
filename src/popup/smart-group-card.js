/**
 * Inline Smart Tab Groups Preview & Confirmation Card Controller (Material 3, Zero Emoji)
 */

import { escapeHtml } from '../utils/date-utils.js';
import { renderIcon } from './icons.js';
import { clearActiveAiState } from './state-manager.js';

let currentProposedGroups = [];

async function focusTabInBrowser(tabId) {
  try {
    const targetTab = await chrome.tabs.get(tabId);
    if (targetTab?.id) {
      await chrome.tabs.update(targetTab.id, { active: true });
      if (targetTab.windowId) {
        await chrome.windows.update(targetTab.windowId, { focused: true });
      }
    }
  } catch (err) {
    console.warn(`Failed to focus tab ${tabId}:`, err);
  }
}

function createGroupPreviewBlock(group) {
  const wrap = document.createElement('div');
  wrap.className = 'smart-group-block';

  const header = document.createElement('label');
  header.className = 'smart-group-block-header';
  header.innerHTML = `
    <span class="smart-group-left">
      <input type="checkbox" class="smart-group-checkbox" data-cat-id="${escapeHtml(group.categoryId)}" checked />
      <span class="group-pill color-${escapeHtml(group.color || 'grey')}">
        <span class="group-dot"></span>
        ${renderIcon(group.icon || 'folder', 'md-icon--xs')}
        <span>${escapeHtml(group.title)}</span>
      </span>
    </span>
    <span class="domain-tab-count">${group.tabs.length} tab(s)</span>
  `;

  const tabsList = document.createElement('div');
  tabsList.className = 'smart-group-tabs';
  for (const tab of group.tabs) {
    const row = document.createElement('div');
    row.className = 'close-tab-item';
    row.style.cursor = 'pointer';
    row.innerHTML = `
      <span class="close-tab-title" title="${escapeHtml(tab.title)}">${escapeHtml(tab.title)}</span>
      <span class="close-tab-domain" title="${escapeHtml(tab.url)}">${renderIcon('globe', 'md-icon--xs')}<span>${escapeHtml(tab.domain)}</span></span>
    `;
    row.addEventListener('click', () => focusTabInBrowser(tab.id));
    tabsList.appendChild(row);
  }

  wrap.appendChild(header);
  wrap.appendChild(tabsList);
  return wrap;
}

export function showSmartGroupPreviewCard(proposal, elements) {
  const {
    smartGroupCard,
    smartGroupBadge,
    smartGroupSummary,
    smartGroupsPreviewList,
    btnApplySmartGroups
  } = elements;

  const groups = proposal?.proposedGroups || [];
  currentProposedGroups = groups;
  if (!smartGroupCard) return;

  if (groups.length === 0) {
    hideSmartGroupPreviewCard(smartGroupCard);
    return;
  }

  const totalTabs = groups.reduce((acc, g) => acc + g.tabs.length, 0);
  if (smartGroupBadge) {
    smartGroupBadge.textContent = `${groups.length} groups · ${totalTabs} tabs`;
  }
  if (smartGroupSummary) {
    const engineLabel = proposal.engine ? ` (${proposal.engine})` : '';
    smartGroupSummary.textContent = `Review proposed semantic groups${engineLabel}. Uncheck any group to skip it.`;
  }

  if (smartGroupsPreviewList) {
    smartGroupsPreviewList.innerHTML = '';
    for (const group of groups) {
      smartGroupsPreviewList.appendChild(createGroupPreviewBlock(group));
    }
  }

  if (btnApplySmartGroups) {
    btnApplySmartGroups.textContent = `Apply ${groups.length} Smart Group(s)`;
    btnApplySmartGroups.disabled = false;
  }

  smartGroupCard.classList.remove('hidden');
}

export function hideSmartGroupPreviewCard(smartGroupCard) {
  if (smartGroupCard) {
    smartGroupCard.classList.add('hidden');
  }
  currentProposedGroups = [];
}

export function initSmartGroupHandlers(elements, callbacks) {
  const {
    btnCancelSmartGroups,
    btnApplySmartGroups,
    smartGroupCard,
    smartGroupsPreviewList
  } = elements;
  const { showToast, refreshUI } = callbacks;

  if (btnCancelSmartGroups) {
    btnCancelSmartGroups.addEventListener('click', async () => {
      hideSmartGroupPreviewCard(smartGroupCard);
      await clearActiveAiState();
      showToast('Smart grouping cancelled.');
    });
  }

  if (btnApplySmartGroups) {
    btnApplySmartGroups.addEventListener('click', async () => {
      const checkedIds = new Set();
      if (smartGroupsPreviewList) {
        const boxes = smartGroupsPreviewList.querySelectorAll('.smart-group-checkbox:checked');
        boxes.forEach((b) => checkedIds.add(b.getAttribute('data-cat-id')));
      }
      const selectedGroups = currentProposedGroups.filter((g) => checkedIds.has(g.categoryId));
      if (selectedGroups.length === 0) {
        showToast('Select at least one group to apply.');
        return;
      }

      btnApplySmartGroups.disabled = true;
      btnApplySmartGroups.textContent = 'Grouping...';

      try {
        const res = await chrome.runtime.sendMessage({
          action: 'APPLY_SMART_GROUPS',
          groups: selectedGroups
        });
        if (!res || !res.ok) {
          throw new Error(res?.error || 'Failed to apply Smart Groups');
        }
        showToast(`Created ${res.createdGroupsCount} Chrome group(s) for ${res.groupedTabsCount} tab(s)!`);
        hideSmartGroupPreviewCard(smartGroupCard);
        await clearActiveAiState();
        if (refreshUI) await refreshUI();
      } catch (err) {
        console.error('[SmartGroupCard] Apply failed:', err);
        showToast(err.message || 'Failed to apply Smart Groups');
        btnApplySmartGroups.disabled = false;
        btnApplySmartGroups.textContent = 'Apply Smart Groups';
      }
    });
  }
}
