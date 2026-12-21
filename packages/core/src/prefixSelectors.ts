export interface OutboundRename {
  previous: string;
  tag: string;
  others: ReadonlySet<string>;
}

/** Preserve prefix queries. Only a selector naming one isolated outbound is
 * safe to rewrite. Check both the renamed member and any new prefix matches. */
export function renameSelectorPrefixes(
  prefixes: string[],
  { previous, tag, others }: OutboundRename,
) {
  const selects = (name: string) => prefixes.some((p) => name.startsWith(p));
  if (prefixes.includes(previous) && ![...others].some((name) => name.startsWith(previous))) {
    for (const name of others) {
      if (name.startsWith(tag) && !selects(name))
        throw new Error(
          'This tag would add another outbound to a policy group or observatory. Choose a more specific tag.',
        );
    }
    return prefixes.map((p) => (p === previous ? tag : p));
  }
  if (selects(previous) !== selects(tag))
    throw new Error(
      'This rename changes policy group or observatory prefix membership. Adjust those prefixes first, or keep a tag matching the existing prefixes.',
    );
  return prefixes;
}

// Xray matches outbound tags by prefix. Sorted exclusions let us preserve an
// exact set without checking every selected tag against every other outbound.
export function prefixMatches(sorted: readonly string[], prefix: string): boolean {
  let low = 0,
    high = sorted.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (sorted[middle] < prefix) low = middle + 1;
    else high = middle;
  }
  return low < sorted.length && sorted[low].startsWith(prefix);
}

export function compactSelectors(
  selected: readonly string[],
  all: readonly string[],
  reservedPrefixes: readonly string[],
): string[] {
  const members = new Set(selected);
  const excluded = [...all.filter((tag) => !members.has(tag)), ...reservedPrefixes].sort();
  const prefixes = new Set<string>();
  for (const tag of members) {
    let prefix = '';
    // Prefixes must end at a Unicode code point, never half an emoji surrogate.
    for (const character of tag) {
      prefix += character;
      if (!prefixMatches(excluded, prefix)) break;
    }
    if (!prefix || prefixMatches(excluded, prefix))
      throw new Error(`Outbound tag ${tag} cannot select an exact member set.`);
    prefixes.add(prefix);
  }
  const result: string[] = [];
  for (const prefix of [...prefixes].sort()) {
    if (!result.length || !prefix.startsWith(result.at(-1)!)) result.push(prefix);
  }
  return result;
}
