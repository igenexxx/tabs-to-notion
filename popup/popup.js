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

      // Get timestamps and calculate age duration
      const tsData = rawTimestampsMap.get(tab.id) || {};
      const fallbackDate = new Date().toISOString();
      const createdIso = tsData.createdAt || fallbackDate;
      const updatedIso = tsData.updatedAt || fallbackDate;
      const lastAccessed = tab.lastAccessed ? new Date(tab.lastAccessed).toISOString() : fallbackDate;

      const createdMs = new Date(createdIso).getTime();
      const nowMs = Date.now();
      const ageMs = Math.max(0, nowMs - createdMs);
      const ageMinutes = Math.round(ageMs / (1000 * 60));

      let ageStr = `${ageMinutes}m ago`;
      if (ageMinutes >= 1440) {
        ageStr = `${(ageMinutes / 1440).toFixed(1)}d ago`;
      } else if (ageMinutes >= 60) {
        ageStr = `${(ageMinutes / 60).toFixed(1)}h ago`;
      }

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
        ageMs: ageMs,
        ageMinutes: ageMinutes,
        openedAgo: ageStr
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

  // Helper to create tab item DOM element with age badge and optional domain badge
  function createTabItemElement(tab, showDomainBadge = false) {
    const item = document.createElement('div');
    item.className = 'tab-item';

    const groupPillHtml = tab.group ? `
      <span class="group-pill color-${tab.group.color}">
        <span class="group-dot"></span>
        ${escapeHtml(tab.group.title)}
      </span>
    ` : '';

    const domainBadgeHtml = showDomainBadge ? `
      <span class="badge" style="font-size:9px;">🌐 ${escapeHtml(tab.domain)}</span>
    ` : '';

    const createdDateFormatted = formatDate(tab.createdAt);

    item.innerHTML = `
      <div class="tab-title-line">
        <span class="tab-title" title="${escapeHtml(tab.title)}">${escapeHtml(tab.title)}</span>
        <div style="display:flex;align-items:center;gap:4px;">
          ${domainBadgeHtml}
          ${groupPillHtml}
        </div>
      </div>
      <div class="tab-url" title="${escapeHtml(tab.url)}">${escapeHtml(tab.url)}</div>
      <div class="tab-meta-line">
        <span class="tab-age-pill" title="Time since tab was created">⏳ Open ${escapeHtml(tab.openedAgo)}</span>
        <span>Created: ${createdDateFormatted}</span>
      </div>
    `;
    return item;
  }

  // Render UI with cards, sorting, and stats
  function renderUI(data, filterText = '') {
    totalTabsEl.textContent = data.totalTabs;
    totalDomainsEl.textContent = data.totalDomains;
    totalGroupsEl.textContent = data.totalGroups;

    const sortSelect = document.getElementById('sort-select');
    const sortOption = sortSelect ? sortSelect.value : 'domain_default';
    const searchTerm = filterText.trim().toLowerCase();
    domainsListEl.innerHTML = '';

    const btnToggleAll = document.getElementById('btn-toggle-all');
    if (btnToggleAll) {
      btnToggleAll.textContent = allExpanded ? 'Collapse All' : 'Expand All';
    }

    // Mode 3: Flat List Sorted Globally by Age (Ungrouped)
    if (sortOption === 'age_flat') {
      const allTabsFlat = [];
      for (const [dom, tabs] of Object.entries(data.domains)) {
        for (const t of tabs) {
          allTabsFlat.push(t);
        }
      }

      const filteredFlatTabs = allTabsFlat.filter(t => 
        t.domain.toLowerCase().includes(searchTerm) ||
        t.title.toLowerCase().includes(searchTerm) ||
        t.url.toLowerCase().includes(searchTerm)
      );

      // Sort globally by age descending (oldest tab first)
      filteredFlatTabs.sort((a, b) => b.ageMs - a.ageMs);

      domainCountBadge.textContent = `${filteredFlatTabs.length} tab(s) sorted by age`;

      if (filteredFlatTabs.length === 0) {
        domainsListEl.innerHTML = '<div class="empty-state">No matching tabs found.</div>';
        return;
      }

      const flatCard = document.createElement('div');
      flatCard.className = 'domain-card open';

      const itemsContainer = document.createElement('div');
      itemsContainer.className = 'tab-items-container';

      for (const tab of filteredFlatTabs) {
        const item = createTabItemElement(tab, true);
        itemsContainer.appendChild(item);
      }

      flatCard.appendChild(itemsContainer);
      domainsListEl.appendChild(flatCard);
      return;
    }

    // Mode 1 & Mode 2: Domain Card Grouped Rendering
    const domainEntries = Object.entries(data.domains);
    let matchedDomains = 0;

    for (const [domain, tabs] of domainEntries) {
      // Filter tabs by title, domain or url
      const filteredTabs = tabs.filter(t => 
        domain.toLowerCase().includes(searchTerm) ||
        t.title.toLowerCase().includes(searchTerm) ||
        t.url.toLowerCase().includes(searchTerm)
      );

      if (filteredTabs.length === 0) continue;
      matchedDomains++;

      // Mode 2: Sort tabs by age descending within each domain card
      if (sortOption === 'age_grouped') {
        filteredTabs.sort((a, b) => b.ageMs - a.ageMs);
      }

      const card = document.createElement('div');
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

      header.addEventListener('click', () => {
        card.classList.toggle('open');
      });

      const itemsContainer = document.createElement('div');
      itemsContainer.className = 'tab-items-container';

      for (const tab of filteredTabs) {
        const item = createTabItemElement(tab, false);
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
    await restoreActiveAiState();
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

  // AI Assistant Prompt API Engine (Port Streaming & Real-Time Live Status)
  const aiPromptInput = document.getElementById('ai-prompt-input');
  const btnAiSend = document.getElementById('btn-ai-send');
  const aiStatusBadge = document.getElementById('ai-status-badge');
  const aiStatusDot = document.getElementById('ai-status-dot');
  const aiLivePanel = document.getElementById('ai-live-panel');
  const tickerText = document.getElementById('ticker-text');
  const aiLiveMetrics = document.getElementById('ai-live-metrics');
  const aiOutputBox = document.getElementById('ai-output-box');
  const aiOutputText = document.getElementById('ai-output-text');
  const aiChips = document.querySelectorAll('.ai-chip');

  const pipelineSteps = [
    document.getElementById('step-1'),
    document.getElementById('step-2'),
    document.getElementById('step-3'),
    document.getElementById('step-4')
  ];

  // Humorous & Realistic Gemini Nano loading status ticker
  const HUMOR_STATUSES = [
    "Connecting to Chrome built-in Gemini Nano engine...",
    "Allocating VRAM for local neural model session...",
    "Scanning open tab URLs & workspace domain metadata...",
    "Gemini Nano is reasoning locally on your NPU/GPU...",
    "Convincing Gemini Nano that 70 open tabs is completely normal...",
    "Streaming response tokens directly from local memory...",
    "Asking local neural weights nicely not to hallucinate...",
    "Warming up local model... Fans spinning quietly...",
    "Counting tabs... line by line, domain by domain...",
    "Optimizing tab grouping strategy without closing your shopping tabs...",
    "Structuring raw JSON vectors for browser tab operations...",
    "Almost ready! Finalizing AI action execution plan...",
    "Checking for duplicate tab URLs across active windows...",
    "Translating intent into chrome.tabs API mutations...",
    "Processing final inference response..."
  ];

  let tickerInterval = null;
  let timerInterval = null;
  let startTime = 0;
  let currentTokenCount = 0;

  // Query AI availability from Service Worker
  function checkAiAvailability() {
    chrome.runtime.sendMessage({ type: 'AI_CHECK_AVAILABILITY' }, (res) => {
      if (chrome.runtime.lastError) {
        if (aiStatusBadge) aiStatusBadge.textContent = 'AI Worker Ready';
        return;
      }
      if (res && res.statusText) {
        if (aiStatusBadge) aiStatusBadge.textContent = res.statusText;
        if (res.isAvailable && aiStatusDot) {
          aiStatusDot.className = 'status-dot green';
        }
      }
    });
  }

  checkAiAvailability();

  // Helper to set pipeline step states (1-indexed)
  function setPipelineStep(activeStepIndex) {
    pipelineSteps.forEach((el, idx) => {
      if (!el) return;
      const stepNum = idx + 1;
      el.classList.remove('active', 'completed');
      if (stepNum < activeStepIndex) {
        el.classList.add('completed');
      } else if (stepNum === activeStepIndex) {
        el.classList.add('active');
      }
    });
  }

  // Start status ticker & stopwatch timers
  function startStatusTicker() {
    let index = 0;
    if (tickerText) tickerText.textContent = HUMOR_STATUSES[0];
    
    if (tickerInterval) clearInterval(tickerInterval);
    tickerInterval = setInterval(() => {
      index = (index + 1) % HUMOR_STATUSES.length;
      if (tickerText) {
        tickerText.style.opacity = '0';
        setTimeout(() => {
          tickerText.textContent = HUMOR_STATUSES[index];
          tickerText.style.opacity = '1';
        }, 150);
      }
    }, 3200);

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

  // Stop status ticker & stopwatch timers
  function stopStatusTicker() {
    if (tickerInterval) clearInterval(tickerInterval);
    if (timerInterval) clearInterval(timerInterval);
    tickerInterval = null;
    timerInterval = null;
  }

  // Send AI Command to Background Service Worker via Port Connection
  function processAiCommand(userPrompt) {
    if (!userPrompt || !userPrompt.trim()) return;

    // Reset UI state
    btnAiSend.disabled = true;
    hideInlineConfirmationCard();
    clearActiveAiState();
    if (aiStatusDot) aiStatusDot.className = 'status-dot pulse';
    if (aiLivePanel) aiLivePanel.classList.remove('hidden');
    if (aiOutputBox) aiOutputBox.classList.remove('hidden');
    if (aiOutputText) {
      aiOutputText.innerHTML = `<em>✨ Preparing AI request for: "${escapeHtml(userPrompt)}"...</em>`;
    }

    setPipelineStep(1);
    startStatusTicker();

    // Establish long-lived port connection to Service Worker
    const port = chrome.runtime.connect({ name: 'ai_stream' });

    port.postMessage({
      type: 'START_AI_COMMAND',
      prompt: userPrompt,
      scope: scopeSelect.value
    });

    port.onMessage.addListener(async (msg) => {
      if (msg.type === 'STATUS') {
        setPipelineStep(msg.step || 1);
        if (msg.stage === 'FALLBACK') {
          if (aiStatusDot) aiStatusDot.className = 'status-dot fallback';
          if (aiStatusBadge) aiStatusBadge.textContent = 'Fallback Mode';
        }
        if (tickerText && msg.message) {
          tickerText.textContent = msg.message;
        }
      } else if (msg.type === 'STREAM_CHUNK') {
        setPipelineStep(3);
        if (aiStatusDot) aiStatusDot.className = 'status-dot active-stream';
        currentTokenCount = Math.max(currentTokenCount + 1, Math.round(msg.rawLength / 4));
        if (aiOutputText) {
          aiOutputText.innerHTML = `<span class="source-badge nano">🤖 Gemini Nano</span> <strong>Streaming:</strong><br/><code>${escapeHtml(msg.chunkText)}</code>`;
          aiOutputBox.scrollTop = aiOutputBox.scrollHeight;
        }
      } else if (msg.type === 'COMPLETE') {
        stopStatusTicker();
        setPipelineStep(4);
        btnAiSend.disabled = false;

        const isFallback = !!msg.isFallback;
        console.log('[Popup AI Stream COMPLETE]', msg);
        if (isFallback) {
          console.warn('[Popup AI Fallback Triggered Reason]:', msg.fallbackReason);
          console.warn('[Popup AI Fallback Raw LLM Output Was]:', msg.rawLlmResponse);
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

        if (msg.action === 'filter' && msg.filterTerm) {
          searchInput.value = msg.filterTerm;
        } else if (msg.action === 'answer' || msg.action === 'summarize' || !msg.filterTerm) {
          if (searchInput.value) {
            searchInput.value = '';
          }
        }

        if (msg.requiresConfirmation && msg.targetTabs && msg.targetTabs.length > 0) {
          showInlineConfirmationCard(msg);
          showToast(`Confirmation required for ${msg.targetTabs.length} tab(s)`);
        } else if (msg.actionSummary) {
          showToast(msg.actionSummary);
        } else {
          showToast('AI Action completed!');
        }

        // Save AI state to local storage so re-opening popup preserves AI result & confirmation card
        saveActiveAiState({
          userPrompt: userPrompt,
          explanation: msg.explanation,
          isFallback: isFallback,
          fallbackReason: msg.fallbackReason,
          requiresConfirmation: msg.requiresConfirmation,
          targetTabs: msg.targetTabs,
          domainBreakdown: msg.domainBreakdown
        });

        // Highlight pipeline step 4 completed
        setTimeout(() => {
          pipelineSteps.forEach(el => el && el.classList.add('completed'));
        }, 300);

        await refresh();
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

  const sortSelect = document.getElementById('sort-select');
  if (sortSelect) {
    sortSelect.addEventListener('change', () => {
      if (currentExportData) {
        renderUI(currentExportData, searchInput.value);
      }
    });
  }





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

  // Inline Confirmation Card Engine for Tab Closure
  const aiConfirmCard = document.getElementById('ai-confirm-card');
  const confirmBadgeCount = document.getElementById('confirm-badge-count');
  const confirmCardSummary = document.getElementById('confirm-card-summary');
  const inlineDomainBreakdown = document.getElementById('inline-domain-breakdown');
  const inlineTabsList = document.getElementById('inline-tabs-list');
  const btnInlineConfirm = document.getElementById('btn-inline-confirm');
  const btnInlineCancel = document.getElementById('btn-inline-cancel');

  let pendingCloseTabIds = [];

  function showInlineConfirmationCard(data) {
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

    // Render Preview Tab List
    if (inlineTabsList) {
      inlineTabsList.innerHTML = '';
      for (const tab of data.targetTabs) {
        const item = document.createElement('div');
        item.className = 'close-tab-item';
        item.innerHTML = `
          <span class="close-tab-title" title="${escapeHtml(tab.title)}">${escapeHtml(tab.title)}</span>
          <span class="close-tab-domain" title="${escapeHtml(tab.url)}">🌐 ${escapeHtml(tab.domain)}</span>
        `;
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

  function hideInlineConfirmationCard() {
    if (aiConfirmCard) {
      aiConfirmCard.classList.add('hidden');
    }
    pendingCloseTabIds = [];
  }

  if (btnInlineCancel) {
    btnInlineCancel.addEventListener('click', () => {
      hideInlineConfirmationCard();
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
          await chrome.tabs.remove(pendingCloseTabIds);
          showToast(`Closed ${pendingCloseTabIds.length} tab(s)!`);
          hideInlineConfirmationCard();
          await clearActiveAiState();
          await refresh();
        } catch (err) {
          console.error('Failed to close tabs:', err);
          showToast('Failed to close tabs');
        } finally {
          btnInlineConfirm.disabled = false;
        }
      }
    });
  }

  // Pop-Out Standalone Window Handler
  const btnPopoutWindow = document.getElementById('btn-popout-window');
  if (btnPopoutWindow) {
    btnPopoutWindow.addEventListener('click', () => {
      chrome.windows.create({
        url: chrome.runtime.getURL('popup/popup.html'),
        type: 'popup',
        width: 480,
        height: 720
      });
      window.close();
    });
  }

  // Save active AI state to local storage to prevent state loss when popup closes
  async function saveActiveAiState(payload) {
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

  async function clearActiveAiState() {
    try {
      await chrome.storage.local.remove('active_ai_state');
    } catch (err) {
      console.warn('Failed to clear active AI state:', err);
    }
  }

  async function restoreActiveAiState() {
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
      setPipelineStep(4);
      stopStatusTicker();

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

      if (state.requiresConfirmation && state.targetTabs && state.targetTabs.length > 0) {
        showInlineConfirmationCard(state);
      }
    } catch (err) {
      console.warn('Failed to restore active AI state:', err);
    }
  }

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
