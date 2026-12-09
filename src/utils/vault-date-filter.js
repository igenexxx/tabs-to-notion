/**
 * Bilingual Natural-Language Date Constraint Parser for Chrome Storage Vault
 */

function startOfLocalDayMs(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0).getTime();
}

function endOfLocalDayMs(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999).getTime();
}

/**
 * Extracts temporal constraints from Russian or English natural-language queries.
 */
export function parseDateConstraints(query = '', now = new Date()) {
  const lower = String(query || '').toLowerCase();
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMs = nowDate.getTime();

  const isoMatch = lower.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (isoMatch) {
    const d = new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]));
    return {
      hasDateConstraint: true,
      fromMs: startOfLocalDayMs(d),
      toMs: endOfLocalDayMs(d),
      label: `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`
    };
  }

  const ruDateMatch = lower.match(/\b(\d{1,2})\.(\d{1,2})\.(20\d{2})\b/);
  if (ruDateMatch) {
    const d = new Date(Number(ruDateMatch[3]), Number(ruDateMatch[2]) - 1, Number(ruDateMatch[1]));
    return {
      hasDateConstraint: true,
      fromMs: startOfLocalDayMs(d),
      toMs: endOfLocalDayMs(d),
      label: `${ruDateMatch[1]}.${ruDateMatch[2]}.${ruDateMatch[3]}`
    };
  }

  if (lower.includes('позавчера') || lower.includes('day before yesterday')) {
    const d = new Date(nowMs - 2 * 86400000);
    return {
      hasDateConstraint: true,
      fromMs: startOfLocalDayMs(d),
      toMs: endOfLocalDayMs(d),
      label: 'day before yesterday'
    };
  }

  if (lower.includes('вчера') || lower.includes('yesterday')) {
    const d = new Date(nowMs - 86400000);
    return {
      hasDateConstraint: true,
      fromMs: startOfLocalDayMs(d),
      toMs: endOfLocalDayMs(d),
      label: 'yesterday'
    };
  }

  if (lower.includes('сегодня') || lower.includes('today')) {
    return {
      hasDateConstraint: true,
      fromMs: startOfLocalDayMs(nowDate),
      toMs: endOfLocalDayMs(nowDate),
      label: 'today'
    };
  }

  const relDaysMatch = lower.match(/(?:за\s+(?:последние\s+)?|last\s+|past\s+)(\d+)\s*(дн|ден|day)/i);
  if (relDaysMatch) {
    const days = Math.max(1, parseInt(relDaysMatch[1], 10));
    return {
      hasDateConstraint: true,
      fromMs: nowMs - days * 86400000,
      toMs: nowMs,
      label: `last ${days}d`
    };
  }

  const relHoursMatch = lower.match(/(?:за\s+(?:последние\s+)?|last\s+|past\s+)(\d+)\s*(час|hour|h\b)/i);
  if (relHoursMatch) {
    const hours = Math.max(1, parseInt(relHoursMatch[1], 10));
    return {
      hasDateConstraint: true,
      fromMs: nowMs - hours * 3600000,
      toMs: nowMs,
      label: `last ${hours}h`
    };
  }

  if (lower.includes('прошлой недел') || lower.includes('last week')) {
    return {
      hasDateConstraint: true,
      fromMs: nowMs - 14 * 86400000,
      toMs: nowMs - 7 * 86400000,
      label: 'last week'
    };
  }

  if (lower.includes('этой недел') || lower.includes('за недел') || lower.includes('this week')) {
    return {
      hasDateConstraint: true,
      fromMs: nowMs - 7 * 86400000,
      toMs: nowMs,
      label: 'this week'
    };
  }

  return { hasDateConstraint: false, fromMs: null, toMs: null, label: null };
}

export function matchesDateConstraint(item, constraint) {
  if (!constraint || !constraint.hasDateConstraint) return true;
  const timestamps = [item?.savedAt, item?.createdAt, item?.updatedAt]
    .filter(Boolean)
    .map((ts) => new Date(ts).getTime())
    .filter((ms) => !Number.isNaN(ms));

  if (timestamps.length === 0) return false;
  return timestamps.some((ms) => ms >= constraint.fromMs && ms <= constraint.toMs);
}
