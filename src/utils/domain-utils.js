/**
 * Utility functions for domain and URL processing
 */

export function extractDomain(urlStr) {
  if (!urlStr) return 'unknown';
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol === 'chrome:' || parsed.protocol === 'chrome-extension:') {
      return 'System & Extensions';
    }
    if (parsed.protocol === 'file:') {
      return 'Local Files';
    }
    return parsed.hostname || 'other';
  } catch {
    return 'other';
  }
}
