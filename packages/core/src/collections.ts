/** Preserve the array identity used by graph and Stash caches until an item changes. */
export function mapChanged<T>(items: T[], edit: (item: T) => T): T[] {
  let result: T[] | undefined;
  for (let i = 0; i < items.length; i++) {
    const next = edit(items[i]);
    if (next !== items[i]) {
      result ??= items.slice();
      result[i] = next;
    }
  }
  return result ?? items;
}
