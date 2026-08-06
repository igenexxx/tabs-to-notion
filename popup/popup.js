/**
 * Popup Script Orchestrator / Entry Point
 */

import { extractDomain } from '../src/utils/domain-utils.js';
import { computeTabAge, escapeHtml } from '../src/utils/date-utils.js';
import { renderUI } from '../src/popup/ui-renderer.js';
import { restoreActiveAiState, clearActiveAiState } from '../src/popup/state-manager.js';
import { initConfirmCardHandlers, showInlineConfirmationCard } from '../src/popup/confirm-card.js';
import { initWindowPopoutHandler } from '../src/popup/window-popout.js';
import { setPipelineStep, stopStatusTicker, processAiCommand } from '../src/popup/ai-controller.js';

document.addEventListener('DOMContentLoaded', () => {
  const scopeSelect = document.getElementById('scope-select');
  const sortSelect = document.getElementById('sort-select');
  const searchInput = document.getElementById('search-input');
  const btnDownload = document.getElementById('btn-download');
  const btnCopy = document.getElementById('btn-copy');
  const domainsListEl = document.getElementById('domains-list');
  const totalTabsEl = document.getElementById('total-tabs');
  const totalDomainsEl = document.getElementById('total-domains');
  const totalGroupsEl = document.getElementById('total-groups');
  const domainCountBadge = document.getElementById('domain-count-badge');
  const toastEl = document.getElementById('toast');
  const toastMessageEl = document.getElementById('toast-message');

  const btnAiSend = document.getElementById('btn-ai-send');
  const aiPromptInput = document.getElementById('ai-prompt-input');
  const aiChips = document.querySelectorAll('.ai-chip');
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
  const btnPopoutWindow = document.getElementById('btn-popout-window');

  let currentExportData = null;
  let rawTabs = [];
  let rawGroupsMap = new Map();
  let rawTimestampsMap = new Map();
  let allExpanded = false;

  function showToast(msg) {
    toastMessageEl.textContent = msg;
    toastEl.classList.remove('hidden');
    setTimeout(() => {
      toastEl.classList.add('hidden');
    }, 2200);
  }

  async function fetchTabExportData() {
    const isCurrentWindow = scopeSelect.value === 'current';
    const queryOpts = isCurrentWindow ? { currentWindow: true } : {};
    rawTabs = await chrome.tabs.query(queryOpts);

    rawGroupsMap.clear();
    if (chrome.tabGroups && typeof chrome.tabGroups.query === 'function') {
      try {
        const groups = await chrome.tabGroups.query(queryOpts);
        for (const g of groups) {
          rawGroupsMap.set(g.id, g);
        }
      } catch {}
    }

    rawTimestampsMap.clear();
    try {
      const allStorage = await chrome.storage.local.get(null);
      for (const [key, val] of Object.entries(allStorage)) {
        if (key.startsWith('tab_meta_')) {
          const tabId = parseInt(key.replace('tab_meta_', ''), 10);
          if (!isNaN(tabId)) {
            rawTimestampsMap.set(tabId, val);
          }
        }
      }
    } catch (err) {
      console.warn('Failed to load tab timestamps:', err);
    }

    const domainsObj = {};
    const seenGroups = new Set();

    for (const tab of rawTabs) {
      const domain = extractDomain(tab.url);
      if (!domainsObj[domain]) domainsObj[domain] = [];

      let groupInfo = null;
      if (tab.groupId && tab.groupId !== -1 && rawGroupsMap.has(tab.groupId)) {
        const g = rawGroupsMap.get(tab.groupId);
        seenGroups.add(g.id);
        groupInfo = {
          id: g.id,
          title: g.title || `Group ${g.id}`,
          color: g.color || 'grey'
        };
      }

      const tsData = rawTimestampsMap.get(tab.id) || {};
      const fallbackDate = new Date().toISOString();
      const createdIso = tsData.createdAt || fallbackDate;
      const updatedIso = tsData.updatedAt || fallbackDate;
      const lastAccessed = tab.lastAccessed ? new Date(tab.lastAccessed).toISOString() : fallbackDate;

      const ageInfo = computeTabAge(createdIso);

      const tabEntry = {
        id: tab.id,
        title: tab.title || 'Untitled',
        url: tab.url || '',
        domain: domain,
        group: groupInfo,
        createdAt: createdIso,
        updatedAt: updatedIso,
        lastAccessedAt: lastAccessed,
        pinned: tab.pinned || false,
        active: tab.active || false,
        ageMs: ageInfo.ageMs,
        ageMinutes: ageInfo.ageMinutes,
        openedAgo: ageInfo.ageStr
      };

      domainsObj[domain].push(tabEntry);
    }

    const domainKeys = Object.keys(domainsObj).sort();

    currentExportData = {
      exportedAt: new Date().toISOString(),
      totalDomains: domainKeys.length,
      totalTabs: rawTabs.length,
      totalGroups: seenGroups.size,
      domains: domainsObj
    };

    return currentExportData;
  }

  function triggerUIRender() {
    if (!currentExportData) return;
    renderUI(currentExportData, {
      filterText: searchInput.value,
      sortOption: sortSelect ? sortSelect.value : 'domain_default',
      allExpanded: allExpanded,
      elements: {
        totalTabsEl,
        totalDomainsEl,
        totalGroupsEl,
        domainCountBadge,
        domainsListEl,
        btnToggleAll: document.getElementById('btn-toggle-all')
      }
    });
  }

  async function refresh() {
    domainsListEl.innerHTML = '<div class="loading-state">Loading tabs...</div>';
    const data = await fetchTabExportData();
    triggerUIRender();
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
      escapeHtml
    });
  }

  // Event Listeners
  initWindowPopoutHandler(btnPopoutWindow);

  const btnResetAi = document.getElementById('btn-reset-ai');
  if (btnResetAi) {
    btnResetAi.addEventListener('click', async () => {
      if (aiPromptInput) aiPromptInput.value = '';
      if (searchInput) searchInput.value = '';
      if (aiOutputBox) aiOutputBox.classList.add('hidden');
      if (aiLivePanel) aiLivePanel.classList.add('hidden');
      if (aiStatusDot) aiStatusDot.className = 'status-dot green';
      if (aiStatusBadge) aiStatusBadge.textContent = 'Gemini Nano Active';
      stopStatusTicker();
      hideInlineConfirmationCard(aiConfirmCard);
      await clearActiveAiState();
      triggerUIRender();
      showToast('Widget state reset!');
    });
  }

  initConfirmCardHandlers({
    btnInlineCancel,
    btnInlineConfirm,
    aiConfirmCard
  }, {
    showToast,
    refreshUI: refresh
  });

  if (btnAiSend) {
    btnAiSend.addEventListener('click', () => {
      processAiCommand(aiPromptInput.value, {
        scopeOption: scopeSelect.value,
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
          refreshUI: refresh
        }
      });
    });
  }

  if (aiPromptInput) {
    aiPromptInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        processAiCommand(aiPromptInput.value, {
          scopeOption: scopeSelect.value,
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
            refreshUI: refresh
          }
        });
      }
    });
  }

  aiChips.forEach(chip => {
    chip.addEventListener('click', () => {
      const cmd = chip.getAttribute('data-cmd');
      aiPromptInput.value = cmd;
      processAiCommand(cmd, {
        scopeOption: scopeSelect.value,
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
          refreshUI: refresh
        }
      });
    });
  });

  scopeSelect.addEventListener('change', () => {
    refresh();
  });

  if (sortSelect) {
    sortSelect.addEventListener('change', () => {
      triggerUIRender();
    });
  }

  searchInput.addEventListener('input', () => {
    triggerUIRender();
  });

  const btnToggleAll = document.getElementById('btn-toggle-all');
  if (btnToggleAll) {
    btnToggleAll.addEventListener('click', () => {
      allExpanded = !allExpanded;
      triggerUIRender();
    });
  }

  btnDownload.addEventListener('click', async () => {
    if (!currentExportData) await fetchTabExportData();

    const jsonStr = JSON.stringify(currentExportData, null, 2);
    const blob = new Blob([jsonStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);

    const dateStr = new Date().toISOString().slice(0, 10);
    const fileName = `chrome-tabs-export-${dateStr}.json`;

    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    showToast('Downloaded JSON file!');
  });

  btnCopy.addEventListener('click', async () => {
    if (!currentExportData) await fetchTabExportData();

    const jsonStr = JSON.stringify(currentExportData, null, 2);
    try {
      await navigator.clipboard.writeText(jsonStr);
      showToast('JSON copied to clipboard!');
    } catch (err) {
      console.error('Failed to copy to clipboard:', err);
      showToast('Failed to copy');
    }
  });

  refresh();
});
