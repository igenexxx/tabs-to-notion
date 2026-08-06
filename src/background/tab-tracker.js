/**
 * Tab metadata lifecycle tracker in chrome.storage.local
 */

function getStorageKey(tabId) {
  return `tab_meta_${tabId}`;
}

export function initTabTracker() {
  // Initialize metadata for existing open tabs on Service Worker startup
  chrome.tabs.query({}).then(async (tabs) => {
    try {
      const now = new Date().toISOString();
      const storageData = {};

      for (const tab of tabs) {
        if (tab.id) {
          const key = getStorageKey(tab.id);
          const existing = await chrome.storage.local.get(key);
          if (!existing[key]) {
            storageData[key] = {
              createdAt: now,
              updatedAt: now
            };
          }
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
    if (!tab.id) return;
    try {
      const now = new Date().toISOString();
      const key = getStorageKey(tab.id);
      await chrome.storage.local.set({
        [key]: {
          createdAt: now,
          updatedAt: now
        }
      });
    } catch (error) {
      console.error(`Error saving metadata for created tab ${tab.id}:`, error);
    }
  });

  // Track when a tab is updated (navigation, title change, URL change)
  chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
    if (!changeInfo.url && !changeInfo.title && changeInfo.status !== 'complete') {
      return;
    }
    try {
      const now = new Date().toISOString();
      const key = getStorageKey(tabId);
      const result = await chrome.storage.local.get(key);
      const existing = result[key] || { createdAt: now };

      await chrome.storage.local.set({
        [key]: {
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
      const key = getStorageKey(tabId);
      await chrome.storage.local.remove(key);
    } catch (error) {
      console.error(`Error removing metadata for closed tab ${tabId}:`, error);
    }
  });
}
