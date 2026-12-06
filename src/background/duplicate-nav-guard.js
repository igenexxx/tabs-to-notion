/**
 * Real-Time Duplicate URL Navigation Guard (Shadow DOM Banner) & Omnibox 'tt' Switcher
 */

import { normalizeTabUrl, getTabKeepPriority } from '../utils/tab-dedupe.js';
import { isProbingAllowedUrl } from '../utils/tab-diagnostics.js';
import { getAllSavedItems } from '../utils/vault-storage.js';
import { isRecentlyRestoredUrl, restoreSingleTab } from './tab-restorer.js';

export const DUPLICATE_GUARD_STORAGE_KEY = 'duplicate_nav_guard_enabled';

const dismissedNavPairs = new Map();
const DISMISS_TTL_MS = 10 * 60 * 1000;

function escapeOmniboxXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export async function isDuplicateGuardEnabled(storage = globalThis.chrome?.storage?.local) {
  if (!storage) return true;
  try {
    const res = await storage.get(DUPLICATE_GUARD_STORAGE_KEY);
    if (res && typeof res[DUPLICATE_GUARD_STORAGE_KEY] === 'boolean') {
      return res[DUPLICATE_GUARD_STORAGE_KEY];
    }
    return true;
  } catch {
    return true;
  }
}

export function markDuplicatePairDismissed(tabId, normUrl, nowMs = Date.now()) {
  if (tabId == null || !normUrl) return;
  dismissedNavPairs.set(`${tabId}:${normUrl}`, nowMs + DISMISS_TTL_MS);
}

function isPairDismissed(tabId, normUrl, nowMs = Date.now()) {
  const key = `${tabId}:${normUrl}`;
  const exp = dismissedNavPairs.get(key);
  if (!exp) return false;
  if (nowMs > exp) {
    dismissedNavPairs.delete(key);
    return false;
  }
  return true;
}

/**
 * Injected into the page in an isolated Shadow Root when navigating to an already-open URL.
 */
function renderDuplicateTabBannerInPage(payload) {
  const HOST_ID = 'tabs-exporter-dup-guard-root';
  const prev = document.getElementById(HOST_ID);
  if (prev) prev.remove();

  const host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText = 'position:fixed;top:16px;right:16px;z-index:2147483647;pointer-events:auto;';

  const shadow = host.attachShadow({ mode: 'open' });

  const badges = [];
  if (payload.pinned) badges.push('📌 Pinned');
  if (payload.groupTitle) badges.push(`🗂️ ${payload.groupTitle}`);
  if (payload.otherWindow) badges.push('🪟 Другое окно');

  const safeTitle = String(payload.title || payload.url || 'Existing Tab')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const safeBadges = badges.join(' · ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  shadow.innerHTML = `
    <style>
      .card {
        width: 340px;
        background: #1e1e2e;
        color: #cdd6f4;
        border: 1px solid rgba(203, 166, 247, 0.55);
        border-radius: 12px;
        padding: 12px 14px;
        font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
        font-size: 12px;
        line-height: 1.4;
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55);
        animation: slideIn 0.2s ease-out;
      }
      @keyframes slideIn {
        from { opacity: 0; transform: translateY(-8px); }
        to { opacity: 1; transform: translateY(0); }
      }
      .hdr {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-weight: 700;
        color: #cba6f7;
        margin-bottom: 4px;
      }
      .close-x {
        background: none;
        border: none;
        color: #6c7086;
        font-size: 15px;
        cursor: pointer;
        padding: 0 2px;
      }
      .close-x:hover { color: #cdd6f4; }
      .tab-name {
        font-weight: 600;
        color: #cdd6f4;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        margin-bottom: 3px;
      }
      .meta {
        font-size: 11px;
        color: #a6adc8;
        margin-bottom: 10px;
      }
      .actions {
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
      }
      button.act {
        border-radius: 7px;
        padding: 5px 9px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        border: 1px solid transparent;
      }
      .btn-primary {
        background: linear-gradient(135deg, #cba6f7, #89b4fa);
        color: #11111b;
        flex: 1;
      }
      .btn-secondary {
        background: #181825;
        color: #cdd6f4;
        border-color: #313244;
      }
      .btn-secondary:hover {
        border-color: #89b4fa;
      }
    </style>
    <div class="card">
      <div class="hdr">
        <span>🔁 Эта вкладка уже открыта</span>
        <button class="close-x" id="dup-dismiss" title="Оставить обе вкладки">&times;</button>
      </div>
      <div class="tab-name" title="${safeTitle}">${safeTitle}</div>
      ${safeBadges ? `<div class="meta">${safeBadges}</div>` : '<div class="meta">Найдена открытая копия этого URL</div>'}
      <div class="actions">
        <button class="act btn-primary" id="dup-switch-close">Переключиться и закрыть дубль</button>
        <button class="act btn-secondary" id="dup-switch-only">Переключиться</button>
      </div>
    </div>
  `;

  const cleanup = () => {
    if (host.parentNode) host.remove();
  };

  const timer = setTimeout(cleanup, 10000);

  shadow.getElementById('dup-dismiss').addEventListener('click', () => {
    clearTimeout(timer);
    chrome.runtime.sendMessage({
      action: 'DISMISS_DUPLICATE_BANNER',
      duplicateTabId: payload.duplicateTabId,
      normUrl: payload.normUrl
    });
    cleanup();
  });

  shadow.getElementById('dup-switch-close').addEventListener('click', () => {
    clearTimeout(timer);
    chrome.runtime.sendMessage({
      action: 'SWITCH_TO_EXISTING_TAB',
      existingTabId: payload.existingTabId,
      existingWindowId: payload.existingWindowId,
      duplicateTabId: payload.duplicateTabId,
      closeDuplicate: true
    });
    cleanup();
  });

  shadow.getElementById('dup-switch-only').addEventListener('click', () => {
    clearTimeout(timer);
    chrome.runtime.sendMessage({
      action: 'SWITCH_TO_EXISTING_TAB',
      existingTabId: payload.existingTabId,
      existingWindowId: payload.existingWindowId,
      duplicateTabId: payload.duplicateTabId,
      closeDuplicate: false
    });
    cleanup();
  });

  (document.body || document.documentElement).appendChild(host);
}

export async function switchToExistingTab(payload, chromeApi = globalThis.chrome) {
  const { existingTabId, existingWindowId, duplicateTabId, closeDuplicate } = payload || {};
  if (existingTabId == null) return { ok: false };

  try {
    await chromeApi.tabs.update(existingTabId, { active: true });
    if (existingWindowId != null && chromeApi.windows?.update) {
      await chromeApi.windows.update(existingWindowId, { focused: true });
    }
    if (closeDuplicate && duplicateTabId != null && duplicateTabId !== existingTabId) {
      await chromeApi.tabs.remove(duplicateTabId);
    }
    return { ok: true };
  } catch (err) {
    console.warn('[Duplicate Nav Guard] Failed to switch to existing tab:', err);
    return { ok: false, error: err.message };
  }
}

export function initDuplicateNavGuard() {
  if (!chrome?.tabs?.onUpdated) return;

  chrome.tabs.onRemoved.addListener((tabId) => {
    for (const key of dismissedNavPairs.keys()) {
      if (key.startsWith(`${tabId}:`)) {
        dismissedNavPairs.delete(key);
      }
    }
  });

  chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
    if (changeInfo.status !== 'complete') return;
    if (!tab || !tab.active || !isProbingAllowedUrl(tab.url)) return;
    if (!chrome?.scripting?.executeScript) return;

    const enabled = await isDuplicateGuardEnabled();
    if (!enabled) return;

    if (isRecentlyRestoredUrl(tab.url)) return;

    const normUrl = normalizeTabUrl(tab.url);
    if (!normUrl || isPairDismissed(tabId, normUrl)) return;

    try {
      const allTabs = await chrome.tabs.query({});
      const matches = allTabs.filter(
        t => t.id !== tabId && t.url && normalizeTabUrl(t.url) === normUrl
      );
      if (matches.length === 0) return;

      matches.sort((a, b) => getTabKeepPriority(b) - getTabKeepPriority(a));
      const bestExisting = matches[0];

      let groupTitle = null;
      if (bestExisting.groupId != null && bestExisting.groupId !== -1 && chrome.tabGroups?.get) {
        try {
          const grp = await chrome.tabGroups.get(bestExisting.groupId);
          groupTitle = grp?.title || `Group ${bestExisting.groupId}`;
        } catch {}
      }

      await chrome.scripting.executeScript({
        target: { tabId },
        func: renderDuplicateTabBannerInPage,
        args: [{
          existingTabId: bestExisting.id,
          existingWindowId: bestExisting.windowId,
          duplicateTabId: tabId,
          normUrl,
          title: bestExisting.title || bestExisting.url,
          url: bestExisting.url,
          pinned: Boolean(bestExisting.pinned),
          groupTitle,
          otherWindow: bestExisting.windowId !== tab.windowId
        }]
      });
    } catch (err) {
      // Restricted pages or closed mid-navigation can be safely ignored
    }
  });
}

export function initOmniboxTabSearch() {
  if (!chrome?.omnibox) return;

  try {
    chrome.omnibox.setDefaultSuggestion({
      description: '🔍 Перейти к открытой или сохранённой вкладке: <match>%s</match>'
    });
  } catch {}

  chrome.omnibox.onInputChanged.addListener(async (text, suggest) => {
    const q = String(text || '').trim().toLowerCase();
    if (!q) {
      suggest([]);
      return;
    }

    try {
      const [openTabs, openGroups, vaultData] = await Promise.all([
        chrome.tabs.query({}),
        chrome.tabGroups?.query ? chrome.tabGroups.query({}).catch(() => []) : Promise.resolve([]),
        getAllSavedItems('all').catch(() => ({ items: [] }))
      ]);

      const groupMap = new Map(openGroups.map(g => [g.id, g]));
      const suggestions = [];

      for (const t of openTabs) {
        if (!t.url) continue;
        const grp = (t.groupId != null && t.groupId !== -1) ? groupMap.get(t.groupId) : null;
        const grpTitle = grp?.title || '';
        const hay = `${t.title || ''} ${t.url} ${grpTitle}`.toLowerCase();
        if (hay.includes(q)) {
          const grpTag = grpTitle ? ` [${escapeOmniboxXml(grpTitle)}]` : '';
          suggestions.push({
            content: `open:${t.id}:${t.windowId}`,
            description: `🟢 Открыта${grpTag}: <match>${escapeOmniboxXml((t.title || 'Untitled').slice(0, 55))}</match> <dim>— ${escapeOmniboxXml(t.url.slice(0, 60))}</dim>`
          });
          if (suggestions.length >= 5) break;
        }
      }

      if (suggestions.length < 7 && Array.isArray(vaultData?.items)) {
        const openNormSet = new Set(openTabs.map(t => normalizeTabUrl(t.url)).filter(Boolean));
        for (const item of vaultData.items) {
          if (!item.url || openNormSet.has(normalizeTabUrl(item.url))) continue;
          const grpTitle = item.group?.title || '';
          const hay = `${item.title || ''} ${item.url} ${grpTitle}`.toLowerCase();
          if (hay.includes(q)) {
            const grpTag = grpTitle ? ` [${escapeOmniboxXml(grpTitle)}]` : '';
            suggestions.push({
              content: `vault:${item.snapshotId}::${item.itemId}`,
              description: `🗄️ Storage${grpTag}: <match>${escapeOmniboxXml((item.title || 'Untitled').slice(0, 55))}</match> <dim>— ${escapeOmniboxXml(item.domain || '')}</dim>`
            });
            if (suggestions.length >= 7) break;
          }
        }
      }

      suggest(suggestions);
    } catch {
      suggest([]);
    }
  });

  chrome.omnibox.onInputEntered.addListener(async (text, disposition) => {
    const raw = String(text || '').trim();
    if (!raw) return;

    // Check active tab so if user typed from an empty New Tab we can clean it up
    let activeTabs = [];
    try {
      activeTabs = await chrome.tabs.query({ active: true, currentWindow: true });
    } catch {}
    const currentTab = activeTabs[0] || null;
    const isCurrentBlankNewTab = Boolean(
      currentTab &&
      (currentTab.url === 'chrome://newtab/' || currentTab.url === 'about:blank')
    );

    if (raw.startsWith('open:')) {
      const parts = raw.split(':');
      const existingTabId = parseInt(parts[1], 10);
      const existingWindowId = parseInt(parts[2], 10);
      if (!Number.isNaN(existingTabId)) {
        await switchToExistingTab({
          existingTabId,
          existingWindowId: Number.isNaN(existingWindowId) ? undefined : existingWindowId,
          duplicateTabId: isCurrentBlankNewTab ? currentTab.id : null,
          closeDuplicate: isCurrentBlankNewTab
        });
      }
      return;
    }

    if (raw.startsWith('vault:')) {
      const payload = raw.slice('vault:'.length);
      const sepIdx = payload.indexOf('::');
      const snapshotId = sepIdx !== -1 ? payload.slice(0, sepIdx) : 'all';
      const itemId = sepIdx !== -1 ? payload.slice(sepIdx + 2) : payload;
      const { items } = await getAllSavedItems(snapshotId);
      const found = items.find(i => i.itemId === itemId);
      if (found) {
        await restoreSingleTab(found, {
          active: disposition !== 'newBackgroundTab',
          windowTarget: 'current',
          preserveGroup: true
        });
        if (isCurrentBlankNewTab && currentTab?.id != null) {
          try { await chrome.tabs.remove(currentTab.id); } catch {}
        }
      }
      return;
    }

    // Raw text fallback: try matching open tab first (by normalized URL or substring)
    const q = raw.toLowerCase();
    const maybeNorm = raw.includes('.') ? normalizeTabUrl(raw.startsWith('http') ? raw : `https://${raw}`) : '';
    const openTabs = await chrome.tabs.query({});
    const match = openTabs.find(t =>
      (maybeNorm && normalizeTabUrl(t.url) === maybeNorm) ||
      `${t.title || ''} ${t.url || ''}`.toLowerCase().includes(q)
    );
    if (match) {
      await switchToExistingTab({
        existingTabId: match.id,
        existingWindowId: match.windowId,
        duplicateTabId: isCurrentBlankNewTab ? currentTab.id : null,
        closeDuplicate: isCurrentBlankNewTab
      });
    }
  });
}
