/**
 * Pure Diagnostics Evaluators for Stale (Idle) and Heavy (Resource-Intensive) Tabs
 */

export const DEFAULT_STALE_THRESHOLD_HOURS = 24;

export function formatIdleDuration(idleMs) {
  const safeMs = Math.max(0, Number(idleMs) || 0);
  const minutes = Math.round(safeMs / 60000);
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = safeMs / 3600000;
  if (hours < 24) {
    return `${hours.toFixed(1)}h`;
  }
  const days = safeMs / 86400000;
  return `${days.toFixed(1)}d`;
}

export function resolveLastActiveMs(tab, meta = {}, nowMs = Date.now()) {
  if (typeof tab?.lastAccessed === 'number' && tab.lastAccessed > 0) {
    return tab.lastAccessed;
  }
  for (const field of ['lastActivatedAt', 'updatedAt', 'createdAt']) {
    if (meta && meta[field]) {
      const parsed = new Date(meta[field]).getTime();
      if (!Number.isNaN(parsed) && parsed > 0) {
        return parsed;
      }
    }
  }
  return nowMs;
}

/**
 * Evaluates whether a tab is stale (inactive & silent for >= thresholdHours).
 */
export function evaluateStaleStatus(
  tab,
  meta = {},
  nowMs = Date.now(),
  thresholdHours = DEFAULT_STALE_THRESHOLD_HOURS
) {
  const lastActiveMs = resolveLastActiveMs(tab, meta, nowMs);
  const idleMs = Math.max(0, nowMs - lastActiveMs);
  const idleHours = idleMs / 3600000;
  const thresholdMs = Math.max(0, Number(thresholdHours) || DEFAULT_STALE_THRESHOLD_HOURS) * 3600000;

  const isBusyOrFocused = Boolean(tab?.active || tab?.audible);
  const isStale = !isBusyOrFocused && idleMs >= thresholdMs;

  return {
    isStale,
    idleMs,
    idleHours,
    lastActiveMs,
    idleLabel: `Idle ${formatIdleDuration(idleMs)}`
  };
}

/**
 * Checks whether chrome.scripting.executeScript is permitted on a given URL.
 */
export function isProbingAllowedUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return false;
    }
    const host = u.hostname.toLowerCase();
    if (
      host === 'chromewebstore.google.com' ||
      (host === 'chrome.google.com' && u.pathname.startsWith('/webstore'))
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Evaluates tab resource weight from runtime probe metrics (JS heap, DOM nodes, iframes, media).
 */
export function evaluateResourceWeight(probeData = null, tab = {}) {
  if (tab?.discarded) {
    return {
      level: 'discarded',
      isHeavy: false,
      isDiscardable: false,
      score: 0,
      jsHeapMb: 0,
      domNodes: 0,
      iframeCount: 0,
      mediaPlaying: 0,
      badge: '💤 Sleeping'
    };
  }

  const canDiscard = !tab?.active && !tab?.audible && !tab?.discarded;

  if (!probeData) {
    if (tab?.audible) {
      return {
        level: 'moderate',
        isHeavy: false,
        isDiscardable: false,
        score: 30,
        jsHeapMb: null,
        domNodes: null,
        iframeCount: 0,
        mediaPlaying: 1,
        badge: '🔊 Audio'
      };
    }
    return {
      level: 'unknown',
      isHeavy: false,
      isDiscardable: canDiscard,
      score: 0,
      jsHeapMb: null,
      domNodes: null,
      iframeCount: 0,
      mediaPlaying: 0,
      badge: ''
    };
  }

  if (probeData.timedOut) {
    return {
      level: 'heavy',
      isHeavy: true,
      isDiscardable: canDiscard,
      timedOut: true,
      score: 90,
      jsHeapMb: null,
      domNodes: null,
      iframeCount: 0,
      mediaPlaying: 0,
      badge: '⚠️ Busy / Hung'
    };
  }

  const jsHeapMb = typeof probeData.jsHeapMb === 'number' && probeData.jsHeapMb >= 0
    ? Math.round(probeData.jsHeapMb)
    : null;
  const domNodes = typeof probeData.domNodes === 'number' && probeData.domNodes >= 0
    ? Math.round(probeData.domNodes)
    : 0;
  const iframeCount = typeof probeData.iframeCount === 'number' && probeData.iframeCount >= 0
    ? Math.round(probeData.iframeCount)
    : 0;
  const mediaPlaying = (Number(probeData.mediaPlaying) || 0) + (tab?.audible ? 1 : 0);
  const transferMb = typeof probeData.transferMb === 'number' && probeData.transferMb >= 0
    ? probeData.transferMb
    : 0;

  const score = Math.round(
    (jsHeapMb || 0) * 0.5 +
    (domNodes / 100) +
    iframeCount * 4 +
    (mediaPlaying > 0 ? 12 : 0) +
    Math.min(20, transferMb * 0.5)
  );

  const isHeavy = (jsHeapMb !== null && jsHeapMb >= 100) || domNodes >= 4000 || score >= 60;
  const isModerate = !isHeavy && (
    (jsHeapMb !== null && jsHeapMb >= 50) ||
    domNodes >= 2000 ||
    score >= 30
  );
  const level = isHeavy ? 'heavy' : (isModerate ? 'moderate' : 'light');

  const metricParts = [];
  if (jsHeapMb !== null) {
    metricParts.push(`${jsHeapMb} MB`);
  }
  if (domNodes >= 1000) {
    metricParts.push(`${(domNodes / 1000).toFixed(1)}k DOM`);
  } else if (domNodes > 0 && jsHeapMb === null) {
    metricParts.push(`${domNodes} DOM`);
  }
  if (iframeCount >= 3 && metricParts.length < 2) {
    metricParts.push(`${iframeCount} iframes`);
  }

  const prefix = isHeavy ? '🔥 ' : (isModerate ? '⚡ ' : '');
  const badge = metricParts.length > 0 ? `${prefix}${metricParts.join(' · ')}` : '';

  return {
    level,
    isHeavy,
    isDiscardable: canDiscard,
    score,
    jsHeapMb,
    domNodes,
    iframeCount,
    mediaPlaying,
    transferMb,
    badge
  };
}
