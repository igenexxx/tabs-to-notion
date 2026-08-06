/**
 * Tab Sorting Engine
 */

export function sortFlatTabsByAge(tabs) {
  return [...tabs].sort((a, b) => b.ageMs - a.ageMs);
}

export function sortDomainGroupedTabsByAge(domainEntries) {
  const sortedEntries = [];
  for (const [domain, tabs] of domainEntries) {
    const sortedTabs = [...tabs].sort((a, b) => b.ageMs - a.ageMs);
    sortedEntries.push([domain, sortedTabs]);
  }
  return sortedEntries;
}
