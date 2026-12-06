/**
 * Tab Sorting Engine (Age, Idle/Stale Duration, Resource Footprint)
 */

export function sortFlatTabsByAge(tabs) {
  return [...tabs].sort((a, b) => (b.ageMs || 0) - (a.ageMs || 0));
}

export function sortDomainGroupedTabsByAge(domainEntries) {
  const sortedEntries = [];
  for (const [domain, tabs] of domainEntries) {
    const sortedTabs = [...tabs].sort((a, b) => (b.ageMs || 0) - (a.ageMs || 0));
    sortedEntries.push([domain, sortedTabs]);
  }
  return sortedEntries;
}

export function sortFlatTabsByIdle(tabs) {
  return [...tabs].sort((a, b) => (b.idleMs || 0) - (a.idleMs || 0));
}

export function sortFlatTabsByResourceWeight(tabs) {
  return [...tabs].sort((a, b) => {
    const scoreDiff = (b.resource?.score || 0) - (a.resource?.score || 0);
    if (scoreDiff !== 0) return scoreDiff;
    return (b.resource?.jsHeapMb || 0) - (a.resource?.jsHeapMb || 0);
  });
}
