/**
 * Multilingual Intent Parser Fallback
 */

import { extractDomain } from '../utils/domain-utils.js';

export async function fallbackIntentParser(userPrompt, tabs) {
  const promptLower = (userPrompt || '').toLowerCase();

  // Oldest tabs / tabs open longest (e.g. "какие вкладки висят дольше всего", "oldest tabs", "open longest")
  if (promptLower.includes('дольше') || promptLower.includes('висят') || promptLower.includes('давние') || promptLower.includes('старые') || promptLower.includes('oldest') || promptLower.includes('longest')) {
    try {
      const allStorage = await chrome.storage.local.get(null);
      const nowMs = Date.now();
      const tabAges = tabs.map(t => {
        const meta = allStorage[`tab_meta_${t.id}`] || {};
        const createdIso = meta.createdAt || new Date().toISOString();
        const createdMs = new Date(createdIso).getTime();
        const ageMinutes = Math.max(0, Math.round((nowMs - createdMs) / (1000 * 60)));
        return {
          title: t.title || 'Untitled',
          domain: extractDomain(t.url),
          ageMinutes
        };
      });

      tabAges.sort((a, b) => b.ageMinutes - a.ageMinutes);
      const topOldest = tabAges.slice(0, 5);

      const itemsStr = topOldest.map((t, idx) => {
        let ageStr = `${t.ageMinutes}m`;
        if (t.ageMinutes >= 1440) ageStr = `${(t.ageMinutes / 1440).toFixed(1)}d`;
        else if (t.ageMinutes >= 60) ageStr = `${(t.ageMinutes / 60).toFixed(1)}h`;
        return `${idx + 1}. ${t.title.slice(0, 30)} (${t.domain}) - open ${ageStr}`;
      }).join(', ');

      return {
        action: 'answer',
        filterTerm: null,
        explanation: `Top open tabs (longest active): ${itemsStr}`
      };
    } catch (err) {
      console.warn('Failed to calculate tab age analytics in fallback:', err);
    }
  }

  // Tab grouping
  if ((promptLower.includes('group') || promptLower.includes('групп')) && (promptLower.includes('domain') || promptLower.includes('host') || promptLower.includes('домен'))) {
    return {
      action: 'group_by_domain',
      filterTerm: null,
      explanation: 'Grouped all open tabs by their domain name.'
    };
  }

  // Close specific tabs or duplicates (English + Russian)
  const isCloseCmd = promptLower.includes('close') || promptLower.includes('remove') || promptLower.includes('delete') ||
                     promptLower.includes('закр') || promptLower.includes('удал') || promptLower.includes('убер') || promptLower.includes('очист');

  if (isCloseCmd) {
    if (promptLower.includes('duplicate') || promptLower.includes('same') || promptLower.includes('дублик') || promptLower.includes('повтор')) {
      const seenUrls = new Set();
      const duplicateIds = [];
      for (const t of tabs) {
        if (t.url && seenUrls.has(t.url)) {
          duplicateIds.push(t.id);
        } else if (t.url) {
          seenUrls.add(t.url);
        }
      }
      return {
        action: 'close_duplicates',
        tabIds: duplicateIds,
        filterTerm: null,
        explanation: duplicateIds.length > 0 
          ? `Found ${duplicateIds.length} duplicate tab(s) ready to close.` 
          : 'No duplicate tabs were found across open windows.'
      };
    }

    // Extract match keyword (e.g. "close tabs with gmail", "можешь закрыть все табки gmail?")
    const matchTerm = promptLower
      .replace(/^(could you please |please |can you |would you |можешь |пожалуйста |закрой |закрыть |удали |удалить |убрать |delete |close |remove )+/gi, '')
      .replace(/(все|всех|всеми|табки|табок|вкладки|вкладок|tabs?|with|matching|about|on|for)+/gi, '')
      .trim();

    if (matchTerm) {
      const matchingTabs = tabs.filter(t => {
        const domain = extractDomain(t.url).toLowerCase();
        const title = (t.title || '').toLowerCase();
        const url = (t.url || '').toLowerCase();
        return domain.includes(matchTerm) || title.includes(matchTerm) || url.includes(matchTerm);
      });
      const matchingIds = matchingTabs.map(t => t.id);

      return {
        action: 'close_tabs',
        tabIds: matchingIds,
        filterTerm: null,
        explanation: matchingIds.length > 0
          ? `Found ${matchingIds.length} tab(s) matching "${matchTerm}".`
          : `No open tabs found matching "${matchTerm}".`
      };
    }
  }

  // Domain analytics (e.g. "most used domain", "самый популярный домен")
  if (promptLower.includes('most used') || promptLower.includes('top domain') || promptLower.includes('popular') || promptLower.includes('самый') || promptLower.includes('частый') || promptLower.includes('популяр')) {
    const domainCounts = new Map();
    for (const t of tabs) {
      const d = extractDomain(t.url);
      domainCounts.set(d, (domainCounts.get(d) || 0) + 1);
    }

    let topDomain = 'none';
    let maxCount = 0;
    for (const [domain, count] of domainCounts.entries()) {
      if (count > maxCount) {
        maxCount = count;
        topDomain = domain;
      }
    }

    const pct = tabs.length > 0 ? Math.round((maxCount / tabs.length) * 100) : 0;
    return {
      action: 'answer',
      filterTerm: null,
      explanation: `The most used domain is "${topDomain}" with ${maxCount} open tab(s) (${pct}% of total tabs).`
    };
  }

  // Keyword tab count questions (e.g. "how many tabs I have with gmail", "сколько вкладок с gmail")
  if (promptLower.includes('how many') || promptLower.includes('сколько') || promptLower.includes('count')) {
    const matchTerm = promptLower
      .replace(/^(how many|сколько|count|number of)+/gi, '')
      .replace(/(tabs|in total|have|i have|open|there|with|matching|about|on|for|вкладок|табок|вкладки)+/gi, '')
      .replace(/\?/g, '')
      .trim();

    if (matchTerm) {
      const matchingCount = tabs.filter(t => {
        const domain = extractDomain(t.url).toLowerCase();
        const title = (t.title || '').toLowerCase();
        const url = (t.url || '').toLowerCase();
        return domain.includes(matchTerm) || title.includes(matchTerm) || url.includes(matchTerm);
      }).length;

      return {
        action: 'answer',
        filterTerm: matchTerm,
        explanation: `You currently have ${matchingCount} open tab(s) matching "${matchTerm}".`
      };
    }
  }

  // Summary or count questions
  if (promptLower.includes('status') || promptLower.includes('summarize') || promptLower.includes('summary')) {
    const domainCounts = new Set(tabs.map(t => extractDomain(t.url))).size;
    return {
      action: 'answer',
      filterTerm: null,
      explanation: `Currently managing ${tabs.length} open tab(s) across ${domainCounts} unique domain(s).`
    };
  }

  // Explicit filter/search commands
  if (promptLower.startsWith('filter ') || promptLower.startsWith('search ') || promptLower.startsWith('find ')) {
    const term = promptLower.replace(/^(filter|search|find)\s*/, '').trim();
    return {
      action: 'filter',
      filterTerm: term,
      explanation: `Filtered preview for "${term}".`
    };
  }

  // General analytical answer fallback for any other questions
  const domainCounts = new Map();
  for (const t of tabs) {
    const d = extractDomain(t.url);
    domainCounts.set(d, (domainCounts.get(d) || 0) + 1);
  }
  let topDomain = 'none';
  let maxCount = 0;
  for (const [domain, count] of domainCounts.entries()) {
    if (count > maxCount) {
      maxCount = count;
      topDomain = domain;
    }
  }

  return {
    action: 'answer',
    filterTerm: null,
    explanation: `Analyzed ${tabs.length} open tab(s). Top domain is "${topDomain}" with ${maxCount} tab(s).`
  };
}
