import test from 'node:test';
import assert from 'node:assert/strict';

import {
  formatFunctionGemmaPrompt,
  parseFunctionGemmaOutput
} from '../src/background/functiongemma-parser.js';
import { resolveToolCallToAiResult } from '../src/background/tool-action-resolver.js';
import { applySmartTabGroups, buildSmartGroupProposal } from '../src/background/smart-grouper.js';
import { formatTabClassifierInput, SMART_TAB_CATEGORIES } from '../src/utils/ml-schema.js';

test('formatFunctionGemmaPrompt generates valid developer turn and sorted declarations', () => {
  const prompt = formatFunctionGemmaPrompt('сколько вкладок с gmail?');
  assert.ok(prompt.startsWith('<bos><start_of_turn>developer\nYou are a model that can do function calling with the following functions'));
  assert.ok(prompt.includes('<start_function_declaration>declaration:group_tabs{'));
  assert.ok(prompt.includes('<start_function_declaration>declaration:search_vault{'));
  assert.ok(prompt.endsWith('<start_of_turn>user\nсколько вкладок с gmail?<end_of_turn>\n<start_of_turn>model\n'));
});

test('parseFunctionGemmaOutput handles table-driven valid, escaped, Cyrillic, and malformed cases', () => {
  const cases = [
    {
      name: 'simple string argument',
      raw: '<start_function_call>call:group_tabs{strategy:<escape>semantic<escape>}<end_function_call><start_function_response>',
      ok: true,
      toolName: 'group_tabs',
      args: { strategy: 'semantic' }
    },
    {
      name: 'escaped string containing colons, commas, braces, and Cyrillic',
      raw: '<start_function_call>call:search_vault{action:<escape>restore<escape>,pinned_only:true,query:<escape>код: Go, JS {v3}<escape>}<end_function_call>',
      ok: true,
      toolName: 'search_vault',
      args: { action: 'restore', pinned_only: true, query: 'код: Go, JS {v3}' }
    },
    {
      name: 'boolean false and numeric arguments without escape tags',
      raw: '<start_function_call>call:discard_tabs{heavy_only:false,query:<escape>youtube<escape>}<end_function_call>',
      ok: true,
      toolName: 'discard_tabs',
      args: { heavy_only: false, query: 'youtube' }
    },
    {
      name: 'raw JSON fallback output',
      raw: '```json\n{"name":"close_tabs","arguments":{"mode":"duplicates"}}\n```',
      ok: true,
      toolName: 'close_tabs',
      args: { mode: 'duplicates' }
    },
    {
      name: 'null or empty output fails gracefully',
      raw: '',
      ok: false
    },
    {
      name: 'truncated unclosed brace fails gracefully',
      raw: '<start_function_call>call:analyze_tabs{metric:<escape>count',
      ok: false
    }
  ];

  for (const tc of cases) {
    const res = parseFunctionGemmaOutput(tc.raw);
    assert.equal(res.ok, tc.ok, `case=${tc.name}`);
    if (tc.ok) {
      assert.equal(res.toolName, tc.toolName, `toolName for ${tc.name}`);
      assert.deepEqual(res.args, tc.args, `args for ${tc.name}`);
    }
  }
});

test('parseFunctionGemmaOutput fuzz test (500 random inputs never throw)', () => {
  const alphabet = 'abcABC0123{}[]:,<escape>call:абвгдеёж \n\t"\'\\';
  let seed = 1337;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let i = 0; i < 500; i++) {
    const len = Math.floor(nextRand() * 140);
    let s = '';
    for (let j = 0; j < len; j++) {
      s += alphabet[Math.floor(nextRand() * alphabet.length)];
    }
    const res = parseFunctionGemmaOutput(s);
    assert.equal(typeof res.ok, 'boolean');
  }
});

test('resolveToolCallToAiResult resolves gmail alias, duplicates, stale, oldest, and semantic grouping', () => {
  const nowMs = Date.now();
  const tabs = [
    { id: 1, windowId: 1, title: 'Inbox (12) - Gmail', url: 'https://mail.google.com/mail/u/0/#inbox', pinned: false, active: false, groupId: -1 },
    { id: 2, windowId: 1, title: 'Old Repo', url: 'https://github.com/org/repo', pinned: false, active: false, groupId: -1 },
    { id: 3, windowId: 2, title: 'Old Repo Duplicate', url: 'https://github.com/org/repo/?utm_source=x', pinned: false, active: true, groupId: -1 }
  ];
  const metaMap = new Map([
    [1, { createdAt: new Date(nowMs - 3600000).toISOString(), lastActivatedAt: new Date(nowMs - 1000).toISOString() }],
    [2, { createdAt: new Date(nowMs - 72 * 3600000).toISOString(), lastActivatedAt: new Date(nowMs - 48 * 3600000).toISOString() }],
    [3, { createdAt: new Date(nowMs - 120000).toISOString(), lastActivatedAt: new Date(nowMs).toISOString() }]
  ]);

  // Gmail alias expansion matches mail.google.com and sets filterTerm
  const countRes = resolveToolCallToAiResult(
    { toolName: 'analyze_tabs', args: { metric: 'count', query: 'gmail' } },
    'how many tabs with gmail?',
    tabs,
    metaMap
  );
  assert.equal(countRes.action, 'answer');
  assert.deepEqual(countRes.tabIds, [1]);
  assert.equal(countRes.filterTerm, 'mail.google.com');
  assert.match(countRes.explanation, /1 open tab/);

  // Duplicates keep active #3 and select #2 to close
  const dupRes = resolveToolCallToAiResult(
    { toolName: 'close_tabs', args: { mode: 'duplicates' } },
    'close duplicates',
    tabs,
    metaMap
  );
  assert.equal(dupRes.action, 'close_duplicates');
  assert.deepEqual(dupRes.tabIds, [2]);

  // Semantic group triggers group_smart preview action
  const grpRes = resolveToolCallToAiResult(
    { toolName: 'group_tabs', args: { strategy: 'semantic' } },
    'smart group tabs',
    tabs,
    metaMap
  );
  assert.equal(grpRes.action, 'group_smart');

  // Oldest tabs ranks #2 first
  const oldRes = resolveToolCallToAiResult(
    { toolName: 'analyze_tabs', args: { metric: 'oldest' } },
    'oldest tabs',
    tabs,
    metaMap
  );
  assert.equal(oldRes.action, 'answer');
  assert.ok(oldRes.explanation.includes('Old Repo'));
});

test('applySmartTabGroups isolates Chrome tabGroups calls strictly by windowId', async () => {
  const liveTabs = [
    { id: 10, windowId: 1, title: 'GitHub', url: 'https://github.com/a/b', pinned: false },
    { id: 11, windowId: 2, title: 'StackOverflow', url: 'https://stackoverflow.com/q/1', pinned: false },
    { id: 12, windowId: 1, title: 'Pinned', url: 'https://mail.google.com', pinned: true },
    { id: 13, windowId: 1, title: 'Extensions', url: 'chrome://extensions', pinned: false }
  ];

  // Heuristic proposal skips pinned (#12) and chrome:// (#13)
  const proposal = await buildSmartGroupProposal(liveTabs, async (groupable) =>
    groupable.map((t) => ({ id: t.id, categoryId: 'dev_code', confidence: 0.95 }))
  );
  assert.equal(proposal.skippedPinnedOrSystem, 2);
  assert.equal(proposal.proposedGroups.length, 1);
  assert.deepEqual(proposal.proposedGroups[0].tabIds, [10, 11]);

  const groupCalls = [];
  const updateCalls = [];
  let nextGroupId = 100;

  globalThis.chrome = {
    tabs: {
      query: async () => liveTabs,
      group: async ({ tabIds, createProperties }) => {
        // Real Chrome throws if tabIds cross windows
        const winIds = new Set(tabIds.map((id) => liveTabs.find((t) => t.id === id)?.windowId));
        assert.equal(winIds.size, 1, 'tabIds passed to chrome.tabs.group must belong to one windowId');
        const gid = nextGroupId++;
        groupCalls.push({ gid, tabIds, windowId: createProperties?.windowId });
        return gid;
      }
    },
    tabGroups: {
      update: async (gid, patch) => {
        updateCalls.push({ gid, patch });
      }
    }
  };

  try {
    const res = await applySmartTabGroups(proposal.proposedGroups, liveTabs);
    assert.equal(res.createdGroupsCount, 2);
    assert.equal(res.groupedTabsCount, 2);
    assert.equal(groupCalls.length, 2);
    assert.equal(updateCalls[0].patch.color, 'blue');
    assert.match(updateCalls[0].patch.title, /Dev & Code/);
  } finally {
    delete globalThis.chrome;
  }
});

test('formatTabClassifierInput strips tracking queries & UUIDs and bounds length', () => {
  const out = formatTabClassifierInput({
    url: 'https://www.github.com/org/repo/550e8400-e29b-41d4-a716-446655440000/pull_requests?token=secret',
    title: 'Fix   Memory   Leak   in   Worker'
  });
  assert.ok(out.startsWith('github.com | org repo pull requests | Fix Memory Leak in Worker'));
  assert.ok(!out.includes('550e8400'));
  assert.ok(!out.includes('secret'));
  assert.equal(SMART_TAB_CATEGORIES.length, 8);
});
