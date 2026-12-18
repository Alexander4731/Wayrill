import { jsonArray, parseJson } from '../graph/xrayJson';
import { DEFAULT_GROUP_ID, type StashDraft } from './stashModel';
import { parseOverrides } from '../graph/defaults';
import { parseNativeProjection } from '../graph/xrayProjection';
import { validatePreparedProfile, remapPreparedSubscriptions } from '../graph/composites';
import { LIMITS } from '../limits';
import { getDefinition, validateSettings } from '../graph/catalog';
import { outboundProblems } from '../graph/outbounds';
import { fieldProblem } from '../graph/settingValidation';
import { normalizeUserAgent } from '../graph/trafficTuning';
import type { NodeKind, SettingValue } from '../graph/types';
import {
  hydrateProtocolCommon,
  isProtocolOutbound,
  protocolOutboundKinds,
  specForProtocol,
} from '../graph/protocols';
import {
  createSubscriptionImporter,
  matchSubscriptionEntries,
  MAX_STASH,
  MAX_ENTRIES,
  type ImportedEntry,
  type ImportedGroup,
  type ProfileImportResult,
} from '@wayrill/core/subscriptionImport';
import { basicOutboundSettings, vlessLinkSettings } from '@wayrill/core/profileImport';
export { decodeBase64 } from '@wayrill/core/base64';
export { MAX_IMPORT, MAX_STASH, MAX_ENTRIES } from '@wayrill/core/subscriptionImport';
export type ProfileKind =
  | Extract<NodeKind, 'vless-outbound' | 'socks-outbound' | 'direct-outbound' | 'block-outbound'>
  | (typeof protocolOutboundKinds)[number]
  | 'policy-group'
  | 'proxy-chain'
  | 'xray-outbound';
export interface Profile {
  kind: ProfileKind;
  settings: Record<string, SettingValue>;
}
export interface StashEntry extends ImportedEntry<Profile> {
  draft?: StashDraft;
}
export type StashGroup = ImportedGroup<StashEntry>;
export interface Stash {
  format: 'wayrill.stash';
  version: 3;
  groups: StashGroup[];
}
export type ImportResult = ProfileImportResult<StashGroup>;
const record = (x: unknown): Record<string, unknown> =>
  x && typeof x === 'object' && !jsonArray(x) ? (x as Record<string, unknown>) : {};
const str = (x: unknown) => (typeof x === 'string' ? x : '');
const json = (x: unknown) => JSON.stringify(x);
function checked(kind: ProfileKind, settings: Record<string, SettingValue>): Profile {
  const merged = validateSettings(kind, {
    ...getDefinition(kind).defaults,
    ...settings,
  });
  for (const field of getDefinition(kind).fields) {
    const problem = fieldProblem(field, merged);
    if (problem) throw new Error(`${field.label}: ${problem}`);
  }
  const problem = outboundProblems({
    kind,
    label: '',
    description: '',
    settings: merged,
  }).find((p) => p.severity === 'error');
  if (problem) throw new Error(problem.message);
  return { kind, settings };
}
export function vlessLink(text: string): Profile {
  return checked('vless-outbound', vlessLinkSettings(text));
}
export function xrayOutbound(raw: unknown): Profile {
  const o = record(raw);
  const protocol = str(o.protocol),
    spec = specForProtocol(protocol, 'outbound');
  if (spec && isProtocolOutbound(spec.kind)) {
    const value = { ...o };
    delete value.tag;
    const shared = hydrateProtocolCommon(o, getDefinition(spec.kind).defaults, 'outbound');
    return checked(spec.kind, {
      ...shared,
      tag: str(o.tag) || `${spec.protocol}-output`,
      json: JSON.stringify(value),
      commonBaseline: JSON.stringify(shared),
    });
  }
  const { kind, settings: s } = basicOutboundSettings(o, spec?.protocol ?? protocol);
  if (kind === 'socks-outbound' || kind === 'vless-outbound') {
    const agent = normalizeUserAgent(
      { ...getDefinition(kind).defaults, ...s },
      s.network === 'raw' ? 'rawHeader' : s.network === 'xhttp' ? 'xhttpExtra' : 'headers',
    );
    if (agent.found) {
      s.userAgent = agent.settings.userAgent;
      for (const key of ['headers', 'rawHeader', 'xhttpExtra'])
        if (key in s) s[key] = agent.settings[key];
    }
  }
  return checked(kind, s);
}
export const { parseEntry, importProfiles } = createSubscriptionImporter({
  parseStash,
  vlessLink,
  xrayOutbound,
  maxConfigBytes: LIMITS.configBytes,
});
export function parseStash(text: string): Stash {
  if (new TextEncoder().encode(text).length > 64 * 1024 * 1024)
    throw new Error('Stash exceeds 64 MiB.');
  const value = record(parseJson(text));
  if (
    value.format !== 'wayrill.stash' ||
    value.version !== 3 ||
    !jsonArray(value.groups) ||
    value.groups.length > 500
  )
    throw new Error('Unsupported stash file.');
  const ids = new Set<string>();
  let count = 0;
  for (const raw of value.groups) {
    const g = record(raw);
    if (
      typeof g.id !== 'string' ||
      ids.has(g.id) ||
      typeof g.name !== 'string' ||
      typeof g.url !== 'string' ||
      !jsonArray(g.entries) ||
      typeof g.userAgent !== 'string' ||
      typeof g.allowHttp !== 'boolean' ||
      !Object.values(record(g.headers)).every((x) => typeof x === 'string')
    )
      throw new Error('Invalid stash group.');
    if (g.id === DEFAULT_GROUP_ID && (g.name !== 'Default' || g.url !== ''))
      throw new Error('Invalid Default group.');
    ids.add(g.id);
    count += g.entries.length;
    const entryIds = new Set<string>();
    for (const rawEntry of g.entries) {
      const e = record(rawEntry);
      if (
        typeof e.id !== 'string' ||
        entryIds.has(e.id) ||
        ['name', 'raw', 'protocol', 'address', 'problem'].some((k) => typeof e[k] !== 'string')
      )
        throw new Error('Invalid stash entry.');
      entryIds.add(e.id);
      if (
        ['locked', 'manual'].some((k) => e[k] !== undefined && typeof e[k] !== 'boolean') ||
        ['sourceName', 'sip008Id', 'sourceProtocol'].some(
          (k) => e[k] !== undefined && (typeof e[k] !== 'string' || String(e[k]).length > 1024),
        )
      )
        throw new Error('Invalid Stash protection metadata.');
      if (e.draft !== undefined) {
        const d = record(e.draft);
        if (
          ![
            'vless-outbound',
            'socks-outbound',
            'direct-outbound',
            'block-outbound',
            ...protocolOutboundKinds,
            'policy-group',
            'proxy-chain',
            'xray-outbound',
          ].includes(str(d.kind)) ||
          typeof d.description !== 'string' ||
          d.description.length > 4096
        )
          throw new Error('Invalid Stash draft.');
        validateSettings(d.kind as NodeKind, d.settings);
        parseOverrides(d.kind as NodeKind, d.overrides);
        if (d.native !== undefined) parseNativeProjection(d.native);
        if (e.profile && record(e.profile).kind !== d.kind)
          throw new Error('Stash draft and profile kinds differ.');
      }
      if (e.profile) {
        const p = record(e.profile);
        if (
          ![
            'vless-outbound',
            'socks-outbound',
            'direct-outbound',
            'block-outbound',
            ...protocolOutboundKinds,
            'policy-group',
            'proxy-chain',
            'xray-outbound',
          ].includes(str(p.kind))
        )
          throw new Error('Invalid stash node kind.');
        checked(p.kind as ProfileKind, record(p.settings) as Record<string, SettingValue>);
        if (['policy-group', 'proxy-chain'].includes(str(p.kind)))
          validatePreparedProfile(p as unknown as Profile);
      }
    }
  }
  if (count > MAX_ENTRIES) throw new Error('The stash supports 50,000 entries total.');
  return value as unknown as Stash;
}
// History retains old Stash objects. WeakMap values would therefore retain a
// full serialized subscription for every undo snapshot. Cache only the latest
// document, reusing its unchanged groups on the next serialization.
let serialized: { stash: Stash; text: string; groups: Map<StashGroup, string> } | undefined;
export function serializeStash(stash: Stash): string {
  if (serialized?.stash === stash) return serialized.text;
  const next = new Map<StashGroup, string>();
  const groups = stash.groups.map((group) => {
    const text = serialized?.groups.get(group) ?? JSON.stringify(group);
    next.set(group, text);
    return text;
  });
  const text = `{"format":"wayrill.stash","version":3,"groups":[${groups.join(',')}]}`;
  serialized = { stash, text, groups: next };
  return text;
}
export function refreshSummary(before: StashGroup, after: StashGroup) {
  const old = new Map(before.entries.map((entry) => [entry.id, entry]));
  let added = 0,
    updated = 0,
    unchanged = 0;
  for (const entry of after.entries) {
    const previous = old.get(entry.id);
    if (!previous) added++;
    else {
      if (json({ ...previous, id: '' }) === json({ ...entry, id: '' })) unchanged++;
      else updated++;
      old.delete(entry.id);
    }
  }
  return {
    added,
    updated,
    unchanged,
    removed: old.size,
    unsupported: after.entries.filter((entry) => !entry.profile).length,
  };
}
function reconcileEntries(old: StashEntry[], incoming: StashEntry[]): StashEntry[] {
  const matches = matchSubscriptionEntries(old, incoming);
  const kept = new Set<string>();
  const refreshed = incoming.map((entry, i) => {
    const { exact, candidates } = matches[i];
    const previous = exact ?? (candidates?.length === 1 ? candidates[0] : undefined);
    if (!previous) return entry;
    kept.add(previous.id);
    return previous.locked || previous.manual
      ? previous
      : {
          ...entry,
          id: previous.id,
          ...(previous.locked === undefined ? {} : { locked: previous.locked }),
        };
  });
  return [...refreshed, ...old.filter((e) => (e.locked || e.manual) && !kept.has(e.id))];
}
export function mergeImport(stash: Stash, result: ImportResult, replaceId?: string): Stash {
  let groups: StashGroup[];
  const groupIds = new Map<string, string>();
  if (replaceId) {
    const old = stash.groups.find((g) => g.id === replaceId);
    if (
      !old ||
      result.groups.length !== 1 ||
      result.groups[0].url ||
      !result.groups[0].entries.length
    )
      throw new Error(
        'A subscription refresh must return one configuration list with non-empty entries. Existing entries were preserved.',
      );
    const entries = reconcileEntries(old.entries, result.groups[0].entries);
    groups = stash.groups.map((g) =>
      g.id === replaceId ? { ...g, entries, updatedAt: Date.now() } : g,
    );
  } else {
    const ids = new Set(stash.groups.map((g) => g.id));
    groups = [
      ...stash.groups,
      ...result.groups.map((group) => {
        const id =
          ids.has(group.id) || group.id === DEFAULT_GROUP_ID ? crypto.randomUUID() : group.id;
        ids.add(id);
        groupIds.set(group.id, id);
        return { ...group, id };
      }),
    ];
  }
  if (groups.length > 500 || groups.reduce((n, g) => n + g.entries.length, 0) > MAX_ENTRIES)
    throw new Error('The stash supports 500 groups and 50,000 entries total.');
  // Every kind has a real subscription/manual-group owner. Imported group IDs
  // are remapped recursively inside prepared definitions and their edit drafts.
  const newIds = new Set(result.groups.map((g) => groupIds.get(g.id)).filter(Boolean));
  if (!replaceId)
    groups = groups.map((g) =>
      !newIds.has(g.id)
        ? g
        : {
            ...g,
            ...(g.id !== DEFAULT_GROUP_ID && g.name === 'Default'
              ? { name: 'Default (imported)' }
              : {}),
            entries: g.entries.map((e) => {
              const profile = e.profile && remapPreparedSubscriptions(e.profile, groupIds);
              const draft = e.draft && {
                ...e.draft,
                settings: remapPreparedSubscriptions(
                  { kind: e.draft.kind, settings: e.draft.settings },
                  groupIds,
                ).settings,
              };
              return {
                ...e,
                ...(profile ? { profile } : {}),
                ...(draft ? { draft } : {}),
              };
            }),
          },
    );
  const next: Stash = { format: 'wayrill.stash', version: 3, groups };
  if (new TextEncoder().encode(serializeStash(next)).length > MAX_STASH)
    throw new Error('The stash exceeds 64 MiB. Existing groups were preserved.');
  return next;
}
