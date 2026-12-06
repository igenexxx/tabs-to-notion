/**
 * Background Tab & Tab Group Restoration Engine
 */

import { normalizeTabUrl } from '../utils/tab-dedupe.js';
import { normalizeGroupMetadata } from '../utils/vault-storage.js';

const recentlyRestoredUrls = new Map();
const RECENT_RESTORE_TTL_MS = 15000;

export function markUrlRecentlyRestored(rawUrl, nowMs = Date.now()) {
  const norm = normalizeTabUrl(rawUrl);
  if (!norm) return;
  recentlyRestoredUrls.set(norm, nowMs + RECENT_RESTORE_TTL_MS);
}

export function isRecentlyRestoredUrl(rawUrl, nowMs = Date.now()) {
  const norm = normalizeTabUrl(rawUrl);
  if (!norm) return false;
  const exp = recentlyRestoredUrls.get(norm);
  if (!exp) return false;
  if (nowMs > exp) {
    recentlyRestoredUrls.delete(norm);
    return false;
  }
  return true;
}

export function isRestorableUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const u = new URL(rawUrl.trim());
    return u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'file:';
  } catch {
    return false;
  }
}

async function resolveTargetWindowId(windowTarget, explicitWindowId, chromeApi) {
  if (explicitWindowId != null) return explicitWindowId;
  if (windowTarget !== 'new' && chromeApi?.windows?.getLastFocused) {
    try {
      const win = await chromeApi.windows.getLastFocused();
      if (win && win.id != null) return win.id;
    } catch {}
  }
  return undefined;
}

/**
 * Restores a single saved tab and re-attaches it to its original Tab Group
 * (matching existing group by title+color in the target window, or creating it).
 */
export async function restoreSingleTab(item, options = {}, chromeApi = globalThis.chrome) {
  if (!item || !isRestorableUrl(item.url)) {
    return {
      ok: false,
      reason: 'Restricted or invalid browser URL cannot be restored programmatically.'
    };
  }

  const active = Boolean(options.active);
  const windowTarget = options.windowTarget || 'current';
  const preserveGroup = options.preserveGroup !== false;

  markUrlRecentlyRestored(item.url);

  let createdTab = null;
  if (windowTarget === 'new' && chromeApi?.windows?.create) {
    const win = await chromeApi.windows.create({
      url: item.url,
      focused: true
    });
    createdTab = win?.tabs?.[0] || null;
    if (createdTab && item.pinned && chromeApi?.tabs?.update) {
      createdTab = await chromeApi.tabs.update(createdTab.id, { pinned: true });
    }
  } else {
    const windowId = await resolveTargetWindowId(windowTarget, options.windowId, chromeApi);
    const createProps = {
      url: item.url,
      active,
      pinned: Boolean(item.pinned)
    };
    if (windowId != null) {
      createProps.windowId = windowId;
    }
    createdTab = await chromeApi.tabs.create(createProps);
  }

  if (!createdTab || createdTab.id == null) {
    return { ok: false, reason: 'Failed to create browser tab.' };
  }

  let appliedGroupId = null;
  const normGroup = normalizeGroupMetadata(item.group, createdTab.windowId);

  if (preserveGroup && normGroup && !item.pinned && typeof chromeApi?.tabs?.group === 'function') {
    try {
      let existingMatch = null;
      if (typeof chromeApi?.tabGroups?.query === 'function' && createdTab.windowId != null) {
        const openGroups = await chromeApi.tabGroups.query({ windowId: createdTab.windowId });
        existingMatch = openGroups.find(
          g => (g.title || '') === normGroup.title && (g.color || 'grey') === normGroup.color
        );
      }

      if (existingMatch && existingMatch.id != null) {
        appliedGroupId = await chromeApi.tabs.group({
          groupId: existingMatch.id,
          tabIds: [createdTab.id]
        });
      } else {
        const groupOpts = { tabIds: [createdTab.id] };
        if (createdTab.windowId != null) {
          groupOpts.createProperties = { windowId: createdTab.windowId };
        }
        appliedGroupId = await chromeApi.tabs.group(groupOpts);
        if (typeof chromeApi?.tabGroups?.update === 'function') {
          await chromeApi.tabGroups.update(appliedGroupId, {
            title: normGroup.title,
            color: normGroup.color,
            collapsed: false
          });
        }
      }
    } catch (groupErr) {
      console.warn('[Tab Restorer] Failed to restore group for single tab:', groupErr);
    }
  }

  return {
    ok: true,
    tabId: createdTab.id,
    windowId: createdTab.windowId ?? null,
    grouped: appliedGroupId != null,
    groupId: appliedGroupId
  };
}

/**
 * Restores a batch of saved tabs (full snapshot, group, or AI-matched subset),
 * faithfully reconstructing Chrome Tab Groups (title, color, collapsed state).
 */
export async function restoreTabsBatch(items = [], options = {}, chromeApi = globalThis.chrome) {
  const windowTarget = options.windowTarget || 'current';
  const preserveGroups = options.preserveGroups !== false;

  const restorableItems = [];
  let skippedCount = 0;

  for (const item of items) {
    if (item && isRestorableUrl(item.url)) {
      restorableItems.push(item);
      markUrlRecentlyRestored(item.url);
    } else {
      skippedCount += 1;
    }
  }

  if (restorableItems.length === 0) {
    return {
      restoredCount: 0,
      restoredGroupsCount: 0,
      skippedCount,
      windowId: null
    };
  }

  let targetWindowId = await resolveTargetWindowId(windowTarget, options.windowId, chromeApi);
  const createdPairs = [];
  let startIdx = 0;

  if (windowTarget === 'new' && typeof chromeApi?.windows?.create === 'function') {
    const firstItem = restorableItems[0];
    try {
      const newWin = await chromeApi.windows.create({
        url: firstItem.url,
        focused: true
      });
      targetWindowId = newWin?.id ?? null;
      let firstTab = newWin?.tabs?.[0] || null;
      if (firstTab && firstTab.id != null) {
        if (firstItem.pinned && typeof chromeApi?.tabs?.update === 'function') {
          firstTab = await chromeApi.tabs.update(firstTab.id, { pinned: true });
        }
        createdPairs.push({ item: firstItem, tab: firstTab });
        startIdx = 1;
      }
    } catch (winErr) {
      console.warn('[Tab Restorer] Failed to create new window, falling back to current:', winErr);
    }
  }

  for (let i = startIdx; i < restorableItems.length; i++) {
    const item = restorableItems[i];
    try {
      const createProps = {
        url: item.url,
        active: false,
        pinned: Boolean(item.pinned)
      };
      if (targetWindowId != null) {
        createProps.windowId = targetWindowId;
      }
      const createdTab = await chromeApi.tabs.create(createProps);
      if (createdTab && createdTab.id != null) {
        if (targetWindowId == null && createdTab.windowId != null) {
          targetWindowId = createdTab.windowId;
        }
        createdPairs.push({ item, tab: createdTab });
      } else {
        skippedCount += 1;
      }
    } catch (tabErr) {
      console.warn('[Tab Restorer] Skipping failed tab creation:', item.url, tabErr);
      skippedCount += 1;
    }
  }

  let restoredGroupsCount = 0;

  if (preserveGroups && typeof chromeApi?.tabs?.group === 'function') {
    const groupBuckets = new Map();

    for (const { item, tab } of createdPairs) {
      if (item.pinned || !item.group) continue;
      const normGroup = normalizeGroupMetadata(item.group, item.windowId);
      if (!normGroup) continue;

      const bucketKey = `${item.snapshotId || 'snap'}::${normGroup.groupKey}`;
      if (!groupBuckets.has(bucketKey)) {
        groupBuckets.set(bucketKey, {
          group: normGroup,
          tabIds: []
        });
      }
      groupBuckets.get(bucketKey).tabIds.push(tab.id);
    }

    for (const bucket of groupBuckets.values()) {
      if (bucket.tabIds.length === 0) continue;
      try {
        const groupOpts = { tabIds: bucket.tabIds };
        if (targetWindowId != null) {
          groupOpts.createProperties = { windowId: targetWindowId };
        }
        const newGroupId = await chromeApi.tabs.group(groupOpts);
        if (typeof chromeApi?.tabGroups?.update === 'function') {
          await chromeApi.tabGroups.update(newGroupId, {
            title: bucket.group.title,
            color: bucket.group.color,
            collapsed: Boolean(bucket.group.collapsed)
          });
        }
        restoredGroupsCount += 1;
      } catch (grpErr) {
        console.warn('[Tab Restorer] Failed to reconstruct tab group:', bucket.group.title, grpErr);
      }
    }
  }

  return {
    restoredCount: createdPairs.length,
    restoredGroupsCount,
    skippedCount,
    windowId: targetWindowId ?? null
  };
}
