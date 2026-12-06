/**
 * Chrome Storage Vault Manager for Session Snapshots & Tab Groups
 */

import { extractDomain } from './domain-utils.js';

export const VAULT_INDEX_KEY = 'vault_snapshots_index';
export const VAULT_SNAPSHOT_PREFIX = 'vault_snapshot_';

const VALID_GROUP_COLORS = new Set([
  'grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'
]);

function getDefaultStorage() {
  if (typeof globalThis.chrome !== 'undefined' && globalThis.chrome?.storage?.local) {
    return globalThis.chrome.storage.local;
  }
  throw new Error('chrome.storage.local is not available');
}

export function normalizeGroupMetadata(rawGroup, fallbackWindowId = null) {
  if (!rawGroup || typeof rawGroup !== 'object') return null;

  const id = rawGroup.id ?? null;
  const windowId = rawGroup.windowId ?? fallbackWindowId ?? null;
  const color = VALID_GROUP_COLORS.has(rawGroup.color) ? rawGroup.color : 'grey';
  const title = rawGroup.title != null && String(rawGroup.title).trim() !== ''
    ? String(rawGroup.title)
    : (id != null ? `Group ${id}` : 'Tab Group');
  const collapsed = Boolean(rawGroup.collapsed);
  const groupKey = rawGroup.groupKey || `${windowId ?? 'w'}:${id ?? `${title}_${color}`}`;

  return {
    groupKey,
    id,
    windowId,
    title,
    color,
    collapsed
  };
}

function summarizeGroupsFromItems(items = []) {
  const groupsMap = new Map();
  for (const item of items) {
    if (!item?.group) continue;
    const g = normalizeGroupMetadata(item.group);
    if (!g) continue;
    if (!groupsMap.has(g.groupKey)) {
      groupsMap.set(g.groupKey, {
        ...g,
        tabCount: 0
      });
    }
    groupsMap.get(g.groupKey).tabCount += 1;
  }
  return Array.from(groupsMap.values());
}

function generateSnapshotId(nowMs = Date.now()) {
  const rand = Math.random().toString(36).slice(2, 6);
  return `snap_${nowMs}_${rand}`;
}

export function formatDefaultSnapshotName(scope = 'all', date = new Date()) {
  const scopeLabel = scope === 'current' ? 'Current Window' : (scope === 'archive' ? 'Archived Tabs' : 'All Windows');
  const datePart = date.toLocaleDateString([], { day: '2-digit', month: '2-digit', year: 'numeric' });
  const timePart = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return `${scopeLabel} · ${datePart} ${timePart}`;
}

/**
 * Converts either currentExportData (or an imported JSON object) into a normalized VaultSnapshot.
 */
export function createSnapshotRecordFromExportData(exportData, options = {}) {
  const now = options.now ? new Date(options.now) : new Date();
  const savedAt = now.toISOString();
  const snapshotId = options.id || generateSnapshotId(now.getTime());
  const scope = options.scope || exportData?.scope || 'all';
  const snapshotName = (options.name && String(options.name).trim())
    ? String(options.name).trim()
    : formatDefaultSnapshotName(scope, now);

  // Build lookup of top-level groups if present
  const topGroupsByKey = new Map();
  if (Array.isArray(exportData?.groups)) {
    for (const g of exportData.groups) {
      const norm = normalizeGroupMetadata(g);
      if (norm) {
        topGroupsByKey.set(norm.groupKey, norm);
        if (norm.id != null) {
          topGroupsByKey.set(`id:${norm.id}`, norm);
        }
      }
    }
  }

  const rawFlatTabs = [];
  if (Array.isArray(exportData?.items)) {
    rawFlatTabs.push(...exportData.items);
  } else if (exportData?.domains && typeof exportData.domains === 'object') {
    for (const [domainKey, domainTabs] of Object.entries(exportData.domains)) {
      if (!Array.isArray(domainTabs)) continue;
      for (const tab of domainTabs) {
        rawFlatTabs.push({ ...tab, domain: tab.domain || domainKey });
      }
    }
  } else if (Array.isArray(exportData?.tabs)) {
    rawFlatTabs.push(...exportData.tabs);
  }

  const items = rawFlatTabs
    .filter(t => t && t.url)
    .map((tab, idx) => {
      let group = normalizeGroupMetadata(tab.group, tab.windowId);
      if (group) {
        const enriched = topGroupsByKey.get(group.groupKey) || (group.id != null ? topGroupsByKey.get(`id:${group.id}`) : null);
        if (enriched) {
          group = {
            ...enriched,
            ...group,
            collapsed: tab.group?.collapsed !== undefined ? Boolean(tab.group.collapsed) : enriched.collapsed
          };
        }
      }

      const domain = tab.domain || extractDomain(tab.url);
      const createdAt = tab.createdAt || exportData?.exportedAt || savedAt;
      const updatedAt = tab.updatedAt || createdAt;
      const lastAccessedAt = tab.lastAccessedAt || updatedAt;

      return {
        itemId: `${snapshotId}:${idx}`,
        snapshotId,
        snapshotName,
        title: tab.title || 'Untitled',
        url: tab.url,
        domain,
        group,
        createdAt,
        updatedAt,
        lastAccessedAt,
        savedAt,
        pinned: Boolean(tab.pinned)
      };
    });

  const groups = summarizeGroupsFromItems(items);
  const uniqueDomains = new Set(items.map(i => i.domain));

  return {
    id: snapshotId,
    name: snapshotName,
    savedAt,
    exportedAt: exportData?.exportedAt || savedAt,
    scope,
    totalTabs: items.length,
    totalDomains: uniqueDomains.size,
    totalGroups: groups.length,
    groups,
    items
  };
}

/**
 * Builds structured export data directly from raw Chrome tabs, tabGroups map, and timestamps map.
 */
export function buildExportDataFromRawTabs(
  rawTabs = [],
  rawGroupsMap = new Map(),
  rawTimestampsMap = new Map(),
  nowIso = new Date().toISOString()
) {
  const domainsObj = {};
  const groupsSummaryMap = new Map();

  for (const tab of rawTabs) {
    if (!tab) continue;
    const domain = extractDomain(tab.url);
    if (!domainsObj[domain]) domainsObj[domain] = [];

    let groupInfo = null;
    if (tab.groupId != null && tab.groupId !== -1 && rawGroupsMap.has(tab.groupId)) {
      const g = rawGroupsMap.get(tab.groupId);
      groupInfo = normalizeGroupMetadata(g, tab.windowId);
      if (groupInfo) {
        if (!groupsSummaryMap.has(groupInfo.groupKey)) {
          groupsSummaryMap.set(groupInfo.groupKey, { ...groupInfo, tabCount: 0 });
        }
        groupsSummaryMap.get(groupInfo.groupKey).tabCount += 1;
      }
    }

    const tsData = rawTimestampsMap.get(tab.id) || {};
    const createdIso = tsData.createdAt || nowIso;
    const updatedIso = tsData.updatedAt || nowIso;
    const lastAccessedIso = tab.lastAccessed ? new Date(tab.lastAccessed).toISOString() : nowIso;

    domainsObj[domain].push({
      id: tab.id,
      windowId: tab.windowId ?? null,
      title: tab.title || 'Untitled',
      url: tab.url || '',
      domain,
      group: groupInfo,
      createdAt: createdIso,
      updatedAt: updatedIso,
      lastAccessedAt: lastAccessedIso,
      pinned: Boolean(tab.pinned),
      active: Boolean(tab.active),
      discarded: Boolean(tab.discarded),
      audible: Boolean(tab.audible)
    });
  }

  const groups = Array.from(groupsSummaryMap.values());
  return {
    exportedAt: nowIso,
    totalDomains: Object.keys(domainsObj).length,
    totalTabs: rawTabs.length,
    totalGroups: groups.length,
    groups,
    domains: domainsObj
  };
}

function toIndexEntry(snapshot) {
  return {
    id: snapshot.id,
    name: snapshot.name,
    savedAt: snapshot.savedAt,
    exportedAt: snapshot.exportedAt,
    scope: snapshot.scope,
    totalTabs: snapshot.totalTabs,
    totalDomains: snapshot.totalDomains,
    totalGroups: snapshot.totalGroups
  };
}

export async function listSnapshotsIndex(storage = getDefaultStorage()) {
  const res = await storage.get(VAULT_INDEX_KEY);
  const list = Array.isArray(res?.[VAULT_INDEX_KEY]) ? res[VAULT_INDEX_KEY] : [];
  return [...list].sort((a, b) => new Date(b.savedAt).getTime() - new Date(a.savedAt).getTime());
}

export async function saveSnapshotFromExportData(exportData, options = {}, storage = getDefaultStorage()) {
  const snapshot = createSnapshotRecordFromExportData(exportData, options);
  const index = await listSnapshotsIndex(storage);
  const filteredIndex = index.filter(entry => entry.id !== snapshot.id);
  filteredIndex.unshift(toIndexEntry(snapshot));

  await storage.set({
    [`${VAULT_SNAPSHOT_PREFIX}${snapshot.id}`]: snapshot,
    [VAULT_INDEX_KEY]: filteredIndex
  });

  return snapshot;
}

export async function saveSnapshotFromTabs(
  rawTabs,
  rawGroupsMap = new Map(),
  rawTimestampsMap = new Map(),
  options = {},
  storage = getDefaultStorage()
) {
  const exportData = buildExportDataFromRawTabs(rawTabs, rawGroupsMap, rawTimestampsMap);
  return saveSnapshotFromExportData(exportData, options, storage);
}

export async function getSnapshotById(snapshotId, storage = getDefaultStorage()) {
  if (!snapshotId) return null;
  const key = `${VAULT_SNAPSHOT_PREFIX}${snapshotId}`;
  const res = await storage.get(key);
  return res?.[key] || null;
}

export async function getAllSavedItems(snapshotIdFilter = 'all', storage = getDefaultStorage()) {
  const index = await listSnapshotsIndex(storage);
  if (index.length === 0) {
    return { snapshots: [], items: [], groups: [] };
  }

  const targetEntries = snapshotIdFilter && snapshotIdFilter !== 'all'
    ? index.filter(e => e.id === snapshotIdFilter)
    : index;

  if (targetEntries.length === 0) {
    return { snapshots: index, items: [], groups: [] };
  }

  const keys = targetEntries.map(e => `${VAULT_SNAPSHOT_PREFIX}${e.id}`);
  const rawMap = await storage.get(keys);

  const allItems = [];
  for (const entry of targetEntries) {
    const snap = rawMap?.[`${VAULT_SNAPSHOT_PREFIX}${entry.id}`];
    if (snap && Array.isArray(snap.items)) {
      for (const item of snap.items) {
        allItems.push({
          ...item,
          snapshotId: snap.id,
          snapshotName: snap.name,
          savedAt: item.savedAt || snap.savedAt
        });
      }
    }
  }

  const groups = summarizeGroupsFromItems(allItems);
  return {
    snapshots: index,
    items: allItems,
    groups
  };
}

export async function deleteSnapshot(snapshotId, storage = getDefaultStorage()) {
  if (!snapshotId) return false;
  const index = await listSnapshotsIndex(storage);
  const nextIndex = index.filter(e => e.id !== snapshotId);
  await storage.remove(`${VAULT_SNAPSHOT_PREFIX}${snapshotId}`);
  await storage.set({ [VAULT_INDEX_KEY]: nextIndex });
  return true;
}

export async function removeSavedItem(snapshotId, itemId, storage = getDefaultStorage()) {
  const snap = await getSnapshotById(snapshotId, storage);
  if (!snap) return null;

  const remainingItems = (snap.items || []).filter(i => i.itemId !== itemId);
  if (remainingItems.length === 0) {
    await deleteSnapshot(snapshotId, storage);
    return { deletedSnapshot: true, remainingCount: 0 };
  }

  const groups = summarizeGroupsFromItems(remainingItems);
  const uniqueDomains = new Set(remainingItems.map(i => i.domain));

  const updatedSnapshot = {
    ...snap,
    totalTabs: remainingItems.length,
    totalDomains: uniqueDomains.size,
    totalGroups: groups.length,
    groups,
    items: remainingItems
  };

  const index = await listSnapshotsIndex(storage);
  const updatedIndex = index.map(entry =>
    entry.id === snapshotId ? toIndexEntry(updatedSnapshot) : entry
  );

  await storage.set({
    [`${VAULT_SNAPSHOT_PREFIX}${snapshotId}`]: updatedSnapshot,
    [VAULT_INDEX_KEY]: updatedIndex
  });

  return { deletedSnapshot: false, remainingCount: remainingItems.length, snapshot: updatedSnapshot };
}
