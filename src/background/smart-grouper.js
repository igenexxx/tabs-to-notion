/**
 * Semantic Smart Tab Grouper & Window-Isolated Chrome Tab Group Applicator
 */

import { extractDomain } from '../utils/domain-utils.js';
import {
  SMART_TAB_CATEGORIES,
  SMART_CATEGORY_BY_ID,
  formatTabClassifierInput
} from '../utils/ml-schema.js';
import { classifyTabsWithOnnx } from './offscreen-ml-client.js';

const HEURISTIC_KEYWORDS = [
  { id: 'hardware_3d', re: /printables|makerworld|thingiverse|klipper|creality|stl|3d|fusion|pcb|esp32|cm0|cardputer/i },
  { id: 'ai_research', re: /huggingface|arxiv|colab|gemini|chatgpt|claude|onnx|lora|transformers|pytorch|kaggle/i },
  { id: 'finance', re: /revolut|wise|binance|coinbase|tradingview|stripe|paypal|bank|credit|tax|кредит|инвест|бюджет/i },
  { id: 'shopping', re: /amazon|aliexpress|ebay|ozon|wildberries|allegro|ikea|etsy|shop|cart|checkout|купить|заказ/i },
  { id: 'work_comms', re: /mail\.google|gmail|outlook|proton\.me|calendar\.google|meet\.google|slack|jira|linear|notion|docs\.google/i },
  { id: 'dev_code', re: /github|gitlab|stackoverflow|pkg\.go|mozilla\.org|npmjs|crates\.io|kubernetes|docker|localhost|127\.0\.0\.1/i },
  { id: 'media_social', re: /youtube|twitch|spotify|netflix|reddit|x\.com|twitter|instagram|tiktok|telegram|discord|vk\.com/i }
];

function classifyTabHeuristic(tab) {
  const input = formatTabClassifierInput(tab);
  for (const rule of HEURISTIC_KEYWORDS) {
    if (rule.re.test(input)) {
      return { id: tab.id, categoryId: rule.id, confidence: 0.72 };
    }
  }
  return { id: tab.id, categoryId: 'news_reading', confidence: 0.55 };
}

function isGroupableTab(tab) {
  if (!tab || tab.pinned) return false;
  const dom = extractDomain(tab.url);
  return dom !== 'System & Extensions' && dom !== 'Local Files';
}

export async function buildSmartGroupProposal(tabs = [], classifyFn = null) {
  const groupable = tabs.filter(isGroupableTab);
  const skippedPinnedOrSystem = tabs.length - groupable.length;
  if (groupable.length === 0) {
    return {
      proposedGroups: [],
      classifiedCount: 0,
      skippedPinnedOrSystem,
      engine: 'none'
    };
  }

  let classifications = [];
  let engine = 'onnx-wasm';

  try {
    if (typeof classifyFn === 'function') {
      const res = await classifyFn(groupable);
      classifications = Array.isArray(res) ? res : (res?.results || []);
      engine = res?.engine || 'custom';
    } else {
      const res = await classifyTabsWithOnnx(groupable);
      if (res && res.ok && Array.isArray(res.results) && res.results.length === groupable.length) {
        classifications = res.results;
        engine = `onnx-${res.device || 'wasm'}`;
      } else {
        throw new Error(res?.error || 'ONNX classifier returned incomplete results');
      }
    }
  } catch (err) {
    console.warn('[SmartGrouper] ONNX classification unavailable, using heuristic fallback:', err?.message);
    classifications = groupable.map(classifyTabHeuristic);
    engine = 'heuristic-fallback';
  }

  const classByTabId = new Map(classifications.map((c) => [c.id, c]));
  const buckets = new Map();

  for (const tab of groupable) {
    const cls = classByTabId.get(tab.id) || classifyTabHeuristic(tab);
    const cat = SMART_CATEGORY_BY_ID[cls.categoryId] || SMART_TAB_CATEGORIES[7];
    if (!buckets.has(cat.id)) {
      buckets.set(cat.id, {
        categoryId: cat.id,
        title: cat.title,
        color: cat.color,
        icon: cat.icon,
        tabs: [],
        tabIds: []
      });
    }
    const bucket = buckets.get(cat.id);
    bucket.tabIds.push(tab.id);
    bucket.tabs.push({
      id: tab.id,
      windowId: tab.windowId,
      title: tab.title || 'Untitled',
      url: tab.url || '',
      domain: extractDomain(tab.url),
      confidence: cls.confidence ?? 0.8
    });
  }

  const proposedGroups = Array.from(buckets.values())
    .filter((g) => g.tabs.length >= 1)
    .sort((a, b) => b.tabs.length - a.tabs.length);

  return {
    proposedGroups,
    classifiedCount: groupable.length,
    skippedPinnedOrSystem,
    engine
  };
}

/**
 * Applies selected semantic groups to Chrome Tab Groups, strictly isolating tab IDs per windowId.
 */
export async function applySmartTabGroups(selectedGroups = [], liveTabs = null) {
  if (!Array.isArray(selectedGroups) || selectedGroups.length === 0) {
    return { createdGroupsCount: 0, groupedTabsCount: 0 };
  }
  if (!chrome?.tabs?.group) {
    throw new Error('chrome.tabs.group API is unavailable');
  }

  const allTabs = Array.isArray(liveTabs) ? liveTabs : await chrome.tabs.query({});
  const windowByTabId = new Map(allTabs.map((t) => [t.id, t.windowId]));

  let createdGroupsCount = 0;
  let groupedTabsCount = 0;

  for (const group of selectedGroups) {
    const byWindow = new Map();
    const tabIds = group.tabIds || (group.tabs || []).map((t) => t.id);
    for (const tabId of tabIds) {
      const winId = windowByTabId.get(tabId);
      if (winId === undefined) continue;
      if (!byWindow.has(winId)) byWindow.set(winId, []);
      byWindow.get(winId).push(tabId);
    }

    for (const [windowId, winTabIds] of byWindow.entries()) {
      if (winTabIds.length === 0) continue;
      let groupId;
      try {
        groupId = await chrome.tabs.group({
          tabIds: winTabIds,
          createProperties: { windowId }
        });
      } catch {
        groupId = await chrome.tabs.group({ tabIds: winTabIds });
      }
      if (groupId != null && chrome.tabGroups?.update) {
        await chrome.tabGroups.update(groupId, {
          title: `${group.icon ? `${group.icon} ` : ''}${group.title}`,
          color: group.color || 'grey',
          collapsed: false
        });
      }
      createdGroupsCount++;
      groupedTabsCount += winTabIds.length;
    }
  }

  return { createdGroupsCount, groupedTabsCount };
}
