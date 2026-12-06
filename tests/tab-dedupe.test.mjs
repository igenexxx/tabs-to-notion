import test from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeTabUrl,
  getTabKeepPriority,
  findDuplicateTabs,
  isDuplicateCommand
} from '../src/utils/tab-dedupe.js';
import { enrichAiResultTabIds } from '../src/background/tab-executor.js';
import { fallbackIntentParser } from '../src/background/fallback-parser.js';

test('normalizeTabUrl removes trailing slashes and tracking params while preserving #hash', () => {
  assert.equal(
    normalizeTabUrl('https://example.com'),
    normalizeTabUrl('https://example.com/')
  );

  assert.equal(
    normalizeTabUrl('https://example.com/docs/'),
    'https://example.com/docs'
  );

  assert.equal(
    normalizeTabUrl('https://example.com/docs/?utm_source=telegram&UTM_MEDIUM=social&fbclid=abc123&page=2'),
    'https://example.com/docs?page=2'
  );

  assert.equal(
    normalizeTabUrl('https://example.com/docs/?gclid=xyz#section-1'),
    normalizeTabUrl('https://example.com/docs#section-1')
  );

  assert.notEqual(
    normalizeTabUrl('https://example.com/docs#section-1'),
    normalizeTabUrl('https://example.com/docs#section-2')
  );

  assert.equal(
    normalizeTabUrl('chrome://extensions/'),
    normalizeTabUrl('chrome://extensions')
  );

  assert.equal(normalizeTabUrl(''), '');
  assert.equal(normalizeTabUrl(null), '');
});

test('findDuplicateTabs prioritizes pinned > active > grouped > earliest tab', () => {
  const tabs = [
    // Group A: regular earlier tab vs later active tab -> keep #2 (active), close #1
    { id: 1, url: 'https://github.com/org/repo/', pinned: false, active: false, groupId: -1 },
    { id: 2, url: 'https://github.com/org/repo?utm_source=slack', pinned: false, active: true, groupId: -1 },

    // Group B: active unpinned tab vs later pinned tab -> keep #4 (pinned), close #3
    { id: 3, url: 'https://mail.google.com/mail/u/0/#inbox', pinned: false, active: true, groupId: -1 },
    { id: 4, url: 'https://mail.google.com/mail/u/0/?fbclid=1#inbox', pinned: true, active: false, groupId: -1 },

    // Group C: ungrouped tab vs grouped tab -> keep #6 (in group 10), close #5
    { id: 5, url: 'https://docs.example.com/guide/', pinned: false, active: false, groupId: -1 },
    { id: 6, url: 'https://docs.example.com/guide', pinned: false, active: false, groupId: 10 },

    // Distinct #hash -> neither closed
    { id: 7, url: 'https://docs.example.com/guide#part-2', pinned: false, active: false, groupId: -1 }
  ];

  assert.ok(getTabKeepPriority(tabs[3]) > getTabKeepPriority(tabs[2]));
  assert.ok(getTabKeepPriority(tabs[1]) > getTabKeepPriority(tabs[0]));
  assert.ok(getTabKeepPriority(tabs[5]) > getTabKeepPriority(tabs[4]));

  const { duplicateIds, keptTabIds } = findDuplicateTabs(tabs);
  assert.deepEqual(duplicateIds, [1, 3, 5]);
  assert.deepEqual(keptTabIds.sort((a, b) => a - b), [2, 4, 6]);
});

test('Russian colloquial "убери дубли табок" triggers close_duplicates in fallback and enricher', async () => {
  assert.equal(isDuplicateCommand('убери дубли табок'), true);
  assert.equal(isDuplicateCommand('Close duplicate tabs'), true);

  const tabs = [
    { id: 10, url: 'https://news.ycombinator.com/', pinned: false, active: false, groupId: -1 },
    { id: 11, url: 'https://news.ycombinator.com/?utm_campaign=daily', pinned: true, active: false, groupId: -1 }
  ];

  const fbResult = await fallbackIntentParser('убери дубли табок', tabs);
  assert.equal(fbResult.action, 'close_duplicates');
  assert.deepEqual(fbResult.tabIds, [10]);

  const enriched = enrichAiResultTabIds({ action: 'answer', explanation: '' }, 'закрой дубли', tabs);
  assert.equal(enriched.action, 'close_duplicates');
  assert.deepEqual(enriched.tabIds, [10]);
});
