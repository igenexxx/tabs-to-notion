/**
 * Popup Script for Tabs & Groups JSON Exporter
 */

document.addEventListener('DOMContentLoaded', () => {
  const scopeSelect = document.getElementById('scope-select');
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

  let currentExportData = null;
  let rawTabs = [];
  let rawGroupsMap = new Map();
  let rawTimestampsMap = new Map();

  // Helper to show toast message
  function showToast(msg) {
    toastMessageEl.textContent = msg;
    toastEl.classList.remove('hidden');
    setTimeout(() => {
      toastEl.classList.add('hidden');
    }, 2200);
  }

  // Extract clean domain hostname from URL
  function extractDomain(urlStr) {
    if (!urlStr) return 'unknown';
    try {
      const parsed = new URL(urlStr);
      if (parsed.protocol === 'chrome:' || parsed.protocol === 'chrome-extension:') {
        return 'System & Extensions';
      }
      if (parsed.protocol === 'file:') {
        return 'Local Files';
      }
      return parsed.hostname || 'other';
    } catch {
      return 'other';
    }
  }

  // Fetch all tab metadata and build exported JSON model
  async function fetchTabExportData() {
    const isCurrentWindowOnly = scopeSelect.value === 'current';
    const queryOptions = isCurrentWindowOnly ? { currentWindow: true } : {};

    // 1. Fetch tabs
    rawTabs = await chrome.tabs.query(queryOptions);

    // 2. Fetch Tab Groups (if tabGroups API is supported/available)
    rawGroupsMap.clear();
    if (chrome.tabGroups && typeof chrome.tabGroups.query === 'function') {
      try {
        const groups = await chrome.tabGroups.query(queryOptions);
        for (const g of groups) {
          rawGroupsMap.set(g.id, g);
        }
      } catch (err) {
        console.warn('TabGroups API query failed or restricted:', err);
      }
    }

    // 3. Fetch tracked timestamps from chrome.storage.local
    rawTimestampsMap.clear();
    try {
      const allStorage = await chrome.storage.local.get(null);
      for (const [key, val] of Object.entries(allStorage)) {
        if (key.startsWith('tab_meta_')) {
          const tabId = parseInt(key.replace('tab_meta_', ''), 10);
          rawTimestampsMap.set(tabId, val);
        }
      }
    } catch (err) {
      console.warn('Failed to read tab timestamps storage:', err);
    }

    // 4. Group tabs by domain
    const domainsObj = {};
    let activeGroupCount = 0;
    const seenGroups = new Set();

    for (const tab of rawTabs) {
      const domain = extractDomain(tab.url);
      if (!domainsObj[domain]) {
        domainsObj[domain] = [];
      }

      // Check group info
      let groupInfo = null;
      if (tab.groupId && tab.groupId !== -1 && rawGroupsMap.has(tab.groupId)) {
        const groupObj = rawGroupsMap.get(tab.groupId);
        seenGroups.add(groupObj.id);
        groupInfo = {
          id: groupObj.id,
          title: groupObj.title || 'Untitled Group',
          color: groupObj.color || 'grey',
          collapsed: groupObj.collapsed || false
        };
      }

      // Get timestamps
      const tsData = rawTimestampsMap.get(tab.id) || {};
      const fallbackDate = new Date().toISOString();
      const lastAccessed = tab.lastAccessed ? new Date(tab.lastAccessed).toISOString() : fallbackDate;

      const tabEntry = {
        id: tab.id,
        title: tab.title || 'Untitled',
        url: tab.url || '',
        group: groupInfo,
        createdAt: tsData.createdAt || fallbackDate,
        updatedAt: tsData.updatedAt || fallbackDate,
        lastAccessedAt: lastAccessed,
        pinned: tab.pinned || false,
        active: tab.active || false
      };

      domainsObj[domain].push(tabEntry);
    }

    const domainKeys = Object.keys(domainsObj).sort();
    activeGroupCount = seenGroups.size;

    currentExportData = {
      exportedAt: new Date().toISOString(),
      totalDomains: domainKeys.length,
      totalTabs: rawTabs.length,
      totalGroups: activeGroupCount,
      domains: domainsObj
    };

    return currentExportData;
  }

  let allExpanded = false;

  // Render UI with cards and stats
  function renderUI(data, filterText = '') {
    totalTabsEl.textContent = data.totalTabs;
    totalDomainsEl.textContent = data.totalDomains;
    totalGroupsEl.textContent = data.totalGroups;

    const searchTerm = filterText.trim().toLowerCase();
    domainsListEl.innerHTML = '';

    const domainEntries = Object.entries(data.domains);
    let matchedDomains = 0;

    const btnToggleAll = document.getElementById('btn-toggle-all');
    btnToggleAll.textContent = allExpanded ? 'Collapse All' : 'Expand All';

    for (const [domain, tabs] of domainEntries) {
      // Filter tabs by title, domain or url
      const filteredTabs = tabs.filter(t => 
        domain.toLowerCase().includes(searchTerm) ||
        t.title.toLowerCase().includes(searchTerm) ||
        t.url.toLowerCase().includes(searchTerm)
      );

      if (filteredTabs.length === 0) continue;
      matchedDomains++;

      const card = document.createElement('div');
      // If user is searching, automatically expand matching cards. Otherwise use global expand state.
      const shouldBeOpen = searchTerm.length > 0 || allExpanded;
      card.className = `domain-card ${shouldBeOpen ? 'open' : ''}`;

      const header = document.createElement('div');
      header.className = 'domain-header';
      header.innerHTML = `
        <div class="domain-title-group">
          <svg class="chevron-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
            <polyline points="9 18 15 12 9 6"></polyline>
          </svg>
          <span>🌐 ${escapeHtml(domain)}</span>
        </div>
        <div class="domain-meta-badge">
          <span class="domain-tab-count">${filteredTabs.length} ${filteredTabs.length === 1 ? 'tab' : 'tabs'}</span>
        </div>
      `;

      // Header click toggles open/collapsed state
      header.addEventListener('click', () => {
        card.classList.toggle('open');
      });

      const itemsContainer = document.createElement('div');
      itemsContainer.className = 'tab-items-container';

      for (const tab of filteredTabs) {
        const item = document.createElement('div');
        item.className = 'tab-item';

        const groupPillHtml = tab.group ? `
          <span class="group-pill color-${tab.group.color}">
            <span class="group-dot"></span>
            ${escapeHtml(tab.group.title)}
          </span>
        ` : '';

        const createdDateFormatted = formatDate(tab.createdAt);
        const updatedDateFormatted = formatDate(tab.updatedAt);

        item.innerHTML = `
          <div class="tab-title-line">
            <span class="tab-title" title="${escapeHtml(tab.title)}">${escapeHtml(tab.title)}</span>
            ${groupPillHtml}
          </div>
          <div class="tab-url" title="${escapeHtml(tab.url)}">${escapeHtml(tab.url)}</div>
          <div class="tab-meta-line">
            <span>Created: ${createdDateFormatted}</span>
            <span>Updated: ${updatedDateFormatted}</span>
          </div>
        `;
        itemsContainer.appendChild(item);
      }

      card.appendChild(header);
      card.appendChild(itemsContainer);
      domainsListEl.appendChild(card);
    }

    domainCountBadge.textContent = `${matchedDomains} domain${matchedDomains === 1 ? '' : 's'}`;

    if (matchedDomains === 0) {
      domainsListEl.innerHTML = '<div class="empty-state">No matching tabs or domains found.</div>';
    }
  }


  function escapeHtml(str) {
    if (!str) return '';
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function formatDate(isoStr) {
    if (!isoStr) return 'N/A';
    try {
      const d = new Date(isoStr);
      return d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return isoStr;
    }
  }

  // Initial load
  async function refresh() {
    domainsListEl.innerHTML = '<div class="loading-state">Loading tabs...</div>';
    const data = await fetchTabExportData();
    renderUI(data, searchInput.value);
  }

  const btnToggleAll = document.getElementById('btn-toggle-all');
  if (btnToggleAll) {
    btnToggleAll.addEventListener('click', () => {
      allExpanded = !allExpanded;
      if (currentExportData) {
        renderUI(currentExportData, searchInput.value);
      }
    });
  }

  const btnRestoreTrigger = document.getElementById('btn-restore-trigger');
  const fileInput = document.getElementById('file-input');
  const restoreModal = document.getElementById('restore-modal');
  const modalSummary = document.getElementById('modal-summary');
  const restoreWindowTarget = document.getElementById('restore-window-target');
  const btnConfirmRestore = document.getElementById('btn-confirm-restore');
  const btnCancelRestore = document.getElementById('btn-cancel-restore');
  const modalClose = document.getElementById('modal-close');

  let pendingRestoreData = null;

  // Trigger file chooser
  if (btnRestoreTrigger) {
    btnRestoreTrigger.addEventListener('click', () => {
      fileInput.value = '';
      fileInput.click();
    });
  }

  // Handle selected JSON file
  if (fileInput) {
    fileInput.addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;

      try {
        const text = await file.text();
        const json = JSON.parse(text);

        if (!json || typeof json.domains !== 'object') {
          showToast('Invalid JSON structure');
          return;
        }

        pendingRestoreData = json;

        // Calculate summary statistics
        let tabCount = 0;
        const groupTitles = new Set();
        for (const domainKey of Object.keys(json.domains)) {
          const domainTabs = json.domains[domainKey];
          if (Array.isArray(domainTabs)) {
            tabCount += domainTabs.length;
            domainTabs.forEach(t => {
              if (t.group && t.group.title) groupTitles.add(t.group.title);
            });
          }
        }

        modalSummary.textContent = `Found ${tabCount} tabs and ${groupTitles.size} groups across ${Object.keys(json.domains).length} domains. Select target window to restore:`;
        restoreModal.classList.remove('hidden');
      } catch (err) {
        console.error('Failed to parse JSON file:', err);
        showToast('Error reading JSON file');
      }
    });
  }

  // Close restore modal
  function hideRestoreModal() {
    restoreModal.classList.add('hidden');
    pendingRestoreData = null;
  }

  if (modalClose) modalClose.addEventListener('click', hideRestoreModal);
  if (btnCancelRestore) btnCancelRestore.addEventListener('click', hideRestoreModal);

  // Execute Restoration
  if (btnConfirmRestore) {
    btnConfirmRestore.addEventListener('click', async () => {
      if (!pendingRestoreData) return;

      btnConfirmRestore.disabled = true;
      btnConfirmRestore.textContent = 'Restoring...';

      try {
        const targetOption = restoreWindowTarget.value;
        const result = await restoreTabsAndGroups(pendingRestoreData, targetOption);

        showToast(`Restored ${result.restoredTabsCount} tabs and ${result.restoredGroupsCount} groups!`);
        hideRestoreModal();
        await refresh();
      } catch (err) {
        console.error('Restore error:', err);
        showToast('Failed to restore tabs');
      } finally {
        btnConfirmRestore.disabled = false;
        btnConfirmRestore.textContent = 'Start Restore';
      }
    });
  }

  // Restoration Engine
  async function restoreTabsAndGroups(jsonData, targetWindowOption) {
    if (!jsonData || !jsonData.domains) {
      return { restoredTabsCount: 0, restoredGroupsCount: 0 };
    }

    let targetWindowId;
    const isNewWindow = targetWindowOption === 'new';
    let initialTabId = null;

    if (isNewWindow) {
      const newWin = await chrome.windows.create({ focused: true });
      targetWindowId = newWin.id;
      if (newWin.tabs && newWin.tabs.length > 0) {
        initialTabId = newWin.tabs[0].id;
      }
    } else {
      const currentWin = await chrome.windows.getCurrent();
      targetWindowId = currentWin.id;
    }

    // Collect all tabs to restore
    const allTabs = [];
    for (const domainKey of Object.keys(jsonData.domains)) {
      const domainTabs = jsonData.domains[domainKey];
      if (Array.isArray(domainTabs)) {
        allTabs.push(...domainTabs);
      }
    }

    const groupsMap = new Map(); // key -> { title, color, collapsed, tabIds: [] }
    let restoredTabsCount = 0;

    for (const tInfo of allTabs) {
      if (!tInfo.url) continue;

      try {
        const createdTab = await chrome.tabs.create({
          windowId: targetWindowId,
          url: tInfo.url,
          active: false
        });
        restoredTabsCount++;

        // Track tab group membership
        if (tInfo.group && tInfo.group.title) {
          const gKey = tInfo.group.id !== undefined 
            ? `id_${tInfo.group.id}` 
            : `title_${tInfo.group.title}_${tInfo.group.color || 'blue'}`;

          if (!groupsMap.has(gKey)) {
            groupsMap.set(gKey, {
              title: tInfo.group.title,
              color: tInfo.group.color || 'blue',
              collapsed: !!tInfo.group.collapsed,
              tabIds: []
            });
          }
          groupsMap.get(gKey).tabIds.push(createdTab.id);
        }
      } catch (err) {
        console.warn(`Skipped unopenable URL: ${tInfo.url}`, err);
      }
    }

    // Re-create Groups
    let restoredGroupsCount = 0;
    if (chrome.tabs.group && chrome.tabGroups) {
      for (const [_, gData] of groupsMap.entries()) {
        if (gData.tabIds.length > 0) {
          try {
            const newGroupId = await chrome.tabs.group({
              tabIds: gData.tabIds,
              windowId: targetWindowId
            });
            await chrome.tabGroups.update(newGroupId, {
              title: gData.title,
              color: gData.color,
              collapsed: gData.collapsed
            });
            restoredGroupsCount++;
          } catch (gErr) {
            console.warn('Failed to reconstruct tab group:', gErr);
          }
        }
      }
    }

    // Clean up initial tab if new window was created
    if (isNewWindow && initialTabId && restoredTabsCount > 0) {
      try {
        await chrome.tabs.remove(initialTabId);
      } catch {}
    }

    return { restoredTabsCount, restoredGroupsCount };
  }

  // AI Assistant Prompt API Engine (Delegated to Background Service Worker)
  const aiPromptInput = document.getElementById('ai-prompt-input');
  const btnAiSend = document.getElementById('btn-ai-send');
  const aiStatusBadge = document.getElementById('ai-status-badge');
  const aiOutputBox = document.getElementById('ai-output-box');
  const aiOutputText = document.getElementById('ai-output-text');
  const aiChips = document.querySelectorAll('.ai-chip');

  // Query AI availability from Service Worker
  function checkAiAvailability() {
    chrome.runtime.sendMessage({ type: 'AI_CHECK_AVAILABILITY' }, (res) => {
      if (chrome.runtime.lastError) {
        aiStatusBadge.textContent = 'AI Worker Ready';
        return;
      }
      if (res && res.statusText) {
        aiStatusBadge.textContent = res.statusText;
        if (res.isAvailable) {
          aiStatusBadge.style.color = 'var(--accent-green)';
        }
      }
    });
  }

  checkAiAvailability();

  // Send AI Command to Background Service Worker
  function processAiCommand(userPrompt) {
    if (!userPrompt || !userPrompt.trim()) return;

    aiOutputBox.classList.remove('hidden');
    aiOutputText.innerHTML = `<em>✨ SW is analyzing AI command: "${escapeHtml(userPrompt)}"...</em>`;

    btnAiSend.disabled = true;

    chrome.runtime.sendMessage({
      type: 'AI_PROCESS_COMMAND',
      prompt: userPrompt,
      scope: scopeSelect.value
    }, async (response) => {
      btnAiSend.disabled = false;

      if (chrome.runtime.lastError) {
        console.error('SW Message Error:', chrome.runtime.lastError);
        aiOutputText.textContent = `❌ Worker Error: ${chrome.runtime.lastError.message}`;
        return;
      }

      if (response && response.success) {
        aiOutputText.innerHTML = `🤖 <strong>AI Result:</strong> ${escapeHtml(response.explanation)}`;
        
        if (response.filterTerm) {
          searchInput.value = response.filterTerm;
        }

        if (response.actionSummary) {
          showToast(response.actionSummary);
        } else {
          showToast('AI Action completed!');
        }

        await refresh();
      } else {
        aiOutputText.textContent = `❌ AI Error: ${response?.error || 'Failed to process command'}`;
      }
    });
  }

  // Event Listeners for AI UI
  if (btnAiSend) {
    btnAiSend.addEventListener('click', () => {
      processAiCommand(aiPromptInput.value);
    });
  }

  if (aiPromptInput) {
    aiPromptInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        processAiCommand(aiPromptInput.value);
      }
    });
  }

  aiChips.forEach(chip => {
    chip.addEventListener('click', () => {
      const cmd = chip.getAttribute('data-cmd');
      aiPromptInput.value = cmd;
      processAiCommand(cmd);
    });
  });

  // Event Listeners
  scopeSelect.addEventListener('change', () => {
    refresh();
  });





  searchInput.addEventListener('input', () => {
    if (currentExportData) {
      renderUI(currentExportData, searchInput.value);
    }
  });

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
