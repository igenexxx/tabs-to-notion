/**
 * UI Renderer for Domain Cards and Tab List Items
 */

import { formatDate, escapeHtml } from '../utils/date-utils.js';
import { sortFlatTabsByAge, sortDomainGroupedTabsByAge } from './sort-engine.js';

export function createTabItemElement(tab, showDomainBadge = false) {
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

export function renderUI(data, options) {
  const {
    filterText = '',
    sortOption = 'domain_default',
    allExpanded = false,
    elements: {
      totalTabsEl,
      totalDomainsEl,
      totalGroupsEl,
      domainCountBadge,
      domainsListEl,
      btnToggleAll
    }
  } = options;

  totalTabsEl.textContent = data.totalTabs;
  totalDomainsEl.textContent = data.totalDomains;
  totalGroupsEl.textContent = data.totalGroups;

  const searchTerm = filterText.trim().toLowerCase();
  domainsListEl.innerHTML = '';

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

    const sortedFlat = sortFlatTabsByAge(filteredFlatTabs);
    domainCountBadge.textContent = `${sortedFlat.length} tab(s) sorted by age`;

    if (sortedFlat.length === 0) {
      domainsListEl.innerHTML = '<div class="empty-state">No matching tabs found.</div>';
      return;
    }

    const flatCard = document.createElement('div');
    flatCard.className = 'domain-card open';

    const itemsContainer = document.createElement('div');
    itemsContainer.className = 'tab-items-container';

    for (const tab of sortedFlat) {
      const item = createTabItemElement(tab, true);
      itemsContainer.appendChild(item);
    }

    flatCard.appendChild(itemsContainer);
    domainsListEl.appendChild(flatCard);
    return;
  }

  // Mode 1 & Mode 2: Domain Card Grouped Rendering
  let domainEntries = Object.entries(data.domains);
  if (sortOption === 'age_grouped') {
    domainEntries = sortDomainGroupedTabsByAge(domainEntries);
  }

  let matchedDomains = 0;

  for (const [domain, tabs] of domainEntries) {
    const filteredTabs = tabs.filter(t => 
      domain.toLowerCase().includes(searchTerm) ||
      t.title.toLowerCase().includes(searchTerm) ||
      t.url.toLowerCase().includes(searchTerm)
    );

    if (filteredTabs.length === 0) continue;
    matchedDomains++;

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
