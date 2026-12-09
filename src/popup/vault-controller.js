/**
 * Saved Storage Vault Controller (Snapshots, Tab Groups View, Single & Batch Restore, Open-Tab Sync)
 */

import { formatDate, escapeHtml } from '../utils/date-utils.js';
import { normalizeTabUrl } from '../utils/tab-dedupe.js';
import { renderIcon } from './icons.js';
import {
  getAllSavedItems,
  deleteSnapshot,
  removeSavedItem
} from '../utils/vault-storage.js';

function matchesPresetDateFilter(item, preset, now = new Date()) {
  if (!preset || preset === 'all') return true;
  const nowMs = now.getTime();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

  let fromMs = 0;
  let toMs = Infinity;

  if (preset === 'today') {
    fromMs = startToday;
  } else if (preset === 'yesterday') {
    fromMs = startToday - 86400000;
    toMs = startToday - 1;
  } else if (preset === '7d') {
    fromMs = nowMs - 7 * 86400000;
  } else if (preset === '30d') {
    fromMs = nowMs - 30 * 86400000;
  }

  const timestamps = [item.savedAt, item.createdAt]
    .filter(Boolean)
    .map(ts => new Date(ts).getTime())
    .filter(ms => !Number.isNaN(ms));

  return timestamps.some(ms => ms >= fromMs && ms <= toMs);
}

export function createVaultController(elements, callbacks) {
  const {
    vaultCountPill,
    vaultSnapshotSelect,
    btnVaultDeleteSnap,
    vaultGroupBySelect,
    vaultDateFilter,
    vaultRestoreTarget,
    vaultSearchInput,
    btnVaultRestoreAll,
    btnVaultClearAi,
    totalTabsEl,
    totalDomainsEl,
    totalStaleEl,
    totalHeavyEl,
    domainCountBadge,
    domainsListEl,
    btnToggleAll
  } = elements;

  const { showToast, getOpenTabs, onTriggerImportFile } = callbacks;

  const state = {
    snapshots: [],
    allItems: [],
    visibleItems: [],
    selectedSnapshotId: 'all',
    groupBy: 'domain',
    dateFilter: 'all',
    searchText: '',
    aiMatchedIds: null,
    restoredSessionIds: new Set(),
    allExpanded: false
  };

  async function updateBadgeCountOnly() {
    try {
      const { items } = await getAllSavedItems('all');
      if (vaultCountPill) {
        vaultCountPill.textContent = items.length;
      }
    } catch {}
  }

  function populateSnapshotDropdown(snapshots) {
    if (!vaultSnapshotSelect) return;
    const prev = state.selectedSnapshotId;
    vaultSnapshotSelect.innerHTML = '<option value="all">All Saved Snapshots</option>';

    for (const snap of snapshots) {
      const opt = document.createElement('option');
      opt.value = snap.id;
      const grpNote = snap.totalGroups > 0 ? `, ${snap.totalGroups} grp` : '';
      opt.textContent = `${snap.name} (${snap.totalTabs} tabs${grpNote})`;
      vaultSnapshotSelect.appendChild(opt);
    }

    const exists = prev === 'all' || snapshots.some(s => s.id === prev);
    state.selectedSnapshotId = exists ? prev : 'all';
    vaultSnapshotSelect.value = state.selectedSnapshotId;

    if (btnVaultDeleteSnap) {
      btnVaultDeleteSnap.disabled = state.selectedSnapshotId === 'all';
      btnVaultDeleteSnap.style.opacity = state.selectedSnapshotId === 'all' ? '0.45' : '1';
    }
  }

  function createVaultTabRow(item, openTabByNormUrl, showDomainBadge, showGroupBadge) {
    const row = document.createElement('div');
    row.className = 'tab-item';

    const normUrl = normalizeTabUrl(item.url);
    const existingOpenTab = normUrl ? openTabByNormUrl.get(normUrl) : null;
    const wasRestored = state.restoredSessionIds.has(item.itemId);

    const pinIcon = item.pinned ? `<span title="Pinned" style="color:var(--md-sys-color-primary);display:inline-flex;">${renderIcon('pin', 'md-icon--xs')}</span>` : '';
    const openPillHtml = existingOpenTab
      ? `<span class="tab-open-pill" title="Already open in Chrome right now"><span class="status-dot green"></span><span>Open</span></span>`
      : '';

    const groupPillHtml = showGroupBadge && item.group ? `
      <span class="group-pill color-${escapeHtml(item.group.color)}" title="Saved Group: ${escapeHtml(item.group.title)}">
        <span class="group-dot"></span>
        ${escapeHtml(item.group.title)}
      </span>
    ` : '';

    const domainBadgeHtml = showDomainBadge ? `
      <span class="badge" style="font-size:9px;">${renderIcon('globe', 'md-icon--xs')}<span>${escapeHtml(item.domain)}</span></span>
    ` : '';

    const savedFormatted = formatDate(item.savedAt);
    const createdFormatted = formatDate(item.createdAt);

    const primaryBtnHtml = existingOpenTab
      ? `<button class="btn-mini-action switch-btn" data-act="switch" title="Already open! Click to switch (Alt+Click to open another copy)">${renderIcon('switch_tab', 'md-icon--xs')}<span>Switch</span></button>`
      : `<button class="btn-mini-action restore-btn" data-act="restore" title="Click to restore in background (keeps group) · Shift+Click to focus">${renderIcon(wasRestored ? 'check' : 'open_ext', 'md-icon--xs')}<span>${wasRestored ? 'Restored' : 'Restore'}</span></button>`;

    row.innerHTML = `
      <div class="tab-title-line">
        <span class="tab-title" title="${escapeHtml(item.title)}">${pinIcon}<span>${escapeHtml(item.title)}</span></span>
        <div style="display:flex;align-items:center;gap:4px;flex-shrink:0;">
          ${openPillHtml}
          ${domainBadgeHtml}
          ${groupPillHtml}
        </div>
      </div>
      <div class="tab-url" title="${escapeHtml(item.url)}">${escapeHtml(item.url)}</div>
      <div class="tab-meta-line">
        <span style="display:inline-flex;align-items:center;gap:4px;" title="Created: ${escapeHtml(createdFormatted)}">${renderIcon('vault', 'md-icon--xs')}<span>Saved: ${escapeHtml(savedFormatted)}</span></span>
        <div class="tab-row-actions">
          ${primaryBtnHtml}
          <button class="btn-mini-action danger" data-act="delete" title="Remove from saved snapshot">${renderIcon('close', 'md-icon--xs')}</button>
        </div>
      </div>
    `;

    const switchBtn = row.querySelector('[data-act="switch"]');
    if (switchBtn && existingOpenTab) {
      switchBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (e.altKey) {
          await triggerSingleRestore(item, e.shiftKey);
          return;
        }
        await chrome.runtime.sendMessage({
          action: 'SWITCH_TO_EXISTING_TAB',
          existingTabId: existingOpenTab.id,
          existingWindowId: existingOpenTab.windowId,
          closeDuplicate: false
        });
      });
    }

    const restoreBtn = row.querySelector('[data-act="restore"]');
    if (restoreBtn) {
      restoreBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await triggerSingleRestore(item, e.shiftKey);
      });
    }

    const delBtn = row.querySelector('[data-act="delete"]');
    if (delBtn) {
      delBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await removeSavedItem(item.snapshotId, item.itemId);
        showToast('Removed tab from saved storage.');
        await refreshVault(true);
      });
    }

    row.addEventListener('click', async (e) => {
      if (existingOpenTab && !e.altKey) {
        await chrome.runtime.sendMessage({
          action: 'SWITCH_TO_EXISTING_TAB',
          existingTabId: existingOpenTab.id,
          existingWindowId: existingOpenTab.windowId,
          closeDuplicate: false
        });
      } else {
        await triggerSingleRestore(item, e.shiftKey);
      }
    });

    return row;
  }

  async function triggerSingleRestore(item, focusImmediately = false) {
    const windowTarget = vaultRestoreTarget ? vaultRestoreTarget.value : 'current';
    const res = await chrome.runtime.sendMessage({
      action: 'RESTORE_SINGLE_TAB',
      item,
      options: {
        active: Boolean(focusImmediately),
        windowTarget,
        preserveGroup: true
      }
    });

    if (res && res.ok) {
      state.restoredSessionIds.add(item.itemId);
      const grpMsg = res.grouped && item.group ? ` (in group "${item.group.title}")` : '';
      showToast(`Restored "${(item.title || 'Tab').slice(0, 24)}"${grpMsg}!`);
      await refreshVault(true);
    } else {
      showToast(res?.reason || 'Cannot restore restricted URL');
    }
  }

  async function triggerBatchRestore(itemsToRestore) {
    if (!itemsToRestore || itemsToRestore.length === 0) {
      showToast('No saved tabs to restore.');
      return;
    }
    const windowTarget = vaultRestoreTarget ? vaultRestoreTarget.value : 'current';
    const res = await chrome.runtime.sendMessage({
      action: 'RESTORE_TABS_BATCH',
      items: itemsToRestore,
      options: {
        windowTarget,
        preserveGroups: true
      }
    });

    if (res && res.restoredCount > 0) {
      const grpSuffix = res.restoredGroupsCount > 0 ? ` & ${res.restoredGroupsCount} group(s)` : '';
      showToast(`Restored ${res.restoredCount} tab(s)${grpSuffix}!`);
      await refreshVault(true);
    } else {
      showToast('No restorable web URLs in selection.');
    }
  }

  async function refreshVault(isVaultActiveMode = false) {
    const allVault = await getAllSavedItems('all');
    state.snapshots = allVault.snapshots;
    if (vaultCountPill) {
      vaultCountPill.textContent = allVault.items.length;
    }

    if (!isVaultActiveMode) return;

    populateSnapshotDropdown(state.snapshots);

    const scopedItems = state.selectedSnapshotId === 'all'
      ? allVault.items
      : allVault.items.filter(i => i.snapshotId === state.selectedSnapshotId);

    state.allItems = scopedItems;

    const q = state.searchText.trim().toLowerCase();
    const filtered = scopedItems.filter(item => {
      if (state.aiMatchedIds !== null && !state.aiMatchedIds.has(item.itemId)) {
        return false;
      }
      if (!matchesPresetDateFilter(item, state.dateFilter)) {
        return false;
      }
      if (!q) return true;
      const hay = `${item.title || ''} ${item.url || ''} ${item.domain || ''} ${item.group?.title || ''} ${item.snapshotName || ''}`.toLowerCase();
      return hay.includes(q);
    });

    state.visibleItems = filtered;

    const uniqueDomains = new Set(filtered.map(i => i.domain));
    const uniqueGroups = new Set(filtered.filter(i => i.group).map(i => i.group.groupKey));

    if (totalTabsEl) totalTabsEl.textContent = filtered.length;
    if (totalDomainsEl) totalDomainsEl.textContent = uniqueDomains.size;
    if (totalStaleEl) totalStaleEl.textContent = uniqueGroups.size;
    if (totalHeavyEl) totalHeavyEl.textContent = state.snapshots.length;

    const isFiltered = state.aiMatchedIds !== null || Boolean(q) || state.dateFilter !== 'all';
    if (btnVaultRestoreAll) {
      btnVaultRestoreAll.innerHTML = isFiltered
        ? `${renderIcon('spark')}<span>Restore Matched (${filtered.length})</span>`
        : `${renderIcon('refresh')}<span>Restore All (${filtered.length})</span>`;
      btnVaultRestoreAll.disabled = filtered.length === 0;
    }
    if (btnVaultClearAi) {
      btnVaultClearAi.classList.toggle('hidden', state.aiMatchedIds === null);
    }

    // Build lookup of currently open Chrome tabs to show open/switch badge
    const openTabs = getOpenTabs ? await getOpenTabs() : [];
    const openTabByNormUrl = new Map();
    for (const t of openTabs) {
      const norm = normalizeTabUrl(t.url);
      if (norm && !openTabByNormUrl.has(norm)) {
        openTabByNormUrl.set(norm, t);
      }
    }

    domainsListEl.innerHTML = '';
    if (btnToggleAll) {
      btnToggleAll.textContent = state.allExpanded ? 'Collapse All' : 'Expand All';
    }

    if (filtered.length === 0) {
      domainCountBadge.textContent = '0 saved tabs';
      domainsListEl.innerHTML = state.snapshots.length === 0
        ? '<div class="empty-state">Chrome Storage Vault is empty.<br/>Switch to <strong>Open Tabs</strong> and click <strong>Save Vault</strong>!</div>'
        : '<div class="empty-state">No saved tabs match current search/date filter.</div>';
      return;
    }

    const shouldOpen = isFiltered || state.allExpanded;

    // Render grouped by Chrome Tab Group
    if (state.groupBy === 'group') {
      const groupBuckets = new Map();
      const ungrouped = [];

      for (const item of filtered) {
        if (item.group) {
          const gKey = `${item.snapshotId}:${item.group.groupKey}`;
          if (!groupBuckets.has(gKey)) {
            groupBuckets.set(gKey, { group: item.group, items: [] });
          }
          groupBuckets.get(gKey).items.push(item);
        } else {
          ungrouped.push(item);
        }
      }

      for (const { group, items } of groupBuckets.values()) {
        const card = document.createElement('div');
        card.className = `domain-card ${shouldOpen ? 'open' : ''}`;

        const collapsedNote = group.collapsed ? ' <span style="font-size:10px;color:var(--text-dim);">(collapsed)</span>' : '';
        const header = document.createElement('div');
        header.className = 'domain-header';
        header.innerHTML = `
          <div class="domain-title-group">
            <svg class="chevron-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
              <polyline points="9 18 15 12 9 6"></polyline>
            </svg>
            <span class="group-pill color-${escapeHtml(group.color)}">
              <span class="group-dot"></span>
              ${escapeHtml(group.title)}
            </span>
            ${collapsedNote}
          </div>
          <div class="domain-meta-badge">
            <button class="btn-mini-action restore-btn" data-act="restore-group" title="Restore entire '${escapeHtml(group.title)}' group">${renderIcon('refresh', 'md-icon--xs')}<span>Restore Group</span></button>
            <span class="domain-tab-count">${items.length}</span>
          </div>
        `;

        header.querySelector('[data-act="restore-group"]').addEventListener('click', async (e) => {
          e.stopPropagation();
          await triggerBatchRestore(items);
        });
        header.addEventListener('click', () => card.classList.toggle('open'));

        const container = document.createElement('div');
        container.className = 'tab-items-container';
        for (const item of items) {
          container.appendChild(createVaultTabRow(item, openTabByNormUrl, true, false));
        }

        card.appendChild(header);
        card.appendChild(container);
        domainsListEl.appendChild(card);
      }

      if (ungrouped.length > 0) {
        const card = document.createElement('div');
        card.className = `domain-card ${shouldOpen ? 'open' : ''}`;
        const header = document.createElement('div');
        header.className = 'domain-header';
        header.innerHTML = `
          <div class="domain-title-group">
            <svg class="chevron-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
              <polyline points="9 18 15 12 9 6"></polyline>
            </svg>
            ${renderIcon('tab', 'md-icon--xs')}<span>Ungrouped Saved Tabs</span>
          </div>
          <div class="domain-meta-badge">
            <span class="domain-tab-count">${ungrouped.length}</span>
          </div>
        `;
        header.addEventListener('click', () => card.classList.toggle('open'));

        const container = document.createElement('div');
        container.className = 'tab-items-container';
        for (const item of ungrouped) {
          container.appendChild(createVaultTabRow(item, openTabByNormUrl, true, false));
        }
        card.appendChild(header);
        card.appendChild(container);
        domainsListEl.appendChild(card);
      }

      domainCountBadge.textContent = `${groupBuckets.size} group(s) · ${filtered.length} tab(s)`;
      return;
    }

    // Default: Render grouped by Domain
    const byDomain = new Map();
    for (const item of filtered) {
      const dom = item.domain || 'other';
      if (!byDomain.has(dom)) byDomain.set(dom, []);
      byDomain.get(dom).push(item);
    }

    for (const [domain, items] of byDomain.entries()) {
      const card = document.createElement('div');
      card.className = `domain-card ${shouldOpen ? 'open' : ''}`;

      const header = document.createElement('div');
      header.className = 'domain-header';
      header.innerHTML = `
        <div class="domain-title-group">
          <svg class="chevron-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
            <polyline points="9 18 15 12 9 6"></polyline>
          </svg>
          ${renderIcon('globe', 'md-icon--xs')}<span>${escapeHtml(domain)}</span>
        </div>
        <div class="domain-meta-badge">
          <span class="domain-tab-count">${items.length} ${items.length === 1 ? 'tab' : 'tabs'}</span>
        </div>
      `;
      header.addEventListener('click', () => card.classList.toggle('open'));

      const container = document.createElement('div');
      container.className = 'tab-items-container';
      for (const item of items) {
        container.appendChild(createVaultTabRow(item, openTabByNormUrl, false, true));
      }

      card.appendChild(header);
      card.appendChild(container);
      domainsListEl.appendChild(card);
    }

    domainCountBadge.textContent = `${byDomain.size} domain(s) · ${filtered.length} tab(s)`;
  }

  // Event bindings
  if (vaultSnapshotSelect) {
    vaultSnapshotSelect.addEventListener('change', () => {
      state.selectedSnapshotId = vaultSnapshotSelect.value;
      state.aiMatchedIds = null;
      refreshVault(true);
    });
  }

  if (btnVaultDeleteSnap) {
    btnVaultDeleteSnap.addEventListener('click', async () => {
      if (state.selectedSnapshotId === 'all') return;
      await deleteSnapshot(state.selectedSnapshotId);
      state.selectedSnapshotId = 'all';
      state.aiMatchedIds = null;
      showToast('Deleted snapshot from Chrome Storage.');
      await refreshVault(true);
    });
  }

  if (vaultGroupBySelect) {
    vaultGroupBySelect.addEventListener('change', () => {
      state.groupBy = vaultGroupBySelect.value;
      refreshVault(true);
    });
  }

  if (vaultDateFilter) {
    vaultDateFilter.addEventListener('change', () => {
      state.dateFilter = vaultDateFilter.value;
      refreshVault(true);
    });
  }

  if (vaultSearchInput) {
    vaultSearchInput.addEventListener('input', () => {
      state.searchText = vaultSearchInput.value;
      refreshVault(true);
    });
  }

  if (btnVaultRestoreAll) {
    btnVaultRestoreAll.addEventListener('click', () => {
      triggerBatchRestore(state.visibleItems);
    });
  }

  if (btnVaultClearAi) {
    btnVaultClearAi.addEventListener('click', () => {
      state.aiMatchedIds = null;
      refreshVault(true);
    });
  }

  const btnVaultImport = document.getElementById('btn-vault-import');
  if (btnVaultImport && onTriggerImportFile) {
    btnVaultImport.addEventListener('click', onTriggerImportFile);
  }

  return {
    refreshVault,
    updateBadgeCountOnly,
    getSelectedSnapshotId: () => state.selectedSnapshotId,
    getWindowTarget: () => (vaultRestoreTarget ? vaultRestoreTarget.value : 'current'),
    setAiMatchedIds: (ids) => {
      state.aiMatchedIds = Array.isArray(ids) ? new Set(ids) : null;
      refreshVault(true);
    },
    clearAiFilter: () => {
      state.aiMatchedIds = null;
      state.searchText = '';
      if (vaultSearchInput) vaultSearchInput.value = '';
      refreshVault(true);
    },
    toggleExpandAll: () => {
      state.allExpanded = !state.allExpanded;
      refreshVault(true);
    }
  };
}
