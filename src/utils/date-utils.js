/**
 * Utility functions for date formatting and age calculations
 */

export function formatDate(isoStr) {
  if (!isoStr) return 'N/A';
  try {
    const d = new Date(isoStr);
    return d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return isoStr;
  }
}

export function computeTabAge(createdIso) {
  const fallbackDate = new Date().toISOString();
  const validIso = createdIso || fallbackDate;
  const createdMs = new Date(validIso).getTime();
  const nowMs = Date.now();
  const ageMs = Math.max(0, nowMs - createdMs);
  const ageMinutes = Math.round(ageMs / (1000 * 60));

  let ageStr = `${ageMinutes}m ago`;
  if (ageMinutes >= 1440) {
    ageStr = `${(ageMinutes / 1440).toFixed(1)}d ago`;
  } else if (ageMinutes >= 60) {
    ageStr = `${(ageMinutes / 60).toFixed(1)}h ago`;
  }

  return {
    ageMs,
    ageMinutes,
    ageStr
  };
}

export function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
