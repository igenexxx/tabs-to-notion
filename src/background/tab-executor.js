/**
 * Tab Action Executor & Programmatic ID Enrichment
 */

import { extractDomain } from '../utils/domain-utils.js';
import { findDuplicateTabs, isDuplicateCommand } from '../utils/tab-dedupe.js';
import { discardTabsInBackground } from './resource-probe.js';

export function enrichAiResultTabIds(aiResult, userPrompt, tabs) {
  if (!aiResult) return aiResult;

  const promptLower = (userPrompt || '').toLowerCase();
  const isDuplicateReq = aiResult.action === 'close_duplicates' || isDuplicateCommand(promptLower);

  if (isDuplicateReq) {
    aiResult.action = 'close_duplicates';
    const { duplicateIds } = findDuplicateTabs(tabs);
    aiResult.tabIds = duplicateIds;
    if (duplicateIds.length === 0) {
      aiResult.explanation = 'No duplicate tabs were found across open windows.';
    } else {
      aiResult.explanation = `Found ${duplicateIds.length} duplicate tab(s) ready to close (pinned, active, and grouped originals preserved).`;
    }
    return aiResult;
  }

  if (aiResult.action === 'close_tabs' && (!aiResult.tabIds || aiResult.tabIds.length === 0)) {
    const term = promptLower
      .replace(/^(could you please |please |can you |would you |можешь |пожалуйста |закрой |закрыть |удали |удалить |убрать |убери |delete |close |remove )+/gi, '')
      .replace(/(все|всех|всеми|табки|табок|вкладки|вкладок|tabs?|with|matching|about|on|for)+/gi, '')
      .trim();

    if (term) {
      const matchingTabs = tabs.filter(t => {
        const dom = extractDomain(t.url).toLowerCase();
        const title = (t.title || '').toLowerCase();
        const url = (t.url || '').toLowerCase();
        return dom.includes(term) || title.includes(term) || url.includes(term);
      });
      aiResult.tabIds = matchingTabs.map(t => t.id);
      if (aiResult.tabIds.length > 0) {
        aiResult.explanation = `Found ${aiResult.tabIds.length} tab(s) matching "${term}".`;
      }
    }
  }

  return aiResult;
}

export async function executeAiActionInBackground(aiResult, tabs) {
  if (!aiResult) return '';

  switch (aiResult.action) {
    case 'group_by_domain': {
      // Partition by (domain, windowId) because chrome.tabs.group fails across different windows
      const domainWindowMap = new Map();
      for (const t of tabs) {
        const d = extractDomain(t.url);
        if (d === 'System & Extensions' || d === 'Local Files') continue;
        if (t.pinned) continue;
        const winKey = `${t.windowId ?? 0}::${d}`;
        if (!domainWindowMap.has(winKey)) {
          domainWindowMap.set(winKey, { domain: d, windowId: t.windowId, tabIds: [] });
        }
        domainWindowMap.get(winKey).tabIds.push(t.id);
      }

      let createdGroupsCount = 0;
      for (const { domain, windowId, tabIds } of domainWindowMap.values()) {
        if (tabIds.length >= 2 && chrome.tabs.group) {
          try {
            let groupId;
            try {
              groupId = await chrome.tabs.group({
                tabIds,
                createProperties: windowId != null ? { windowId } : undefined
              });
            } catch {
              groupId = await chrome.tabs.group({ tabIds });
            }
            if (chrome.tabGroups && chrome.tabGroups.update) {
              await chrome.tabGroups.update(groupId, {
                title: domain,
                collapsed: false
              });
            }
            createdGroupsCount++;
          } catch (gErr) {
            console.warn(`Failed to group tabs for domain ${domain}:`, gErr);
          }
        }
      }
      return `Created ${createdGroupsCount} tab group(s) by domain.`;
    }

    case 'close_duplicates': {
      if (aiResult.tabIds && aiResult.tabIds.length > 0) {
        await chrome.tabs.remove(aiResult.tabIds);
        return `Closed ${aiResult.tabIds.length} duplicate tab(s).`;
      }
      return 'No duplicate tabs found to close.';
    }

    case 'close_tabs': {
      if (aiResult.tabIds && aiResult.tabIds.length > 0) {
        await chrome.tabs.remove(aiResult.tabIds);
        return `Closed ${aiResult.tabIds.length} tab(s).`;
      }
      return 'No matching tabs found to close.';
    }

    case 'discard_tabs': {
      const targetIds = Array.isArray(aiResult.tabIds) && aiResult.tabIds.length > 0
        ? aiResult.tabIds
        : tabs.filter(t => !t.active && !t.audible && !t.discarded).map(t => t.id);
      const res = await discardTabsInBackground(targetIds);
      const mbNote = res.freedMb > 0 ? ` (~${res.freedMb} MB freed)` : '';
      return `Discarded ${res.discardedCount} tab(s) from RAM${mbNote}.`;
    }

    case 'filter_stale': {
      return 'Filtered stale (inactive) tabs.';
    }

    case 'filter_heavy': {
      return 'Filtered heavy resource tabs.';
    }

    case 'filter': {
      return aiResult.filterTerm ? `Filtered by "${aiResult.filterTerm}".` : 'Filter reset.';
    }

    default:
      return '';
  }
}
