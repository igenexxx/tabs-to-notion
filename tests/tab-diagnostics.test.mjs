import test from 'node:test';
import assert from 'node:assert/strict';

import {
  evaluateStaleStatus,
  evaluateResourceWeight,
  isProbingAllowedUrl
} from '../src/utils/tab-diagnostics.js';
import {
  probeTabsResources,
  discardTabsInBackground
} from '../src/background/resource-probe.js';

test('evaluateStaleStatus respects threshold hours and excludes active/audible tabs', () => {
  const nowMs = Date.parse('2026-12-06T12:00:00.000Z');
  const thirtyHoursAgo = nowMs - 30 * 3600000;

  // Inactive silent tab untouched for 30h -> stale at 24h, not stale at 72h
  const idleTab = { id: 1, active: false, audible: false, lastAccessed: thirtyHoursAgo };
  assert.equal(evaluateStaleStatus(idleTab, {}, nowMs, 24).isStale, true);
  assert.equal(evaluateStaleStatus(idleTab, {}, nowMs, 72).isStale, false);

  // Active or audible tabs are never stale
  assert.equal(
    evaluateStaleStatus({ id: 2, active: true, audible: false, lastAccessed: thirtyHoursAgo }, {}, nowMs, 4).isStale,
    false
  );
  assert.equal(
    evaluateStaleStatus({ id: 3, active: false, audible: true, lastAccessed: thirtyHoursAgo }, {}, nowMs, 4).isStale,
    false
  );
});

test('evaluateResourceWeight classifies discarded, heavy, moderate, and hung tabs', () => {
  const sleeping = evaluateResourceWeight({ jsHeapMb: 200 }, { id: 1, discarded: true });
  assert.equal(sleeping.level, 'discarded');
  assert.equal(sleeping.isHeavy, false);
  assert.equal(sleeping.badge, '💤 Sleeping');

  const heavyHeap = evaluateResourceWeight({ jsHeapMb: 145, domNodes: 2500 }, { id: 2, active: false });
  assert.equal(heavyHeap.isHeavy, true);
  assert.equal(heavyHeap.level, 'heavy');
  assert.equal(heavyHeap.isDiscardable, true);
  assert.match(heavyHeap.badge, /145 MB/);

  const heavyDom = evaluateResourceWeight({ jsHeapMb: 35, domNodes: 5200 }, { id: 3, active: false });
  assert.equal(heavyDom.isHeavy, true);

  const hung = evaluateResourceWeight({ timedOut: true }, { id: 4, active: false });
  assert.equal(hung.isHeavy, true);
  assert.equal(hung.timedOut, true);

  assert.equal(isProbingAllowedUrl('https://github.com/'), true);
  assert.equal(isProbingAllowedUrl('chrome://settings/'), false);
  assert.equal(isProbingAllowedUrl('https://chromewebstore.google.com/detail/xyz'), false);
});

test('probeTabsResources skips discarded tabs and discardTabsInBackground frees RAM safely', async () => {
  const executedTabIds = [];
  const discardedTabIds = [];

  const tabs = [
    { id: 1, url: 'https://heavy.example.com/', discarded: false, active: false, audible: false },
    { id: 2, url: 'https://sleeping.example.com/', discarded: true, active: false, audible: false },
    { id: 3, url: 'https://active.example.com/', discarded: false, active: true, audible: false }
  ];

  const mockChrome = {
    scripting: {
      executeScript: async ({ target }) => {
        executedTabIds.push(target.tabId);
        return [{ result: { jsHeapMb: 160, domNodes: 4500, iframeCount: 2, mediaPlaying: 0, transferMb: 12 } }];
      }
    },
    tabs: {
      get: async (id) => tabs.find(t => t.id === id),
      discard: async (id) => {
        discardedTabIds.push(id);
        return { id, discarded: true };
      }
    }
  };

  const profiles = await probeTabsResources(tabs, mockChrome, 500);
  // Tab #2 is discarded so executeScript must NOT run on it
  assert.deepEqual(executedTabIds.sort(), [1, 3]);
  assert.equal(profiles[1].isHeavy, true);
  assert.equal(profiles[2].level, 'discarded');

  // Discarding [1, 2, 3] should only discard #1 (since #2 is already discarded and #3 is active)
  const discardRes = await discardTabsInBackground([1, 2, 3], mockChrome);
  assert.equal(discardRes.discardedCount, 1);
  assert.equal(discardRes.freedMb, 160);
  assert.deepEqual(discardedTabIds, [1]);
});
