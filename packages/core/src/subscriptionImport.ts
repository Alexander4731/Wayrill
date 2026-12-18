import { decodeBase64 } from './base64';
import { protocolLink } from './protocolLinks';
import type { SettingValue } from './settings';
import { isSip008Server, sip008Outbound, sip008Rows } from './sip008';
import { boundedText } from './text';
import { jsonArray, jsonRecord, jsonText, parseJson } from './xrayJson';

export const MAX_IMPORT = 32 * 1024 * 1024;
export const MAX_STASH = 64 * 1024 * 1024;
export const MAX_ENTRIES = 50000;

interface ImportedProfile {
  kind: string;
  settings: Record<string, SettingValue>;
}
export interface ImportedEntry<P> {
  locked?: boolean;
  manual?: boolean;
  sourceName?: string;
  sourceProtocol?: string;
  sip008Id?: string;
  id: string;
  name: string;
  protocol: string;
  address: string;
  raw: string;
  profile: P | null;
  problem: string;
}
export interface ImportedGroup<E> {
  id: string;
  name: string;
  url: string;
  userAgent: string;
  headers: Record<string, string>;
  allowHttp: boolean;
  updatedAt: number | null;
  entries: E[];
}

export interface ProfileImportResult<G> {
  groups: G[];
  duplicates: number;
  rejected: number;
  problems: string[];
}
const record = (x: unknown): Record<string, unknown> =>
  x && typeof x === 'object' && !jsonArray(x) ? (x as Record<string, unknown>) : {};
const str = (x: unknown) => (typeof x === 'string' ? x : '');
const json = (x: unknown) => JSON.stringify(x);
const label = (x: string, fallback: string) => boundedText(x.trim(), 128) || fallback;

// A provider ID is scoped to one subscription. Never use it as a local Stash ID.
function entryIdentity(entry: ImportedEntry<ImportedProfile>) {
  return entry.profile
    ? json([
        entry.sip008Id,
        entry.profile.kind,
        Object.entries(entry.profile.settings)
          .filter(([key]) => key !== 'tag')
          .sort(([a], [b]) => a.localeCompare(b)),
      ])
    : entry.raw;
}
function sourceIdentity(entry: ImportedEntry<ImportedProfile>) {
  return entry.sip008Id
    ? json([entry.sip008Id])
    : json([entry.sourceName ?? entry.name, entry.sourceProtocol ?? entry.protocol]);
}

/** Match exact definitions first. A changed definition can claim a previous
 * entry only through a unique provider ID or an unambiguous name and protocol. */
export function matchSubscriptionEntries<E extends ImportedEntry<ImportedProfile>>(
  old: E[],
  incoming: E[],
) {
  const identities = new Map<string, E[]>();
  // Reverse once and pop so matching preserves source order without the
  // quadratic array shifts caused by large sets of equivalent profiles.
  for (let i = old.length - 1; i >= 0; i--) {
    const entry = old[i];
    const key = entryIdentity(entry);
    const entries = identities.get(key) ?? [];
    entries.push(entry);
    identities.set(key, entries);
  }
  const used = new Set<string>();
  const matches = incoming.map((entry) => {
    const previous = identities.get(entryIdentity(entry))?.pop();
    if (previous) used.add(previous.id);
    return previous;
  });
  const remaining = new Map<string, E[]>(),
    counts = new Map<string, number>();
  for (const entry of old)
    if (!used.has(entry.id)) {
      const name = sourceIdentity(entry),
        entries = remaining.get(name) ?? [];
      entries.push(entry);
      remaining.set(name, entries);
    }
  incoming.forEach((entry, i) => {
    if (matches[i]) return;
    const key = sourceIdentity(entry);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  });

  if (!incoming.some((entry) => entry.profile) && old.some((entry) => entry.profile))
    throw new Error(
      'The subscription returned no usable outbounds. Existing entries were preserved.',
    );
  return incoming.map((entry, i) => {
    const exact = matches[i];
    if (exact) return { exact, candidates: undefined };
    const key = sourceIdentity(entry);
    const candidates = counts.get(key) === 1 ? remaining.get(key) : undefined;
    if (!entry.profile && candidates?.some((previous) => previous.profile))
      throw new Error(
        'A replacement outbound could not be imported. Existing entries were preserved.',
      );
    return { exact, candidates };
  });
}

/** Share document parsing across the desktop, service, Pool and Aquifer.
 * Each app still validates the resulting profiles against its own node schema. */
export function createSubscriptionImporter<P extends ImportedProfile>({
  parseStash,
  vlessLink,
  xrayOutbound,
  maxConfigBytes,
}: {
  parseStash: (text: string) => { groups: ImportedGroup<ImportedEntry<P>>[] };
  vlessLink: (text: string) => P;
  xrayOutbound: (raw: unknown) => P;
  maxConfigBytes: number;
}) {
  type StashEntry = ImportedEntry<P>;
  type StashGroup = ImportedGroup<StashEntry>;
  type ImportResult = ProfileImportResult<StashGroup>;
  function parseEntry(input: string | Record<string, unknown>, index = 1): StashEntry {
    const raw = typeof input === 'string' ? input : json(input);
    const result: StashEntry = {
      id: crypto.randomUUID(),
      name: `Configuration ${index}`,
      protocol: 'unknown',
      address: '',
      raw,
      profile: null,
      problem: '',
    };
    if (raw.length > 128 * 1024) {
      result.problem = 'Entry exceeds 128 KiB.';
      return result;
    }
    try {
      if (raw.trim().startsWith('{')) {
        const o = typeof input === 'string' ? record(parseJson(raw)) : input;
        if (isSip008Server(o)) {
          result.protocol = 'shadowsocks';
          result.name = label(str(o.remarks), label(str(o.server), result.name));
          const id = str(o.id).trim();
          if (id.length > 1024) throw new Error('SIP008 server ID is too long.');
          if (id) result.sip008Id = id;
          const outbound = sip008Outbound(o);
          result.address = outbound.settings.address;
          result.profile = xrayOutbound(outbound);
        } else {
          result.name = label(str(o.tag), result.name);
          result.protocol = str(o.protocol) || 'unknown';
          result.profile = xrayOutbound(o);
        }
      } else {
        const match = /^([a-z][a-z0-9+.-]*):\/\//i.exec(raw);
        if (!match) throw new Error('Unrecognized configuration format.');
        result.protocol = match[1].toLowerCase();
        try {
          const u = new URL(raw);
          result.name = label(decodeURIComponent(u.hash.slice(1)), result.name);
          if (result.protocol === 'vless' || u.username)
            result.address = u.hostname.replace(/^\[|\]$/g, '');
        } catch {
          /* Protocol-specific opaque URI; retain original. */
        }
        if (result.protocol === 'vless') result.profile = vlessLink(raw);
        else {
          const parsed = protocolLink(raw, maxConfigBytes);
          if (parsed.name) result.name = label(parsed.name, result.name);
          result.profile = xrayOutbound(parsed.config);
          result.address = jsonText(record(parsed.config.settings).address ?? result.address);
        }
      }
      result.address = String(result.profile.settings.address ?? result.address);
    } catch (problem) {
      result.problem = problem instanceof Error ? problem.message : 'Could not map configuration.';
    }
    return result;
  }
  function newGroup(name: string): StashGroup {
    return {
      id: crypto.randomUUID(),
      name: label(name, 'Imported configurations'),
      url: '',
      userAgent: '',
      headers: {},
      allowHttp: false,
      updatedAt: Date.now(),
      entries: [],
    };
  }
  function metadata(raw: unknown): StashGroup | null {
    const o = record(raw);
    const url = str(o.url ?? o.Url);
    if (!url) return null;
    const group = newGroup(str(o.remarks ?? o.Remarks ?? o.name));
    group.url = url;
    group.userAgent = str(o.userAgent ?? o.UserAgent);
    group.allowHttp = o.allowInsecureUrl === true;
    group.updatedAt = null;
    const headers = o.requestHeaders ?? o.RequestHeaders;
    if (headers) {
      let h: unknown = headers;
      if (typeof headers === 'string') h = parseJson(headers);
      if (!Object.values(record(h)).every((v) => typeof v === 'string'))
        throw new Error('Request headers must contain text values.');
      group.headers = record(h) as Record<string, string>;
    }
    return group;
  }
  function importProfiles(input: string, name = 'Imported configurations'): ImportResult {
    const bytes = new TextEncoder().encode(input).length;
    if (bytes > MAX_IMPORT) {
      if (bytes <= MAX_STASH && input.trimStart().startsWith('{')) {
        try {
          const o: unknown = parseJson(input);
          if (jsonRecord(o) && o.format === 'wayrill.stash')
            return {
              ...parseStash(input),
              duplicates: 0,
              rejected: 0,
              problems: [],
            };
        } catch {
          /* Preserve the generic size error for other inputs. */
        }
      }
      throw new Error('Import exceeds 32 MiB; Wayrill stash files support 64 MiB.');
    }
    let text = input.replace(/^\uFEFF/, '').trim();
    if (!text) throw new Error('The import is empty.');
    if (!text.startsWith('{') && !text.startsWith('[') && !text.includes('://'))
      text = decodeBase64(text).trim();
    const result: ImportResult = {
        groups: [],
        duplicates: 0,
        rejected: 0,
        problems: [],
      },
      group = newGroup(name);
    let rows: unknown[];
    if (text.startsWith('{') || text.startsWith('[')) {
      let value: unknown;
      try {
        value = parseJson(text);
      } catch {
        throw new Error('Invalid subscription/configuration JSON.');
      }
      const o = record(value);
      if (jsonRecord(o) && o.format === 'wayrill.stash')
        return { ...parseStash(text), duplicates: 0, rejected: 0, problems: [] };
      const servers = sip008Rows(value);
      if (servers) rows = servers;
      else if (jsonArray(value)) rows = value;
      else if (jsonArray(o.outbounds)) rows = o.outbounds;
      else if (jsonArray(o.subItem)) rows = o.subItem;
      else if (jsonArray(o.subscriptions)) rows = o.subscriptions;
      else rows = [value];
    } else
      rows = text
        .split(/\r?\n/)
        .map((x) => x.trim())
        .filter((x) => x && !x.startsWith('#'));
    if (rows.length > MAX_ENTRIES) throw new Error('An import may contain at most 50,000 entries.');
    const seen = new Set<string>();
    const serverIds = new Set<string>();
    rows.forEach((row, index) => {
      const sub = jsonRecord(row) && !isSip008Server(row) ? metadata(row) : null;
      if (sub) {
        const source = record(row);
        if (
          ['MoreUrl', 'moreUrl', 'ConvertTarget', 'convertTarget', 'Filter', 'filter'].some(
            (key) => source[key],
          )
        )
          result.problems.push(
            `Group ${sub.name}: source-app conversion, extra URLs and filter preferences are not imported. Add extra URLs as separate groups.`,
          );
        result.groups.push(sub);
        return;
      }
      const entry = parseEntry(
        typeof row === 'string' || jsonRecord(row) ? row : json(row),
        index + 1,
      );
      if (entry.protocol === 'unknown') {
        result.rejected++;
        if (result.problems.length < 30)
          result.problems.push(`Entry ${index + 1}: ${entry.problem}`);
        return;
      }
      const identity = entryIdentity(entry);
      if (seen.has(identity)) {
        result.duplicates++;
        return;
      }
      if (entry.sip008Id) {
        if (serverIds.has(entry.sip008Id))
          throw new Error('Conflicting entries for the same SIP008 server ID.');
        serverIds.add(entry.sip008Id);
      }
      seen.add(identity);
      group.entries.push(entry);
    });
    if (group.entries.length) result.groups.unshift(group);
    if (!result.groups.length)
      throw new Error('No recognizable configurations or subscription groups were found.');
    return result;
  }

  return { parseEntry, importProfiles };
}
