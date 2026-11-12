/** Deterministic local search over only the already-authorised plan snapshot.
 * The caller scopes records by account, active tab and visibility BEFORE indexing them.
 * Changing a title/file requires rebuilding the records from the latest snapshot.
 */
export interface SearchEntry {
  id: string;
  title: string;
  description?: string | null;
  address?: string | null;
  tags: readonly string[];
  lineName?: string;
  tabNames?: readonly string[];
  attachmentNames?: readonly string[];
}
export function searchFold(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('und');
}
export function searchEntries<T extends SearchEntry>(entries: readonly T[], query: string, tags: readonly string[] = [], max = 200): T[] {
  const needle = searchFold(query.trim());
  const wanted = tags.map(searchFold);
  if (!needle && !wanted.length) return [];
  if (!Number.isSafeInteger(max) || max < 1) return [];
  const results: T[] = [];
  for (const item of entries) {
    const own = item.tags.map(searchFold);
    if (!wanted.every((tag) => own.includes(tag))) continue;
    if (needle && !searchFold([
      item.id, item.title, item.description ?? '', item.address ?? '',
      item.lineName ?? '', ...(item.tabNames ?? []), ...item.tags,
      ...(item.attachmentNames ?? []),
    ].join('\n')).includes(needle)) continue;
    results.push(item);
    if (results.length >= max) break;
  }
  return results;
}
