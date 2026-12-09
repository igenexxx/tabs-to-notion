/**
 * Deterministic Resolver Mapping Typed FunctionGemma Tool Calls to Extension Actions
 */

import { extractDomain } from '../utils/domain-utils.js';
import { expandDomainQueryTerms } from '../utils/ml-schema.js';
import { findDuplicateTabs } from '../utils/tab-dedupe.js';
import { evaluateStaleStatus } from '../utils/tab-diagnostics.js';
import { getCachedResourceProfile } from './resource-probe.js';

function matchTabsByQuery(tabs, query) {
  const terms = expandDomainQueryTerms(query);
  if (terms.length === 0) return [];
  return tabs.filter((t) => {
    const dom = extractDomain(t.url).toLowerCase();
    const title = String(t.title || '').toLowerCase();
    const url = String(t.url || '').toLowerCase();
    return terms.some((term) => dom.includes(term) || title.includes(term) || url.includes(term));
  });
}

function formatDurationMinutes(mins) {
  if (mins >= 1440) return `${(mins / 1440).toFixed(1)}d`;
  if (mins >= 60) return `${(mins / 60).toFixed(1)}h`;
  return `${mins}m`;
}

function resolveAnalyzeTabs(args, tabs, metaMap) {
  const metric = args?.metric || 'summary';
  const query = args?.query ? String(args.query).trim() : '';

  if (metric === 'count' && query) {
    const matched = matchTabsByQuery(tabs, query);
    const terms = expandDomainQueryTerms(query);
    const filterTerm = matched.length > 0 && terms.length > 1
      ? (extractDomain(matched[0].url).toLowerCase().includes(terms[1]) ? terms[1] : query)
      : query;
    return {
      action: 'answer',
      filterTerm,
      tabIds: matched.map((t) => t.id),
      explanation: `You currently have ${matched.length} open tab(s) matching "${query}".`
    };
  }

  if (metric === 'oldest') {
    const nowMs = Date.now();
    const ranked = tabs.map((t) => {
      const meta = metaMap?.get?.(t.id) || {};
      const createdMs = new Date(meta.createdAt || nowMs).getTime();
      const mins = Math.max(0, Math.round((nowMs - createdMs) / 60000));
      return { title: (t.title || 'Untitled').slice(0, 40), domain: extractDomain(t.url), mins };
    }).sort((a, b) => b.mins - a.mins).slice(0, 5);

    const listStr = ranked
      .map((item, idx) => `${idx + 1}. "${item.title}" (${item.domain}, ${formatDurationMinutes(item.mins)})`)
      .join(' | ');
    return {
      action: 'answer',
      filterTerm: null,
      tabIds: [],
      explanation: ranked.length > 0 ? `Oldest open tabs: ${listStr}` : 'No open tabs found.'
    };
  }

  if (metric === 'top_domains') {
    const counts = new Map();
    for (const t of tabs) {
      const d = extractDomain(t.url);
      counts.set(d, (counts.get(d) || 0) + 1);
    }
    let topDom = 'none';
    let topCount = 0;
    for (const [d, c] of counts.entries()) {
      if (c > topCount) {
        topDom = d;
        topCount = c;
      }
    }
    const pct = tabs.length > 0 ? Math.round((topCount / tabs.length) * 100) : 0;
    return {
      action: 'answer',
      filterTerm: null,
      tabIds: [],
      explanation: `The most used domain is "${topDom}" with ${topCount} open tab(s) (${pct}% of total tabs).`
    };
  }

  const domainCount = new Set(tabs.map((t) => extractDomain(t.url))).size;
  return {
    action: 'answer',
    filterTerm: null,
    tabIds: [],
    explanation: `Currently managing ${tabs.length} open tab(s) across ${domainCount} unique domain(s).`
  };
}

function resolveCloseTabs(args, tabs, metaMap) {
  const mode = args?.mode || 'keyword';
  const query = args?.query ? String(args.query).trim() : '';

  if (mode === 'duplicates') {
    const { duplicateIds } = findDuplicateTabs(tabs);
    return {
      action: 'close_duplicates',
      tabIds: duplicateIds,
      filterTerm: null,
      explanation: duplicateIds.length > 0
        ? `Found ${duplicateIds.length} duplicate tab(s) ready to close (originals preserved).`
        : 'No duplicate tabs found across open windows.'
    };
  }

  if (mode === 'stale') {
    const nowMs = Date.now();
    const staleTabs = tabs.filter((t) =>
      evaluateStaleStatus(t, metaMap?.get?.(t.id) || {}, nowMs, 24).isStale
    );
    return {
      action: 'close_tabs',
      tabIds: staleTabs.map((t) => t.id),
      filterTerm: null,
      explanation: staleTabs.length > 0
        ? `Found ${staleTabs.length} stale tab(s) inactive for over 24h ready to close.`
        : 'No stale tabs over 24h found to close.'
    };
  }

  const matched = matchTabsByQuery(tabs, query);
  return {
    action: 'close_tabs',
    tabIds: matched.map((t) => t.id),
    filterTerm: query || null,
    explanation: matched.length > 0
      ? `Found ${matched.length} tab(s) matching "${query}" ready to close.`
      : `No open tabs found matching "${query}".`
  };
}

/**
 * Resolves a parsed FunctionGemma tool call against live browser tabs deterministically.
 */
export function resolveToolCallToAiResult(toolCall, userPrompt, tabs = [], metaMap = new Map()) {
  if (!toolCall || !toolCall.toolName) return null;
  const { toolName, args = {} } = toolCall;

  switch (toolName) {
    case 'group_tabs': {
      const strategy = args.strategy === 'domain' ? 'domain' : 'semantic';
      if (strategy === 'domain') {
        return {
          action: 'group_by_domain',
          tabIds: [],
          filterTerm: null,
          explanation: 'Grouping open tabs into browser groups by domain.'
        };
      }
      return {
        action: 'group_smart',
        tabIds: [],
        filterTerm: null,
        explanation: 'Prepared Smart Tab Groups preview. Review categories and apply below.'
      };
    }

    case 'close_tabs':
      return resolveCloseTabs(args, tabs, metaMap);

    case 'filter_tabs': {
      const category = args.category || 'all';
      const query = args.query ? String(args.query).trim() : null;
      if (category === 'stale') {
        const nowMs = Date.now();
        const staleIds = tabs
          .filter((t) => evaluateStaleStatus(t, metaMap?.get?.(t.id) || {}, nowMs, 24).isStale)
          .map((t) => t.id);
        return {
          action: 'filter_stale',
          tabIds: staleIds,
          filterTerm: null,
          explanation: `Showing ${staleIds.length} stale tab(s) inactive for over 24h.`
        };
      }
      if (category === 'heavy') {
        const heavyIds = tabs
          .filter((t) => getCachedResourceProfile(t.id)?.isHeavy)
          .map((t) => t.id);
        return {
          action: 'filter_heavy',
          tabIds: heavyIds,
          filterTerm: null,
          explanation: `Highlighted ${heavyIds.length} heavy memory tab(s).`
        };
      }
      const matched = query ? matchTabsByQuery(tabs, query) : tabs;
      return {
        action: 'filter',
        tabIds: matched.map((t) => t.id),
        filterTerm: query,
        explanation: query
          ? `Found ${matched.length} tab(s) matching "${query}".`
          : 'Showing all open tabs.'
      };
    }

    case 'discard_tabs': {
      const query = args.query ? String(args.query).trim() : '';
      const pool = query ? matchTabsByQuery(tabs, query) : tabs;
      const heavyOnly = Boolean(args.heavy_only);
      let candidates = pool.filter((t) => !t.active && !t.audible && !t.discarded);
      if (heavyOnly) {
        const heavySubset = candidates.filter((t) => getCachedResourceProfile(t.id)?.isHeavy);
        if (heavySubset.length > 0) candidates = heavySubset;
      }
      return {
        action: 'discard_tabs',
        tabIds: candidates.map((t) => t.id),
        filterTerm: query || null,
        explanation: candidates.length > 0
          ? `Unloading ${candidates.length} tab(s) from RAM while keeping them in the tab bar.`
          : 'No inactive tabs available to discard right now.'
      };
    }

    case 'analyze_tabs':
      return resolveAnalyzeTabs(args, tabs, metaMap);

    case 'search_vault':
      return {
        action: args.action === 'restore' ? 'restore_vault' : 'filter_vault',
        query: args.query || '',
        pinnedOnly: Boolean(args.pinned_only),
        filterTerm: args.query || null,
        tabIds: [],
        explanation: args.query
          ? `Searching Chrome Storage Vault for "${args.query}".`
          : 'Searching Chrome Storage Vault.'
      };

    default:
      return null;
  }
}
