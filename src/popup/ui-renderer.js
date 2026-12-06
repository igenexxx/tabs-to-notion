/**
 * UI Renderer for Open Tabs (By Domain, By Chrome Tab Group, Stale/Heavy Diagnostics)
 */

import { formatDate, escapeHtml } from '../utils/date-utils.js';
import {
  sortFlatTabsByAge,
  sortDomainGroupedTabsByAge,
  sortFlatTabsByIdle,
  sortFlatTabsByResourceWeight
} from './sort-engine.js';

export function createTabItemElement(tab, options = {}) {
  const {
    showDomainBadge = false,
    showGroupBadge = true,
    onDiscardTab = null,
    onCloseTab = null
  } = options;

  const item = document.createElement('div');
  item.className = 'tab-item';

  const groupPillHtml = showGroupBadge && tab.group ? `
    <span class="group-pill color-${escapeHtml(tab.group.color)}" title="Tab Group: ${escapeHtml(tab.group.title)}${tab.group.collapsed ? ' (collapsed)' : ''}">
      <span class="group-dot"></span>
      ${escapeHtml(tab.group.title)}
    </span>
  ` : '';

  const domainBadgeHtml = showDomainBadge ? `
    <span class="badge" style="font-size:9px;">🌐 ${escapeHtml(tab.domain)}</span>
  ` : '';

  const pinIcon = tab.pinned ? '📌 ' : '';
  const activeIcon = tab.active ? '🟢 ' : '';
  const createdDateFormatted = formatDate(tab.createdAt);

  const staleHtml = (tab.isStale || tab.showIdleAlways)
    ? `<span class="tab-stale-pill" title="Inactive duration">🕸️ ${escapeHtml(tab.idleLabel || '')}</span>`
    : '';

  const resBadge = tab.resource?.badge
    ? `<span class="tab-resource-pill ${escapeHtml(tab.resource.level || 'light')}" title="Tab resource telemetry">${escapeHtml(tab.resource.badge)}</span>`
    : '';

  const canDiscard = Boolean(tab.resource?.isDiscardable && onDiscardTab);
  const discardBtnHtml = canDiscard
    ? `<button class="btn-mini-action" data-act="discard" title="Unload from RAM (keeps tab in group)">💤</button>`
    : '';
  const closeBtnHtml = onCloseTab
    ? `<button class="btn-mini-action danger" data-act="close" title="Close tab">✕</button>`
    : '';

  item.innerHTML = `
    <div class="tab-title-line">
      <span class="tab-title" title="${escapeHtml(tab.title)}">${pinIcon}${activeIcon}${escapeHtml(tab.title)}</span>
      <div style="display:flex;align-items:center;gap:4px;flex-shrink:0;">
        ${domainBadgeHtml}
        ${groupPillHtml}
      </div>
    </div>
    <div class="tab-url" title="${escapeHtml(tab.url)}">${escapeHtml(tab.url)}</div>
    <div class="tab-meta-line">
      <div class="tab-badges-wrap">
        <span class="tab-age-pill" title="Created: ${escapeHtml(createdDateFormatted)}">⏳ ${escapeHtml(tab.openedAgo)}</span>
        ${staleHtml}
        ${resBadge}
      </div>
      <div class="tab-row-actions">
        ${discardBtnHtml}
        ${closeBtnHtml}
      </div>
    </div>
  `;

  const discardBtn = item.querySelector('[data-act="discard"]');
  if (discardBtn && onDiscardTab) {
    discardBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      onDiscardTab(tab);
    });
  }

  const closeBtn = item.querySelector('[data-act="close"]');
  if (closeBtn && onCloseTab) {
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      onCloseTab(tab);
    });
  }

  // Click tab item to switch active tab and focus window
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

  return item;
}

function matchesTabFilter(tab, searchTerm, diagFilter) {
  if (diagFilter === 'stale' && !tab.isStale) return false;
  if (diagFilter === 'heavy' && !tab.resource?.isHeavy) return false;
  if (!searchTerm) return true;

  const groupTitle = tab.group?.title ? tab.group.title.toLowerCase() : '';
  return (
    tab.domain.toLowerCase().includes(searchTerm) ||
    tab.title.toLowerCase().includes(searchTerm) ||
    tab.url.toLowerCase().includes(searchTerm) ||
    groupTitle.includes(searchTerm)
  );
}

export function renderUI(data, options) {
  const {
    filterText = '',
    sortOption = 'domain_default',
    diagFilter = 'all',
    allExpanded = false,
    elements: {
      totalTabsEl,
      totalDomainsEl,
      totalStaleEl,
      totalHeavyEl,
      domainCountBadge,
      domainsListEl,
      btnToggleAll
    },
    callbacks = {}
  } = options;

  const allTabsFlat = [];
  for (const tabs of Object.values(data.domains || {})) {
    for (const t of tabs) {
      allTabsFlat.push(t);
    }
  }

  const staleCount = allTabsFlat.filter(t => t.isStale).length;
  const heavyCount = allTabsFlat.filter(t => t.resource?.isHeavy).length;

  if (totalTabsEl) totalTabsEl.textContent = data.totalTabs;
  if (totalDomainsEl) totalDomainsEl.textContent = data.totalDomains;
  if (totalStaleEl) totalStaleEl.textContent = staleCount;
  if (totalHeavyEl) totalHeavyEl.textContent = heavyCount;

  const searchTerm = filterText.trim().toLowerCase();
  domainsListEl.innerHTML = '';

  if (btnToggleAll) {
    btnToggleAll.textContent = allExpanded ? 'Collapse All' : 'Expand All';
  }

  const filteredFlatTabs = allTabsFlat.filter(t => matchesTabFilter(t, searchTerm, diagFilter));

  // Flat Modes: Age Flat, Stale Idle Ranking, Heavy Resource Ranking
  if (sortOption === 'age_flat' || sortOption === 'stale_idle' || sortOption === 'heavy_ram') {
    let sortedFlat = filteredFlatTabs;
    let badgeSuffix = 'sorted by age';

    if (sortOption === 'stale_idle') {
      sortedFlat = sortFlatTabsByIdle(filteredFlatTabs).map(t => ({ ...t, showIdleAlways: true }));
      badgeSuffix = 'sorted by idle time';
    } else if (sortOption === 'heavy_ram') {
      sortedFlat = sortFlatTabsByResourceWeight(filteredFlatTabs);
      badgeSuffix = 'sorted by resource usage';
    } else {
      sortedFlat = sortFlatTabsByAge(filteredFlatTabs);
    }

    domainCountBadge.textContent = `${sortedFlat.length} tab(s) ${badgeSuffix}`;

    if (sortedFlat.length === 0) {
      domainsListEl.innerHTML = '<div class="empty-state">No matching tabs found.</div>';
      return filteredFlatTabs;
    }

    const flatCard = document.createElement('div');
    flatCard.className = 'domain-card open';

    const itemsContainer = document.createElement('div');
    itemsContainer.className = 'tab-items-container';

    for (const tab of sortedFlat) {
      const item = createTabItemElement(tab, {
        showDomainBadge: true,
        showGroupBadge: true,
        onDiscardTab: callbacks.onDiscardTab,
        onCloseTab: callbacks.onCloseTab
      });
      itemsContainer.appendChild(item);
    }

    flatCard.appendChild(itemsContainer);
    domainsListEl.appendChild(flatCard);
    return filteredFlatTabs;
  }

  // Group Mode: Grouped by Chrome Tab Groups
  if (sortOption === 'tab_group') {
    const groupBuckets = new Map();
    const ungroupedTabs = [];

    for (const tab of filteredFlatTabs) {
      if (tab.group) {
        const key = tab.group.groupKey || `${tab.group.windowId}:${tab.group.id}`;
        if (!groupBuckets.has(key)) {
          groupBuckets.set(key, { group: tab.group, tabs: [] });
        }
        groupBuckets.get(key).tabs.push(tab);
      } else {
        ungroupedTabs.push(tab);
      }
    }

    if (filteredFlatTabs.length === 0) {
      domainCountBadge.textContent = '0 groups';
      domainsListEl.innerHTML = '<div class="empty-state">No matching tabs or groups found.</div>';
      return filteredFlatTabs;
    }

    const shouldBeOpen = searchTerm.length > 0 || diagFilter !== 'all' || allExpanded;

    for (const { group, tabs } of groupBuckets.values()) {
      const card = document.createElement('div');
      card.className = `domain-card ${shouldBeOpen ? 'open' : ''}`;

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
          <span class="domain-tab-count">${tabs.length} ${tabs.length === 1 ? 'tab' : 'tabs'}</span>
        </div>
      `;
      header.addEventListener('click', () => card.classList.toggle('open'));

      const itemsContainer = document.createElement('div');
      itemsContainer.className = 'tab-items-container';
      for (const tab of tabs) {
        itemsContainer.appendChild(createTabItemElement(tab, {
          showDomainBadge: true,
          showGroupBadge: false,
          onDiscardTab: callbacks.onDiscardTab,
          onCloseTab: callbacks.onCloseTab
        }));
      }

      card.appendChild(header);
      card.appendChild(itemsContainer);
      domainsListEl.appendChild(card);
    }

    if (ungroupedTabs.length > 0) {
      const card = document.createElement('div');
      card.className = `domain-card ${shouldBeOpen ? 'open' : ''}`;
      const header = document.createElement('div');
      header.className = 'domain-header';
      header.innerHTML = `
        <div class="domain-title-group">
          <svg class="chevron-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
            <polyline points="9 18 15 12 9 6"></polyline>
          </svg>
          <span>📄 Ungrouped Tabs</span>
        </div>
        <div class="domain-meta-badge">
          <span class="domain-tab-count">${ungroupedTabs.length} ${ungroupedTabs.length === 1 ? 'tab' : 'tabs'}</span>
        </div>
      `;
      header.addEventListener('click', () => card.classList.toggle('open'));

      const itemsContainer = document.createElement('div');
      itemsContainer.className = 'tab-items-container';
      for (const tab of ungroupedTabs) {
        itemsContainer.appendChild(createTabItemElement(tab, {
          showDomainBadge: true,
          showGroupBadge: false,
          onDiscardTab: callbacks.onDiscardTab,
          onCloseTab: callbacks.onCloseTab
        }));
      }

      card.appendChild(header);
      card.appendChild(itemsContainer);
      domainsListEl.appendChild(card);
    }

    domainCountBadge.textContent = `${groupBuckets.size} group(s)`;
    return filteredFlatTabs;
  }

  // Domain Card Grouped Rendering (Default & Age Grouped)
  let domainEntries = Object.entries(data.domains || {});
  if (sortOption === 'age_grouped') {
    domainEntries = sortDomainGroupedTabsByAge(domainEntries);
  }

  let matchedDomains = 0;
  const shouldBeOpen = searchTerm.length > 0 || diagFilter !== 'all' || allExpanded;

  for (const [domain, tabs] of domainEntries) {
    const filteredTabs = tabs.filter(t => matchesTabFilter(t, searchTerm, diagFilter));
    if (filteredTabs.length === 0) continue;
    matchedDomains++;

    const card = document.createElement('div');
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
      const item = createTabItemElement(tab, {
        showDomainBadge: false,
        showGroupBadge: true,
        onDiscardTab: callbacks.onDiscardTab,
        onCloseTab: callbacks.onCloseTab
      });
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

  return filteredFlatTabs;
}
