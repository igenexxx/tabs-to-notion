/**
 * Background Service Worker Entry Point
 */

import { saveSnapshotFromTabs } from './src/utils/vault-storage.js';
import { initTabTracker, getTabMetadataMap } from './src/background/tab-tracker.js';
import { probeTabsResources, discardTabsInBackground } from './src/background/resource-probe.js';
import { restoreSingleTab, restoreTabsBatch } from './src/background/tab-restorer.js';
import {
  initDuplicateNavGuard,
  initOmniboxTabSearch,
  switchToExistingTab,
  markDuplicatePairDismissed
} from './src/background/duplicate-nav-guard.js';
import { buildSmartGroupProposal, applySmartTabGroups } from './src/background/smart-grouper.js';
import {
  getModelsStatus,
  downloadMlModels,
  clearMlModelCache
} from './src/background/offscreen-ml-client.js';
import {
  getGroupsMap,
  processAiCommandStreaming,
  processVaultAiCommandStreaming,
  processAiCommandInBackground
} from './src/background/ai-command-orchestrator.js';

// Initialize background listeners
initTabTracker();
initDuplicateNavGuard();
initOmniboxTabSearch();

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (!request || !request.action) return false;

  if (request.action === 'PROCESS_AI_COMMAND') {
    processAiCommandInBackground(request.prompt, request.scope).then(sendResponse);
    return true;
  }

  if (request.action === 'PREVIEW_SMART_GROUPS') {
    (async () => {
      try {
        const queryOpts = request.scope === 'current' ? { currentWindow: true } : {};
        const tabs = await chrome.tabs.query(queryOpts);
        const proposal = await buildSmartGroupProposal(tabs);
        sendResponse({ ok: true, ...proposal });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || String(err) });
      }
    })();
    return true;
  }

  if (request.action === 'APPLY_SMART_GROUPS') {
    (async () => {
      try {
        const res = await applySmartTabGroups(request.groups || []);
        sendResponse({ ok: true, ...res });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || String(err) });
      }
    })();
    return true;
  }

  if (request.action === 'GET_ML_MODELS_STATUS') {
    getModelsStatus().then(sendResponse).catch((err) =>
      sendResponse({ ok: false, error: err?.message || String(err) })
    );
    return true;
  }

  if (request.action === 'DOWNLOAD_ML_MODELS') {
    downloadMlModels(request.modelKey || 'all', Boolean(request.forceRemote))
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (request.action === 'CLEAR_ML_MODEL_CACHE') {
    clearMlModelCache(request.modelKey || 'all')
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (request.action === 'PROBE_TABS_RESOURCES') {
    (async () => {
      const queryOpts = request.scope === 'current' ? { currentWindow: true } : {};
      const tabs = await chrome.tabs.query(queryOpts);
      const profiles = await probeTabsResources(tabs);
      sendResponse({ ok: true, profiles });
    })();
    return true;
  }

  if (request.action === 'DISCARD_TABS') {
    discardTabsInBackground(request.tabIds || []).then((res) => sendResponse({ ok: true, ...res }));
    return true;
  }

  if (request.action === 'ARCHIVE_AND_CLOSE_TABS') {
    (async () => {
      try {
        const targetIdSet = new Set(request.tabIds || []);
        const allTabs = await chrome.tabs.query({});
        const targetTabs = allTabs.filter((t) => targetIdSet.has(t.id));
        if (targetTabs.length === 0) {
          sendResponse({ ok: false, reason: 'No matching tabs to archive.' });
          return;
        }
        const [groupsMap, metaMap] = await Promise.all([
          getGroupsMap({}),
          getTabMetadataMap(targetTabs)
        ]);
        const snapshot = await saveSnapshotFromTabs(targetTabs, groupsMap, metaMap, {
          scope: 'archive',
          name: request.snapshotName || undefined
        });
        await chrome.tabs.remove(targetTabs.map((t) => t.id));
        sendResponse({
          ok: true,
          archivedCount: targetTabs.length,
          snapshotId: snapshot.id,
          snapshotName: snapshot.name
        });
      } catch (err) {
        sendResponse({ ok: false, reason: err.message });
      }
    })();
    return true;
  }

  if (request.action === 'RESTORE_SINGLE_TAB') {
    restoreSingleTab(request.item, request.options || {}).then(sendResponse);
    return true;
  }

  if (request.action === 'RESTORE_TABS_BATCH') {
    restoreTabsBatch(request.items || [], request.options || {}).then(sendResponse);
    return true;
  }

  if (request.action === 'SWITCH_TO_EXISTING_TAB') {
    switchToExistingTab(request).then(sendResponse);
    return true;
  }

  if (request.action === 'DISMISS_DUPLICATE_BANNER') {
    markDuplicatePairDismissed(request.duplicateTabId, request.normUrl);
    sendResponse({ ok: true });
    return false;
  }

  return false;
});

// Port streaming connection handler for real-time AI responses
chrome.runtime.onConnect.addListener((port) => {
  if (port.name === 'ai_stream') {
    port.onMessage.addListener(async (msg) => {
      if (msg.type === 'START_AI_COMMAND') {
        await processAiCommandStreaming(msg.prompt, msg.scope, port);
      } else if (msg.type === 'START_VAULT_AI_COMMAND') {
        await processVaultAiCommandStreaming(msg.prompt, msg.snapshotId, msg.windowTarget, port);
      }
    });
  }
});
