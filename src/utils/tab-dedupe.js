/**
 * URL Normalization & Priority-Aware Duplicate Tab Detection
 */

const TRACKING_PARAMS = new Set([
  'fbclid',
  'gclid',
  'dclid',
  'gbraid',
  'wbraid',
  'msclkid',
  'twclid',
  'li_fat_id',
  'mc_cid',
  'mc_eid',
  'yclid',
  'igshid',
  '_gl',
  '_ga'
]);

/**
 * Checks whether a query parameter is a known marketing/tracking parameter.
 */
export function isTrackingParam(paramName) {
  const lower = String(paramName || '').toLowerCase();
  return lower.startsWith('utm_') || TRACKING_PARAMS.has(lower);
}

/**
 * Normalizes a tab URL for duplicate comparison:
 * - Strips trailing slashes (e.g. /docs/ -> /docs, chrome://extensions/ -> chrome://extensions)
 * - Removes utm_* and ad click-tracking query parameters while preserving functional query params
 * - Preserves #hash fragments (#section-a !== #section-b)
 */
export function normalizeTabUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';

  try {
    const u = new URL(trimmed);

    for (const key of [...u.searchParams.keys()]) {
      if (isTrackingParam(key)) {
        u.searchParams.delete(key);
      }
    }

    if (u.pathname.length > 1) {
      u.pathname = u.pathname.replace(/\/+$/, '') || '/';
    } else if (
      u.protocol !== 'http:' &&
      u.protocol !== 'https:' &&
      u.protocol !== 'file:' &&
      u.pathname === '/'
    ) {
      u.pathname = '';
    }

    return u.href;
  } catch {
    return trimmed.replace(/\/+$/, '');
  }
}

/**
 * Computes keeper priority score for choosing which tab stays open:
 *   pinned (+4) > active (+2) > inside a tab group (+1) > regular ungrouped (0)
 */
export function getTabKeepPriority(tab) {
  if (!tab) return 0;
  const pinnedScore = tab.pinned ? 4 : 0;
  const activeScore = tab.active ? 2 : 0;
  const inGroup = (tab.groupId != null && tab.groupId !== -1) || Boolean(tab.group);
  const groupScore = inGroup ? 1 : 0;
  return pinnedScore + activeScore + groupScore;
}

/**
 * Finds duplicate tabs grouped by normalized URL, keeping the highest-priority
 * original tab in each group (ties broken by earliest appearance).
 */
export function findDuplicateTabs(tabs = []) {
  const groups = new Map();

  for (const tab of tabs) {
    const normUrl = normalizeTabUrl(tab?.url);
    if (!normUrl) continue;
    if (!groups.has(normUrl)) {
      groups.set(normUrl, []);
    }
    groups.get(normUrl).push(tab);
  }

  const duplicateIdSet = new Set();
  const keptTabIds = [];
  const keeperByDuplicateId = new Map();

  for (const group of groups.values()) {
    if (group.length < 2) continue;

    let keeper = group[0];
    let bestScore = getTabKeepPriority(keeper);

    for (let i = 1; i < group.length; i++) {
      const candidate = group[i];
      const score = getTabKeepPriority(candidate);
      if (score > bestScore) {
        keeper = candidate;
        bestScore = score;
      }
    }

    keptTabIds.push(keeper.id);
    for (const tab of group) {
      if (tab.id !== keeper.id) {
        duplicateIdSet.add(tab.id);
        keeperByDuplicateId.set(tab.id, keeper);
      }
    }
  }

  const duplicateTabs = tabs.filter(t => duplicateIdSet.has(t.id));
  return {
    duplicateIds: duplicateTabs.map(t => t.id),
    duplicateTabs,
    keptTabIds,
    keeperByDuplicateId
  };
}

/**
 * Detects whether a user prompt refers to duplicate tabs (English & Russian, including 'дубли').
 */
export function isDuplicateCommand(prompt) {
  const lower = String(prompt || '').toLowerCase();
  return (
    lower.includes('duplicat') ||
    lower.includes('дубл') ||
    lower.includes('повтор')
  );
}
