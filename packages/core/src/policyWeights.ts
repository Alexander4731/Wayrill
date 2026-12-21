import { RE2JS } from 're2js';
import type { OutboundRename } from './prefixSelectors';
import { jsonArray, jsonRecord } from './xrayJson';

interface PolicyWeight {
  match: string;
  regexp?: boolean;
  value?: number;
}

export function validWeights(value: unknown): value is PolicyWeight[] {
  return (
    jsonArray(value) &&
    value.every(
      (w) =>
        jsonRecord(w) &&
        typeof w.match === 'string' &&
        w.match.length > 0 &&
        (w.regexp === undefined || typeof w.regexp === 'boolean') &&
        (w.value === undefined ||
          (typeof w.value === 'number' && Number.isFinite(w.value) && w.value >= 0)),
    )
  );
}

// Xray takes the first number in the matched text when the cost is zero or absent.
function automaticWeight(text: string) {
  const value = Number(text.match(/\d+(?:\.\d+)?/)?.[0] ?? 1);
  return Number.isFinite(value) ? value : 1;
}

export function policyWeight(costs: readonly PolicyWeight[], tag: string): number {
  for (const cost of costs) {
    let matched: string | null;
    if (cost.regexp) {
      const matcher = RE2JS.compile(cost.match).matcher(tag);
      matched = matcher.find() ? matcher.group() : null;
    } else matched = tag.includes(cost.match) ? cost.match : null;
    if (matched) return cost.value || automaticWeight(matched);
  }
  return 1;
}

/** A literal weight is a substring match. Only retarget it if it identifies
 * one server on both sides of the rename. Keep shared patterns intact. */
export function renamePolicyWeights(costs: unknown, { previous, tag, others }: OutboundRename) {
  if (!validWeights(costs))
    throw new Error('Review invalid Least Load weights before renaming this outbound.');
  const exact = (cost: PolicyWeight) => !cost.regexp && cost.match === previous;
  let updated = costs;
  if (
    costs.some(exact) &&
    ![...others].some((name) => name.includes(previous) || name.includes(tag))
  ) {
    updated = costs.map((cost) => {
      if (!exact(cost)) return cost;
      const weight = automaticWeight(previous);
      return !cost.value && weight !== automaticWeight(tag)
        ? { ...cost, match: tag, value: weight }
        : { ...cost, match: tag };
    });
  }
  if (policyWeight(costs, previous) !== policyWeight(updated, tag))
    throw new Error(
      'This tag would change a Least Load weight. Adjust the matching cost first or choose a different tag.',
    );
  return updated;
}
