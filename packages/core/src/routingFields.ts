import { jsonEqual, patchProjection } from './xrayJson';
import type { NativeProjection } from './nativeProjection';

/** The pinned core gives `domains` precedence, but `sourceIP` precedence over `source`. */
export function effectiveRoutingFields(raw: Record<string, unknown>): Record<string, unknown> {
  return {
    ...raw,
    ...(raw.domains != null ? { domain: raw.domains } : {}),
    ...(raw.sourceIP == null && raw.source != null ? { sourceIP: raw.source } : {}),
  };
}

/** Preserve untouched native JSON; a named edit replaces all spellings of that predicate. */
export function projectNativeRule(
  rule: { native?: NativeProjection },
  fields: Record<string, unknown>,
): Record<string, unknown> {
  if (!rule.native) return fields;
  const result = patchProjection(rule.native.original, rule.native.projection, fields);
  for (const [key, alias] of [
    ['domain', 'domains'],
    ['sourceIP', 'source'],
  ])
    if (!jsonEqual(rule.native.projection[key], fields[key])) delete result[alias];
  return result;
}

// Scan inwards once. A trailing /,+$/ can rescan a long run of interior commas.
export function trimRuleCommas(line: string) {
  let start = 0,
    end = line.length;
  while (line[start] === ',') start++;
  while (end > start && line[end - 1] === ',') end--;
  return line.slice(start, end).trim();
}

export const listEntries = (value = '') =>
  value
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);
/** Comments are whole lines, so regexp anchors and literal # characters stay intact. */
export function routingListEntries(value = '', key: string) {
  if (!['domain', 'ip', 'sourceIP', 'localIP'].includes(key)) return listEntries(value);
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const entry = trimRuleCommas(line);
      if (key === 'domain' && /^(regexp|keyword)\s*:/.test(entry))
        return entry.replace(/^(regexp|keyword)\s*:\s*/, '$1:');
      return entry.replace(/\s+/g, '');
    })
    .filter(Boolean);
}
