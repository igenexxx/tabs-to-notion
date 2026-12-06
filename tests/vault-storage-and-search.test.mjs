import test from 'node:test';
import assert from 'node:assert/strict';

import {
  saveSnapshotFromTabs,
  saveSnapshotFromExportData,
  getAllSavedItems,
  removeSavedItem,
  deleteSnapshot
} from '../src/utils/vault-storage.js';
import {
  restoreSingleTab,
  restoreTabsBatch
} from '../src/background/tab-restorer.js';
import {
  parseDateConstraints,
  fallbackVaultSearch
} from '../src/background/vault-search-engine.js';

function createMemoryStorage() {
  const store = {};
  return {
    async get(keys) {
      if (keys == null) return { ...store };
      if (typeof keys === 'string') {
        return keys in store ? { [keys]: store[keys] } : {};
      }
      if (Array.isArray(keys)) {
        const out = {};
        for (const k of keys) {
          if (k in store) out[k] = store[k];
        }
        return out;
      }
      return {};
    },
    async set(obj) {
      Object.assign(store, obj);
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) delete store[k];
    }
  };
}

test('Vault storage saves & reconstructs Tab Groups (including collapsed state & legacy JSON)', async () => {
  const storage = createMemoryStorage();

  const rawTabs = [
    { id: 101, windowId: 1, title: 'GitHub Repo', url: 'https://github.com/a/b', groupId: 5, pinned: false },
    { id: 102, windowId: 1, title: 'PR Review', url: 'https://github.com/a/b/pulls', groupId: 5, pinned: false },
    { id: 103, windowId: 1, title: 'Pinned Mail', url: 'https://mail.google.com/', groupId: -1, pinned: true }
  ];
  const groupsMap = new Map([
    [5, { id: 5, windowId: 1, title: 'Backend Sprint', color: 'purple', collapsed: true }]
  ]);
  const tsMap = new Map([
    [101, { createdAt: '2026-12-05T10:00:00.000Z', updatedAt: '2026-12-05T11:00:00.000Z' }]
  ]);

  const snap = await saveSnapshotFromTabs(rawTabs, groupsMap, tsMap, { name: 'Morning Session' }, storage);
  assert.equal(snap.totalTabs, 3);
  assert.equal(snap.totalGroups, 1);
  assert.equal(snap.groups[0].title, 'Backend Sprint');
  assert.equal(snap.groups[0].color, 'purple');
  assert.equal(snap.groups[0].collapsed, true);
  assert.equal(snap.groups[0].tabCount, 2);

  // Legacy JSON import without top-level groups[] or collapsed flag
  const legacyJson = {
    exportedAt: '2026-12-01T08:00:00.000Z',
    domains: {
      'docs.google.com': [
        {
          id: 9,
          title: 'Spec Doc',
          url: 'https://docs.google.com/document/d/1',
          group: { id: 2, title: 'Specs', color: 'cyan' },
          pinned: false
        }
      ]
    }
  };
  const imported = await saveSnapshotFromExportData(legacyJson, { name: 'Legacy Import' }, storage);
  assert.equal(imported.totalGroups, 1);
  assert.equal(imported.groups[0].title, 'Specs');
  assert.equal(imported.groups[0].collapsed, false);

  const all = await getAllSavedItems('all', storage);
  assert.equal(all.snapshots.length, 2);
  assert.equal(all.items.length, 4);

  // Removing single item updates snapshot stats cleanly
  await removeSavedItem(snap.id, snap.items[0].itemId, storage);
  const afterRemove = await getAllSavedItems(snap.id, storage);
  assert.equal(afterRemove.items.length, 2);

  await deleteSnapshot(imported.id, storage);
  const afterDelete = await getAllSavedItems('all', storage);
  assert.equal(afterDelete.snapshots.length, 1);
});

test('restoreTabsBatch & restoreSingleTab preserve Tab Groups, collapsed state, and existing group matching', async () => {
  let nextTabId = 500;
  let nextGroupId = 70;
  const createdTabs = [];
  const createdGroups = new Map();
  const groupedCalls = [];

  const mockChrome = {
    windows: {
      getLastFocused: async () => ({ id: 10 }),
      create: async ({ url }) => {
        const firstTab = { id: nextTabId++, windowId: 20, url, pinned: false };
        createdTabs.push(firstTab);
        return { id: 20, tabs: [firstTab] };
      }
    },
    tabs: {
      create: async (props) => {
        const t = { id: nextTabId++, windowId: props.windowId ?? 10, ...props };
        createdTabs.push(t);
        return t;
      },
      update: async (tabId, patch) => {
        const t = createdTabs.find(x => x.id === tabId);
        Object.assign(t, patch);
        return t;
      },
      group: async ({ groupId, tabIds, createProperties }) => {
        const gid = groupId ?? nextGroupId++;
        groupedCalls.push({ gid, tabIds, windowId: createProperties?.windowId });
        if (!createdGroups.has(gid)) {
          createdGroups.set(gid, { id: gid, windowId: createProperties?.windowId ?? 10, title: '', color: 'grey', collapsed: false });
        }
        return gid;
      }
    },
    tabGroups: {
      query: async ({ windowId }) =>
        Array.from(createdGroups.values()).filter(g => g.windowId === windowId),
      update: async (gid, patch) => {
        const g = createdGroups.get(gid);
        Object.assign(g, patch);
        return g;
      }
    }
  };

  // 1) Single-tab restore creates group 'Research (green)' in window 10, then 2nd single-tab restore joins SAME group!
  const itemA = {
    itemId: 's1:0',
    snapshotId: 's1',
    title: 'Paper 1',
    url: 'https://arxiv.org/abs/1',
    pinned: false,
    group: { groupKey: '1:3', id: 3, title: 'Research', color: 'green', collapsed: false }
  };
  const itemB = {
    itemId: 's1:1',
    snapshotId: 's1',
    title: 'Paper 2',
    url: 'https://arxiv.org/abs/2',
    pinned: false,
    group: { groupKey: '1:3', id: 3, title: 'Research', color: 'green', collapsed: false }
  };

  const single1 = await restoreSingleTab(itemA, { active: false, windowTarget: 'current' }, mockChrome);
  const single2 = await restoreSingleTab(itemB, { active: false, windowTarget: 'current' }, mockChrome);
  assert.equal(single1.ok, true);
  assert.equal(single2.ok, true);
  assert.equal(single1.groupId, single2.groupId, 'Second single-restored tab should join existing Research group');

  // 2) Batch restore into New Window reconstructs collapsed group, keeps pinned tab ungrouped, skips chrome://
  const batchItems = [
    {
      itemId: 's2:0',
      snapshotId: 's2',
      title: 'Pinned Home',
      url: 'https://example.com/',
      pinned: true,
      group: null
    },
    {
      itemId: 's2:1',
      snapshotId: 's2',
      title: 'Frontend PR',
      url: 'https://github.com/ui/pr/1',
      pinned: false,
      group: { groupKey: '1:9', id: 9, title: 'UI Release', color: 'pink', collapsed: true }
    },
    {
      itemId: 's2:2',
      snapshotId: 's2',
      title: 'Chrome Settings',
      url: 'chrome://settings/',
      pinned: false,
      group: null
    }
  ];

  const batchRes = await restoreTabsBatch(batchItems, { windowTarget: 'new', preserveGroups: true }, mockChrome);
  assert.equal(batchRes.restoredCount, 2);
  assert.equal(batchRes.restoredGroupsCount, 1);
  assert.equal(batchRes.skippedCount, 1);

  const uiGroup = Array.from(createdGroups.values()).find(g => g.title === 'UI Release');
  assert.ok(uiGroup);
  assert.equal(uiGroup.color, 'pink');
  assert.equal(uiGroup.collapsed, true);
});

test('Vault search parses dates (today/yesterday/ISO) and matches topics & Tab Groups', () => {
  const now = new Date('2026-12-06T14:00:00.000Z');

  const items = [
    {
      itemId: 'snap1:0',
      title: 'PostgreSQL Query Planner Optimization',
      url: 'https://habr.com/ru/articles/123/',
      domain: 'habr.com',
      group: { title: 'Backend', color: 'blue' },
      createdAt: '2026-12-05T15:00:00.000Z',
      savedAt: '2026-12-05T18:00:00.000Z',
      pinned: false
    },
    {
      itemId: 'snap1:1',
      title: 'Figma Design System Tokens',
      url: 'https://figma.com/file/xyz',
      domain: 'figma.com',
      group: { title: 'Design', color: 'pink' },
      createdAt: '2026-12-06T09:00:00.000Z',
      savedAt: '2026-12-06T10:00:00.000Z',
      pinned: true
    }
  ];

  const dcYesterday = parseDateConstraints('найди вкладки за вчера', now);
  assert.equal(dcYesterday.hasDateConstraint, true);

  const resYesterdayDb = fallbackVaultSearch(items, 'найди статью про базы данных за вчера', now);
  assert.deepEqual(resYesterdayDb.matchedItemIds, ['snap1:0']);
  assert.equal(resYesterdayDb.action, 'filter_vault');

  const resTodayDesign = fallbackVaultSearch(items, 'восстанови вкладки про дизайн за сегодня', now);
  assert.deepEqual(resTodayDesign.matchedItemIds, ['snap1:1']);
  assert.equal(resTodayDesign.action, 'restore_vault');

  const resByGroup = fallbackVaultSearch(items, 'покажи вкладки из группы Backend', now);
  assert.deepEqual(resByGroup.matchedItemIds, ['snap1:0']);
});
