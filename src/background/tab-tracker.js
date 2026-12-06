/**
 * Tab metadata lifecycle tracker in chrome.storage.local
 * Uses targeted key reads (tab_meta_<id>) instead of scanning entire storage.
 */

export function getTabStorageKey(tabId) {
  return `tab_meta_${tabId}`;
}

/**
 * Fetches metadata only for the given tabs in a single targeted storage read.
 */
export async function getTabMetadataMap(tabs = [], storage = globalThis.chrome?.storage?.local) {
  const map = new Map();
  if (!storage || !Array.isArray(tabs) || tabs.length === 0) return map;

  const validIds = tabs.map(t => t?.id).filter(id => id != null);
  if (validIds.length === 0) return map;

  const keys = validIds.map(id => getTabStorageKey(id));
  try {
    const res = await storage.get(keys);
    for (const id of validIds) {
      const val = res?.[getTabStorageKey(id)];
      if (val) {
        map.set(id, val);
      }
    }
  } catch (err) {
    console.warn('Failed to load targeted tab metadata:', err);
  }
  return map;
}

export function initTabTracker() {
  if (!globalThis.chrome?.tabs || !globalThis.chrome?.storage?.local) return;

  // Initialize metadata for existing open tabs on Service Worker startup in a single batch read
  chrome.tabs.query({}).then(async (tabs) => {
    try {
      const validIds = tabs.map(t => t.id).filter(id => id != null);
      if (validIds.length === 0) return;

      const keys = validIds.map(id => getTabStorageKey(id));
      const existingMap = await chrome.storage.local.get(keys);
      const now = new Date().toISOString();
      const storageData = {};

      for (const tab of tabs) {
        if (tab.id == null) continue;
        const key = getTabStorageKey(tab.id);
        if (!existingMap[key]) {
          storageData[key] = {
            createdAt: now,
            updatedAt: now,
            lastActivatedAt: tab.lastAccessed ? new Date(tab.lastAccessed).toISOString() : now
          };
        }
      }

      if (Object.keys(storageData).length > 0) {
        await chrome.storage.local.set(storageData);
      }
    } catch (error) {
      console.error('Error initializing tab metadata storage:', error);
    }
  });

  // Track when a tab is created
  chrome.tabs.onCreated.addListener(async (tab) => {
    if (tab.id == null) return;
    try {
      const now = new Date().toISOString();
      const key = getTabStorageKey(tab.id);
      await chrome.storage.local.set({
        [key]: {
          createdAt: now,
          updatedAt: now,
          lastActivatedAt: now
        }
      });
    } catch (error) {
      console.error(`Error saving metadata for created tab ${tab.id}:`, error);
    }
  });

  // Track when a tab becomes active so stale/idle duration stays accurate
  if (chrome.tabs.onActivated) {
    chrome.tabs.onActivated.addListener(async (activeInfo) => {
      if (!activeInfo || activeInfo.tabId == null) return;
      try {
        const now = new Date().toISOString();
        const key = getTabStorageKey(activeInfo.tabId);
        const result = await chrome.storage.local.get(key);
        const existing = result[key] || { createdAt: now, updatedAt: now };
        await chrome.storage.local.set({
          [key]: {
            ...existing,
            createdAt: existing.createdAt || now,
            lastActivatedAt: now
          }
        });
      } catch {}
    });
  }

  // Track when a tab is updated (navigation, title change, URL change)
  chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
    if (!changeInfo.url && !changeInfo.title && changeInfo.status !== 'complete') {
      return;
    }
    try {
      const now = new Date().toISOString();
      const key = getTabStorageKey(tabId);
      const result = await chrome.storage.local.get(key);
      const existing = result[key] || { createdAt: now };

      await chrome.storage.local.set({
        [key]: {
          ...existing,
          createdAt: existing.createdAt || now,
          updatedAt: now
        }
      });
    } catch (error) {
      console.error(`Error updating metadata for tab ${tabId}:`, error);
    }
  });

  // Clean up storage when a tab is closed
  chrome.tabs.onRemoved.addListener(async (tabId) => {
    try {
      const key = getTabStorageKey(tabId);
      await chrome.storage.local.remove(key);
    } catch (error) {
      console.error(`Error removing metadata for closed tab ${tabId}:`, error);
    }
  });
}
