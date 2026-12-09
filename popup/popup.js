/**
 * Popup Script Orchestrator / Entry Point
 */

import { renderIcon } from '../src/popup/icons.js';
import { computeTabAge, escapeHtml } from '../src/utils/date-utils.js';
import { evaluateStaleStatus, evaluateResourceWeight } from '../src/utils/tab-diagnostics.js';
import {
  buildExportDataFromRawTabs,
  saveSnapshotFromExportData,
  createSnapshotRecordFromExportData
} from '../src/utils/vault-storage.js';
import { getTabMetadataMap } from '../src/background/tab-tracker.js';
import { DUPLICATE_GUARD_STORAGE_KEY, isDuplicateGuardEnabled } from '../src/background/duplicate-nav-guard.js';
import { renderUI } from '../src/popup/ui-renderer.js';
import { restoreActiveAiState, clearActiveAiState } from '../src/popup/state-manager.js';
import {
  initConfirmCardHandlers,
  showInlineConfirmationCard,
  hideInlineConfirmationCard
} from '../src/popup/confirm-card.js';
import { initWindowPopoutHandler } from '../src/popup/window-popout.js';
import { setPipelineStep, stopStatusTicker, processAiCommand } from '../src/popup/ai-controller.js';
import {
  showSmartGroupPreviewCard,
  hideSmartGroupPreviewCard,
  initSmartGroupHandlers
} from '../src/popup/smart-group-card.js';
import { initModelManagerPanel } from '../src/popup/model-manager-panel.js';
import { createVaultController } from '../src/popup/vault-controller.js';

document.addEventListener('DOMContentLoaded', () => {
  const btnDupGuardToggle = document.getElementById('btn-dup-guard-toggle');
  const dupGuardLabel = document.getElementById('dup-guard-label');
  const btnPopoutWindow = document.getElementById('btn-popout-window');
  const tabModeOpen = document.getElementById('tab-mode-open');
  const tabModeVault = document.getElementById('tab-mode-vault');
  const openCountPill = document.getElementById('open-count-pill');
  const vaultCountPill = document.getElementById('vault-count-pill');

  const statCardTabs = document.getElementById('stat-card-tabs');
  const statCardStale = document.getElementById('stat-card-stale');
  const statCardHeavy = document.getElementById('stat-card-heavy');
  const totalTabsEl = document.getElementById('total-tabs');
  const totalDomainsEl = document.getElementById('total-domains');
  const totalStaleEl = document.getElementById('total-stale');
  const totalHeavyEl = document.getElementById('total-heavy');
  const labelTotalTabs = document.getElementById('label-total-tabs');
  const labelTotalDomains = document.getElementById('label-total-domains');
  const labelTotalStale = document.getElementById('label-total-stale');
  const labelTotalHeavy = document.getElementById('label-total-heavy');

  const openModePanel = document.getElementById('open-mode-panel');
  const vaultModePanel = document.getElementById('vault-mode-panel');
  const aiChipsOpen = document.getElementById('ai-chips-open');
  const aiChipsVault = document.getElementById('ai-chips-vault');
  const aiSectionTitle = document.getElementById('ai-section-title');
  const previewTitleText = document.getElementById('preview-title-text');

  const diagActionBar = document.getElementById('diag-action-bar');
  const diagFilterLabel = document.getElementById('diag-filter-label');
  const staleThresholdWrap = document.getElementById('stale-threshold-wrap');
  const staleThresholdSelect = document.getElementById('stale-threshold-select');
  const btnDiagClear = document.getElementById('btn-diag-clear');
  const btnDiagDiscard = document.getElementById('btn-diag-discard');
  const btnDiagArchive = document.getElementById('btn-diag-archive');
  const btnDiagClose = document.getElementById('btn-diag-close');

  const scopeSelect = document.getElementById('scope-select');
  const sortSelect = document.getElementById('sort-select');
  const searchInput = document.getElementById('search-input');
  const btnSaveVault = document.getElementById('btn-save-vault');
  const btnDownload = document.getElementById('btn-download');
  const btnCopy = document.getElementById('btn-copy');
  const btnRestoreTrigger = document.getElementById('btn-restore-trigger');
  const fileInput = document.getElementById('file-input');

  const domainsListEl = document.getElementById('domains-list');
  const domainCountBadge = document.getElementById('domain-count-badge');
  const btnToggleAll = document.getElementById('btn-toggle-all');
  const toastEl = document.getElementById('toast');
  const toastMessageEl = document.getElementById('toast-message');

  const btnAiSend = document.getElementById('btn-ai-send');
  const aiPromptInput = document.getElementById('ai-prompt-input');
  const aiLivePanel = document.getElementById('ai-live-panel');
  const aiOutputBox = document.getElementById('ai-output-box');
  const aiOutputText = document.getElementById('ai-output-text');
  const aiStatusDot = document.getElementById('ai-status-dot');
  const aiStatusBadge = document.getElementById('ai-status-badge');
  const tickerText = document.getElementById('ticker-text');
  const aiLiveMetrics = document.getElementById('ai-live-metrics');
  const pipelineSteps = [
    document.getElementById('step-1'),
    document.getElementById('step-2'),
    document.getElementById('step-3'),
    document.getElementById('step-4')
  ];

  const aiConfirmCard = document.getElementById('ai-confirm-card');
  const confirmBadgeCount = document.getElementById('confirm-badge-count');
  const confirmCardSummary = document.getElementById('confirm-card-summary');
  const inlineDomainBreakdown = document.getElementById('inline-domain-breakdown');
  const inlineTabsList = document.getElementById('inline-tabs-list');
  const btnInlineConfirm = document.getElementById('btn-inline-confirm');
  const btnInlineCancel = document.getElementById('btn-inline-cancel');
  const smartGroupCard = document.getElementById('smart-group-card');
  const smartGroupBadge = document.getElementById('smart-group-badge');
  const smartGroupSummary = document.getElementById('smart-group-summary');
  const smartGroupsPreviewList = document.getElementById('smart-groups-preview-list');
  const btnApplySmartGroups = document.getElementById('btn-apply-smart-groups');
  const btnCancelSmartGroups = document.getElementById('btn-cancel-smart-groups');
  const btnSmartGroupQuick = document.getElementById('btn-smart-group-quick');

  // Import JSON Modal elements
  const restoreModal = document.getElementById('restore-modal');
  const modalClose = document.getElementById('modal-close');
  const modalSummary = document.getElementById('modal-summary');
  const importActionMode = document.getElementById('import-action-mode');
  const restoreWindowTarget = document.getElementById('restore-window-target');
  const btnCancelRestore = document.getElementById('btn-cancel-restore');
  const btnConfirmRestore = document.getElementById('btn-confirm-restore');

  let activeMode = 'open'; // 'open' | 'vault'
  let diagFilter = 'all';  // 'all' | 'stale' | 'heavy'
  let currentExportData = null;
  let rawTabs = [];
  let rawGroupsMap = new Map();
  let rawTimestampsMap = new Map();
  let resourceProfilesByTabId = {};
  let visibleFilteredOpenTabs = [];
  let allExpanded = false;
  let pendingImportedJson = null;

  function showToast(msg) {
    toastMessageEl.textContent = msg;
    toastEl.classList.remove('hidden');
    setTimeout(() => {
      toastEl.classList.add('hidden');
    }, 2400);
  }

  // Vault Controller initialization
  const vaultController = createVaultController(
    {
      vaultCountPill,
      vaultSnapshotSelect: document.getElementById('vault-snapshot-select'),
      btnVaultDeleteSnap: document.getElementById('btn-vault-delete-snap'),
      vaultGroupBySelect: document.getElementById('vault-group-by'),
      vaultDateFilter: document.getElementById('vault-date-filter'),
      vaultRestoreTarget: document.getElementById('vault-restore-target'),
      vaultSearchInput: document.getElementById('vault-search-input'),
      btnVaultRestoreAll: document.getElementById('btn-vault-restore-all'),
      btnVaultClearAi: document.getElementById('btn-vault-clear-ai'),
      totalTabsEl,
      totalDomainsEl,
      totalStaleEl,
      totalHeavyEl,
      domainCountBadge,
      domainsListEl,
      btnToggleAll
    },
    {
      showToast,
      getOpenTabs: () => chrome.tabs.query({}),
      onTriggerImportFile: () => fileInput && fileInput.click()
    }
  );

  // Duplicate Navigation Guard toggle initialization
  async function syncDupGuardButton() {
    if (!btnDupGuardToggle) return;
    const enabled = await isDuplicateGuardEnabled();
    btnDupGuardToggle.classList.toggle('active', enabled);
    if (dupGuardLabel) {
      dupGuardLabel.textContent = enabled ? 'Guard: ON' : 'Guard: OFF';
    }
  }
  syncDupGuardButton();

  if (btnDupGuardToggle) {
    btnDupGuardToggle.addEventListener('click', async () => {
      const current = await isDuplicateGuardEnabled();
      const next = !current;
      await chrome.storage.local.set({ [DUPLICATE_GUARD_STORAGE_KEY]: next });
      await syncDupGuardButton();
      showToast(next ? 'Duplicate URL Guard enabled!' : 'Duplicate URL Guard paused.');
    });
  }

  function enrichExportDataDiagnostics() {
    if (!currentExportData) return;
    const nowMs = Date.now();
    const thresholdHours = staleThresholdSelect ? parseInt(staleThresholdSelect.value, 10) || 24 : 24;

    for (const domainTabs of Object.values(currentExportData.domains)) {
      for (const tabEntry of domainTabs) {
        const meta = rawTimestampsMap.get(tabEntry.id) || {};
        const ageInfo = computeTabAge(tabEntry.createdAt);
        const rawTab = rawTabs.find(t => t.id === tabEntry.id) || tabEntry;
        const staleInfo = evaluateStaleStatus(rawTab, meta, nowMs, thresholdHours);
        const resProfile = resourceProfilesByTabId[tabEntry.id] || evaluateResourceWeight(null, rawTab);

        tabEntry.ageMs = ageInfo.ageMs;
        tabEntry.ageMinutes = ageInfo.ageMinutes;
        tabEntry.openedAgo = ageInfo.ageStr;
        tabEntry.isStale = staleInfo.isStale;
        tabEntry.idleMs = staleInfo.idleMs;
        tabEntry.idleLabel = staleInfo.idleLabel;
        tabEntry.resource = resProfile;
      }
    }
  }

  async function fetchTabExportData() {
    const isCurrentWindow = scopeSelect.value === 'current';
    const queryOpts = isCurrentWindow ? { currentWindow: true } : {};
    rawTabs = await chrome.tabs.query(queryOpts);
    if (openCountPill) openCountPill.textContent = rawTabs.length;

    rawGroupsMap.clear();
    if (chrome.tabGroups && typeof chrome.tabGroups.query === 'function') {
      try {
        const groups = await chrome.tabGroups.query(queryOpts);
        for (const g of groups) {
          rawGroupsMap.set(g.id, g);
        }
      } catch {}
    }

    rawTimestampsMap = await getTabMetadataMap(rawTabs);
    currentExportData = buildExportDataFromRawTabs(rawTabs, rawGroupsMap, rawTimestampsMap);
    enrichExportDataDiagnostics();
    return currentExportData;
  }

  function syncDiagnosticBarUI() {
    if (activeMode !== 'open') return;
    statCardStale?.classList.toggle('active-filter', diagFilter === 'stale');
    statCardHeavy?.classList.toggle('active-filter', diagFilter === 'heavy');

    if (diagFilter === 'all') {
      diagActionBar?.classList.add('hidden');
    } else {
      diagActionBar?.classList.remove('hidden');
      if (diagFilterLabel) {
        const iconName = diagFilter === 'stale' ? 'schedule' : 'memory';
        const titleText = diagFilter === 'stale' ? 'Stale (Inactive) Tabs' : 'Heavy Resource Tabs';
        diagFilterLabel.innerHTML = `${renderIcon(iconName, 'md-icon--xs')}<span>${titleText}</span>`;
      }
      if (staleThresholdWrap) {
        staleThresholdWrap.classList.toggle('hidden', diagFilter !== 'stale');
      }
    }
  }

  function triggerUIRender() {
    if (activeMode !== 'open' || !currentExportData) return;
    enrichExportDataDiagnostics();
    syncDiagnosticBarUI();

    visibleFilteredOpenTabs = renderUI(currentExportData, {
      filterText: searchInput.value,
      sortOption: sortSelect ? sortSelect.value : 'domain_default',
      diagFilter,
      allExpanded,
      elements: {
        totalTabsEl,
        totalDomainsEl,
        totalStaleEl,
        totalHeavyEl,
        domainCountBadge,
        domainsListEl,
        btnToggleAll
      },
      callbacks: {
        onDiscardTab: async (tab) => {
          const res = await chrome.runtime.sendMessage({
            action: 'DISCARD_TABS',
            tabIds: [tab.id]
          });
          if (res && res.discardedCount > 0) {
            showToast(`Unloaded "${tab.title.slice(0, 22)}" from RAM!`);
            await refresh();
          } else {
            showToast('Cannot discard active or audio-playing tab.');
          }
        },
        onCloseTab: async (tab) => {
          await chrome.tabs.remove(tab.id);
          showToast(`Closed "${tab.title.slice(0, 22)}"`);
          await refresh();
        }
      }
    });
  }

  async function probeResourcesAsync() {
    try {
      const res = await chrome.runtime.sendMessage({
        action: 'PROBE_TABS_RESOURCES',
        scope: scopeSelect.value
      });
      if (res && res.ok && res.profiles) {
        resourceProfilesByTabId = res.profiles;
        if (activeMode === 'open') {
          triggerUIRender();
        }
      }
    } catch {}
  }

  async function switchMode(nextMode) {
    activeMode = nextMode;
    const isVault = activeMode === 'vault';

    tabModeOpen?.classList.toggle('active', !isVault);
    tabModeVault?.classList.toggle('active', isVault);
    openModePanel?.classList.toggle('hidden', isVault);
    vaultModePanel?.classList.toggle('hidden', !isVault);
    aiChipsOpen?.classList.toggle('hidden', isVault);
    aiChipsVault?.classList.toggle('hidden', !isVault);

    statCardStale?.classList.toggle('clickable', !isVault);
    statCardHeavy?.classList.toggle('clickable', !isVault);
    if (isVault) {
      statCardStale?.classList.remove('active-filter');
      statCardHeavy?.classList.remove('active-filter');
    }

    if (labelTotalTabs) labelTotalTabs.textContent = isVault ? 'Saved' : 'Tabs';
    if (labelTotalDomains) labelTotalDomains.textContent = 'Domains';
    if (labelTotalStale) labelTotalStale.textContent = isVault ? 'Groups' : 'Stale';
    if (labelTotalHeavy) labelTotalHeavy.textContent = isVault ? 'Snapshots' : 'Heavy';

    if (aiSectionTitle) {
      aiSectionTitle.textContent = isVault ? 'AI Vault Semantic Search' : 'AI Tab Manager';
    }
    if (aiPromptInput) {
      aiPromptInput.placeholder = isVault
        ? "Search Vault with AI: 'code tabs from yesterday', 'pinned'..."
        : "Ask AI: 'Close duplicates', 'Show heavy tabs', 'Smart group tabs'...";
    }
    if (previewTitleText) {
      previewTitleText.textContent = isVault ? 'Saved Storage Vault' : 'Open Tabs Preview';
    }

    if (isVault) {
      hideInlineConfirmationCard(aiConfirmCard);
      await vaultController.refreshVault(true);
    } else {
      await refresh();
    }
  }

  async function refresh() {
    await vaultController.updateBadgeCountOnly();
    if (activeMode === 'vault') {
      await vaultController.refreshVault(true);
      return;
    }

    domainsListEl.innerHTML = '<div class="loading-state">Loading tabs...</div>';
    await fetchTabExportData();
    triggerUIRender();
    probeResourcesAsync();

    await restoreActiveAiState({
      aiPromptInput,
      aiOutputBox,
      aiOutputText,
      aiLivePanel,
      aiStatusDot,
      aiStatusBadge,
      setPipelineStep: (step) => setPipelineStep(step, pipelineSteps),
      stopStatusTicker,
      showInlineConfirmationCard: (state) => showInlineConfirmationCard(state, {
        aiConfirmCard,
        confirmBadgeCount,
        confirmCardSummary,
        inlineDomainBreakdown,
        inlineTabsList,
        btnInlineConfirm
      }),
      showSmartGroupPreviewCard: (proposal) => showSmartGroupPreviewCard(proposal, {
        smartGroupCard,
        smartGroupBadge,
        smartGroupSummary,
        smartGroupsPreviewList,
        btnApplySmartGroups
      }),
      escapeHtml
    });
  }

  // Mode Tabs Event Listeners
  tabModeOpen?.addEventListener('click', () => switchMode('open'));
  tabModeVault?.addEventListener('click', () => switchMode('vault'));

  // Interactive Diagnostics Stat Cards (Open Mode)
  statCardTabs?.addEventListener('click', () => {
    if (activeMode !== 'open') return;
    diagFilter = 'all';
    triggerUIRender();
  });

  statCardStale?.addEventListener('click', () => {
    if (activeMode !== 'open') return;
    diagFilter = diagFilter === 'stale' ? 'all' : 'stale';
    if (diagFilter === 'stale' && sortSelect) sortSelect.value = 'stale_idle';
    triggerUIRender();
  });

  statCardHeavy?.addEventListener('click', () => {
    if (activeMode !== 'open') return;
    diagFilter = diagFilter === 'heavy' ? 'all' : 'heavy';
    if (diagFilter === 'heavy' && sortSelect) sortSelect.value = 'heavy_ram';
    triggerUIRender();
  });

  btnDiagClear?.addEventListener('click', () => {
    diagFilter = 'all';
    if (sortSelect && (sortSelect.value === 'stale_idle' || sortSelect.value === 'heavy_ram')) {
      sortSelect.value = 'domain_default';
    }
    triggerUIRender();
  });

  staleThresholdSelect?.addEventListener('change', () => {
    triggerUIRender();
  });

  // Bulk Diagnostics Actions (Discard RAM / Save & Close / Close)
  btnDiagDiscard?.addEventListener('click', async () => {
    const ids = visibleFilteredOpenTabs
      .filter(t => t.resource?.isDiscardable)
      .map(t => t.id);
    if (ids.length === 0) {
      showToast('No discardable inactive tabs in current view.');
      return;
    }
    const res = await chrome.runtime.sendMessage({ action: 'DISCARD_TABS', tabIds: ids });
    const mbInfo = res?.freedMb > 0 ? ` (~${res.freedMb} MB freed)` : '';
    showToast(`Discarded ${res?.discardedCount || 0} tab(s)${mbInfo}!`);
    await refresh();
  });

  btnDiagArchive?.addEventListener('click', async () => {
    const targetCandidates = visibleFilteredOpenTabs.filter(t => !t.pinned);
    if (targetCandidates.length === 0) {
      showToast('No unpinned tabs in current filter to archive.');
      return;
    }
    const label = diagFilter === 'stale' ? 'Stale Tabs' : 'Heavy Tabs';
    const datePart = new Date().toLocaleDateString([], { day: '2-digit', month: '2-digit' });
    const res = await chrome.runtime.sendMessage({
      action: 'ARCHIVE_AND_CLOSE_TABS',
      tabIds: targetCandidates.map(t => t.id),
      snapshotName: `${label} Archive · ${datePart}`
    });
    if (res && res.ok) {
      showToast(`Archived & closed ${res.archivedCount} tab(s) (with groups)!`);
      diagFilter = 'all';
      await refresh();
    } else {
      showToast(res?.reason || 'Archive failed');
    }
  });

  btnDiagClose?.addEventListener('click', () => {
    if (visibleFilteredOpenTabs.length === 0) {
      showToast('No matching tabs to close.');
      return;
    }
    const breakdown = {};
    for (const t of visibleFilteredOpenTabs) {
      breakdown[t.domain] = (breakdown[t.domain] || 0) + 1;
    }
    showInlineConfirmationCard(
      {
        explanation: `Ready to close ${visibleFilteredOpenTabs.length} ${diagFilter} tab(s):`,
        targetTabs: visibleFilteredOpenTabs,
        domainBreakdown: breakdown
      },
      {
        aiConfirmCard,
        confirmBadgeCount,
        confirmCardSummary,
        inlineDomainBreakdown,
        inlineTabsList,
        btnInlineConfirm
      }
    );
  });

  // Pop-out & Reset handlers
  initWindowPopoutHandler(btnPopoutWindow);

  const btnResetAi = document.getElementById('btn-reset-ai');
  if (btnResetAi) {
    btnResetAi.addEventListener('click', async () => {
      if (aiPromptInput) aiPromptInput.value = '';
      if (searchInput) searchInput.value = '';
      if (aiOutputBox) aiOutputBox.classList.add('hidden');
      if (aiLivePanel) aiLivePanel.classList.add('hidden');
      if (aiStatusDot) aiStatusDot.className = 'status-dot green';
      if (aiStatusBadge) aiStatusBadge.textContent = 'FunctionGemma';
      stopStatusTicker();
      hideInlineConfirmationCard(aiConfirmCard);
      hideSmartGroupPreviewCard(smartGroupCard);
      await clearActiveAiState();
      if (activeMode === 'vault') {
        vaultController.clearAiFilter();
      } else {
        diagFilter = 'all';
        triggerUIRender();
      }
      showToast('Widget state reset!');
    });
  }

  initConfirmCardHandlers(
    { btnInlineCancel, btnInlineConfirm, aiConfirmCard },
    { showToast, refreshUI: refresh }
  );

  initSmartGroupHandlers(
    { btnCancelSmartGroups, btnApplySmartGroups, smartGroupCard, smartGroupsPreviewList },
    { showToast, refreshUI: refresh }
  );

  initModelManagerPanel({
    btnToggleModels: document.getElementById('btn-toggle-models'),
    modelsManagerPanel: document.getElementById('models-manager-panel'),
    modelsDeviceBadge: document.getElementById('models-device-badge'),
    modelsListEl: document.getElementById('models-list'),
    modelsProgressWrap: document.getElementById('models-progress-wrap'),
    modelsProgressFill: document.getElementById('models-progress-fill'),
    modelsProgressText: document.getElementById('models-progress-text'),
    btnDownloadAllModels: document.getElementById('btn-download-all-models'),
    btnClearModelsCache: document.getElementById('btn-clear-models-cache')
  }, { showToast });

  function buildAiOptions() {
    return {
      mode: activeMode,
      scopeOption: scopeSelect.value,
      vaultSnapshotId: vaultController.getSelectedSnapshotId(),
      vaultWindowTarget: vaultController.getWindowTarget(),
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
        refreshUI: refresh,
        onDiagnosticAction: (filterKind) => {
          diagFilter = filterKind;
          if (sortSelect) {
            sortSelect.value = filterKind === 'stale' ? 'stale_idle' : 'heavy_ram';
          }
        },
        onVaultAiResult: (msg) => {
          vaultController.setAiMatchedIds(msg.matchedItemIds || []);
        }
      }
    };
  }

  btnAiSend?.addEventListener('click', () => {
    processAiCommand(aiPromptInput.value, buildAiOptions());
  });

  aiPromptInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      processAiCommand(aiPromptInput.value, buildAiOptions());
    }
  });

  btnSmartGroupQuick?.addEventListener('click', async () => {
    hideInlineConfirmationCard(aiConfirmCard);
    showToast('Classifying open tabs with ONNX...');
    const res = await chrome.runtime.sendMessage({
      action: 'PREVIEW_SMART_GROUPS',
      scope: scopeSelect.value
    });
    if (res && res.ok && res.proposedGroups?.length > 0) {
      showSmartGroupPreviewCard(res, {
        smartGroupCard,
        smartGroupBadge,
        smartGroupSummary,
        smartGroupsPreviewList,
        btnApplySmartGroups
      });
    } else {
      showToast(res?.error || 'No groupable tabs found.');
    }
  });

  document.querySelectorAll('.ai-chip').forEach(chip => {
    if (chip.getAttribute('data-smart-group') === 'true') return;
    chip.addEventListener('click', () => {
      const cmd = chip.getAttribute('data-cmd');
      aiPromptInput.value = cmd;
      processAiCommand(cmd, buildAiOptions());
    });
  });

  scopeSelect?.addEventListener('change', () => refresh());
  sortSelect?.addEventListener('change', () => triggerUIRender());
  searchInput?.addEventListener('input', () => triggerUIRender());

  btnToggleAll?.addEventListener('click', () => {
    if (activeMode === 'vault') {
      vaultController.toggleExpandAll();
    } else {
      allExpanded = !allExpanded;
      triggerUIRender();
    }
  });

  // Save Snapshot to Chrome Storage Vault
  btnSaveVault?.addEventListener('click', async () => {
    if (!currentExportData) await fetchTabExportData();
    const snap = await saveSnapshotFromExportData(currentExportData, {
      scope: scopeSelect.value
    });
    await vaultController.updateBadgeCountOnly();
    const grpInfo = snap.totalGroups > 0 ? ` & ${snap.totalGroups} group(s)` : '';
    showToast(`Saved ${snap.totalTabs} tabs${grpInfo} to Chrome Storage!`);
  });

  // Download JSON
  btnDownload?.addEventListener('click', async () => {
    if (!currentExportData) await fetchTabExportData();
    const jsonStr = JSON.stringify(currentExportData, null, 2);
    const blob = new Blob([jsonStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const dateStr = new Date().toISOString().slice(0, 10);
    const a = document.createElement('a');
    a.href = url;
    a.download = `chrome-tabs-export-${dateStr}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast('Downloaded JSON file (with groups)!');
  });

  // Copy JSON
  btnCopy?.addEventListener('click', async () => {
    if (!currentExportData) await fetchTabExportData();
    const jsonStr = JSON.stringify(currentExportData, null, 2);
    try {
      await navigator.clipboard.writeText(jsonStr);
      showToast('JSON copied to clipboard!');
    } catch {
      showToast('Failed to copy');
    }
  });

  // Import JSON File Modal Handlers
  btnRestoreTrigger?.addEventListener('click', () => fileInput?.click());

  fileInput?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    fileInput.value = '';
    if (!file) return;

    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const previewRecord = createSnapshotRecordFromExportData(parsed, {
        name: file.name.replace(/\.json$/i, '')
      });

      if (previewRecord.items.length === 0) {
        showToast('JSON file contains no restorable tabs.');
        return;
      }

      pendingImportedJson = { parsed, fileName: file.name.replace(/\.json$/i, ''), previewRecord };
      if (modalSummary) {
        modalSummary.textContent = `Found ${previewRecord.totalTabs} tab(s) across ${previewRecord.totalDomains} domain(s) and ${previewRecord.totalGroups} Tab Group(s).`;
      }
      restoreModal?.classList.remove('hidden');
    } catch {
      showToast('Invalid JSON file format.');
    }
  });

  const closeImportModal = () => {
    restoreModal?.classList.add('hidden');
    pendingImportedJson = null;
  };

  modalClose?.addEventListener('click', closeImportModal);
  btnCancelRestore?.addEventListener('click', closeImportModal);

  btnConfirmRestore?.addEventListener('click', async () => {
    if (!pendingImportedJson) return;
    const mode = importActionMode ? importActionMode.value : 'vault_and_restore';
    const targetWin = restoreWindowTarget ? restoreWindowTarget.value : 'new';
    const { parsed, fileName, previewRecord } = pendingImportedJson;

    closeImportModal();

    if (mode === 'vault_and_restore' || mode === 'vault_only') {
      await saveSnapshotFromExportData(parsed, { name: `Imported · ${fileName}` });
      await vaultController.updateBadgeCountOnly();
    }

    if (mode === 'vault_and_restore' || mode === 'restore_only') {
      const res = await chrome.runtime.sendMessage({
        action: 'RESTORE_TABS_BATCH',
        items: previewRecord.items,
        options: { windowTarget: targetWin, preserveGroups: true }
      });
      showToast(`Restored ${res?.restoredCount || 0} tab(s) & ${res?.restoredGroupsCount || 0} group(s)!`);
    } else {
      showToast(`Saved "${fileName}" into Chrome Storage!`);
      await switchMode('vault');
    }
  });

  refresh();
});
