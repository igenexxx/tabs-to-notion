/**
 * Live Tab Resource Telemetry Probe & RAM Discard Executor
 */

import { isProbingAllowedUrl, evaluateResourceWeight } from '../utils/tab-diagnostics.js';

const lastProbeCache = new Map();

/**
 * Synchronous function executed inside target web tabs to collect memory & DOM footprint.
 */
function collectPageTelemetryInTab() {
  try {
    let jsHeapMb = null;
    if (performance && performance.memory && typeof performance.memory.usedJSHeapSize === 'number') {
      jsHeapMb = Math.round(performance.memory.usedJSHeapSize / (1024 * 1024));
    }

    const domNodes = document ? document.getElementsByTagName('*').length : 0;
    const iframeCount = document ? document.getElementsByTagName('iframe').length : 0;

    let mediaPlaying = 0;
    if (document) {
      const mediaEls = document.querySelectorAll('video, audio');
      for (let i = 0; i < mediaEls.length; i++) {
        const el = mediaEls[i];
        if (!el.paused && !el.ended) {
          mediaPlaying += 1;
        }
      }
    }

    let transferBytes = 0;
    if (performance && typeof performance.getEntriesByType === 'function') {
      const resources = performance.getEntriesByType('resource');
      for (let i = 0; i < resources.length; i++) {
        transferBytes += resources[i].transferSize || 0;
      }
    }

    return {
      jsHeapMb,
      domNodes,
      iframeCount,
      mediaPlaying,
      transferMb: Math.round((transferBytes / (1024 * 1024)) * 10) / 10
    };
  } catch {
    return null;
  }
}

function withTimeout(promise, ms) {
  let timer = null;
  const timeoutPromise = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ __timedOut: true }), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Probes open tabs without waking discarded tabs or blocking on hung renderers.
 */
export async function probeTabsResources(
  tabs = [],
  chromeApi = globalThis.chrome,
  timeoutMs = 600
) {
  const resultsByTabId = {};
  const canExecute = Boolean(chromeApi?.scripting?.executeScript);

  const tasks = tabs.map(async (tab) => {
    if (!tab || tab.id == null) return;

    if (tab.discarded) {
      const profile = evaluateResourceWeight(null, tab);
      lastProbeCache.set(tab.id, profile);
      resultsByTabId[tab.id] = profile;
      return;
    }

    if (!canExecute || !isProbingAllowedUrl(tab.url)) {
      const profile = evaluateResourceWeight(null, tab);
      lastProbeCache.set(tab.id, profile);
      resultsByTabId[tab.id] = profile;
      return;
    }

    try {
      const execPromise = chromeApi.scripting.executeScript({
        target: { tabId: tab.id },
        func: collectPageTelemetryInTab
      });

      const outcome = await withTimeout(execPromise, timeoutMs);
      if (outcome && outcome.__timedOut) {
        const profile = evaluateResourceWeight({ timedOut: true }, tab);
        lastProbeCache.set(tab.id, profile);
        resultsByTabId[tab.id] = profile;
        return;
      }

      const rawData = Array.isArray(outcome) && outcome[0] ? outcome[0].result : null;
      const profile = evaluateResourceWeight(rawData, tab);
      lastProbeCache.set(tab.id, profile);
      resultsByTabId[tab.id] = profile;
    } catch {
      const profile = evaluateResourceWeight(null, tab);
      lastProbeCache.set(tab.id, profile);
      resultsByTabId[tab.id] = profile;
    }
  });

  await Promise.allSettled(tasks);
  return resultsByTabId;
}

export function getCachedResourceProfile(tabId) {
  return lastProbeCache.get(tabId) || null;
}

/**
 * Unloads (discards) non-active tabs from RAM while keeping them in their Tab Groups.
 */
export async function discardTabsInBackground(tabIds = [], chromeApi = globalThis.chrome) {
  if (!Array.isArray(tabIds) || tabIds.length === 0 || typeof chromeApi?.tabs?.discard !== 'function') {
    return { discardedCount: 0, freedMb: 0, skippedCount: tabIds?.length || 0 };
  }

  let discardedCount = 0;
  let freedMb = 0;
  let skippedCount = 0;

  for (const id of tabIds) {
    try {
      const tab = chromeApi.tabs.get ? await chromeApi.tabs.get(id) : { id };
      if (!tab || tab.active || tab.discarded || tab.audible) {
        skippedCount += 1;
        continue;
      }
      const cached = lastProbeCache.get(id);
      const discardedTab = await chromeApi.tabs.discard(id);
      if (discardedTab) {
        discardedCount += 1;
        if (cached && typeof cached.jsHeapMb === 'number') {
          freedMb += cached.jsHeapMb;
        }
        lastProbeCache.set(id, evaluateResourceWeight(null, { ...tab, discarded: true }));
      } else {
        skippedCount += 1;
      }
    } catch {
      skippedCount += 1;
    }
  }

  return {
    discardedCount,
    freedMb: Math.round(freedMb),
    skippedCount
  };
}
