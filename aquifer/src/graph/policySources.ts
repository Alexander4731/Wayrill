import { settingText } from '@wayrill/core/settings';
import { isProfile, type Profile } from '@wayrill/core/profileImport';
import { oneOf, jsonArray, parseJson } from './xrayJson';
import { allOutboundNodes } from './nativePool';
import { LIMITS, OUTBOUND_LIMIT_LABEL } from '../limits';
import { getDefinition, makeNode, validateSettings } from './catalog';
import { bindingsFor, resolveNodeData } from './defaults';
import { isOutboundKind, outboundProblems } from './outbounds';
import { fieldProblem } from './settingValidation';
import type { Diagnostic, GraphState, RuleNode, RuleNodeData } from './types';

export interface PolicyProfile {
  type: 'profile';
  id: string;
  name: string;
  profile: Profile;
}
export type PolicyReference = { type: 'node'; nodeId: string } | PolicyProfile;
export interface PolicyFilter {
  name: string;
  exclude: string;
  address: string;
  protocol: string;
  mode: 'contains' | 'glob';
}
export interface PolicySubscription {
  groupId: string;
  name: string;
  filter: PolicyFilter;
  entries: PolicyProfile[];
  updatedAt: number | null;
  rejected: number;
  missing: boolean;
}
export interface PolicySources {
  version: 1;
  manual: PolicyReference[];
  subscriptions: PolicySubscription[];
  fallback?: PolicyReference;
}
export interface PolicyCandidate {
  node: RuleNode;
  reference: PolicyReference;
  origin: string;
  weightTag: string;
}

export const emptyPolicySources = (): PolicySources => ({
  version: 1,
  manual: [],
  subscriptions: [],
});
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !jsonArray(v);
const text = (v: unknown, max = 128): v is string => typeof v === 'string' && v.length <= max;
const id = (v: unknown): v is string => text(v) && /^[\w-]{1,128}$/.test(v);
const cache = new WeakMap<RuleNodeData, { json: string; value: PolicySources }>();

export function validPolicyReference(v: unknown): v is PolicyReference {
  if (!record(v)) return false;
  if (v.type === 'node') return id(v.nodeId);
  return (
    v.type === 'profile' &&
    text(v.id, 32) &&
    /^[a-f0-9]{32}$/.test(v.id) &&
    text(v.name) &&
    !!v.name.trim() &&
    isProfile(v.profile) &&
    JSON.stringify(v.profile).length <=
      (['policy-group', 'proxy-chain'].includes(String(v.profile.kind))
        ? 64 * 1024 * 1024
        : 128 * 1024)
  );
}
export function readPolicySources(data: RuleNodeData): PolicySources {
  const json = settingText(data.settings, 'sources');
  const previous = cache.get(data);
  if (previous?.json === json) return previous.value;
  const value = parseJson(json);
  validateSources(value);
  cache.set(data, { json, value });
  return value;
}
function validateSources(v: unknown): asserts v is PolicySources {
  if (
    !record(v) ||
    v.version !== 1 ||
    !jsonArray(v.manual) ||
    v.manual.length > 50000 ||
    !v.manual.every(validPolicyReference) ||
    !jsonArray(v.subscriptions) ||
    v.subscriptions.length > 500 ||
    (v.fallback !== undefined && !validPolicyReference(v.fallback))
  )
    throw new Error('Invalid policy-group outbound sources.');
  const groups = new Set<string>();
  let total = v.manual.length;
  for (const s of v.subscriptions) {
    const filter = record(s) && record(s.filter) ? s.filter : {};
    if (
      !record(s) ||
      !text(s.groupId, 256) ||
      !s.groupId ||
      groups.has(s.groupId) ||
      !text(s.name) ||
      !record(s.filter) ||
      !oneOf(['contains', 'glob'], s.filter.mode) ||
      !['name', 'exclude', 'address', 'protocol'].every((k) => text(filter[k], 4096)) ||
      !jsonArray(s.entries) ||
      !s.entries.every((e) => validPolicyReference(e) && e.type === 'profile') ||
      !(
        s.updatedAt === null ||
        (typeof s.updatedAt === 'number' && Number.isFinite(s.updatedAt))
      ) ||
      typeof s.missing !== 'boolean' ||
      typeof s.rejected !== 'number' ||
      !Number.isInteger(s.rejected) ||
      s.rejected < 0
    )
      throw new Error('Invalid filtered subscription source.');
    groups.add(s.groupId);
    total += s.entries.length;
  }
  if (total > 50000) throw new Error('A policy group supports at most 50,000 source entries.');
}

function canonical(v: unknown): unknown {
  if (jsonArray(v)) return v.map(canonical);
  if (record(v))
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, canonical(v[k])]),
    );
  return v;
}
export function policyProfileIdentity(profile: Profile): string {
  return JSON.stringify(
    canonical({
      kind: profile.kind,
      settings: Object.fromEntries(Object.entries(profile.settings).filter(([k]) => k !== 'tag')),
    }),
  );
}
// Tags follow configuration identity independently of retained or new subscription row IDs.
// A collision is checked against the full identity before candidates are compiled.
export function policyProfileId(profile: Profile): string {
  const value = policyProfileIdentity(profile);
  return [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35]
    .map((seed) => {
      let h = seed;
      for (let i = 0; i < value.length; i++)
        h = Math.imul(h ^ value.charCodeAt(i), 0x01000193) >>> 0;
      return h.toString(16).padStart(8, '0');
    })
    .join('');
}

export function resolvePolicyReference(
  graph: GraphState,
  reference: PolicyReference,
  nodes?: ReadonlyMap<string, RuleNode>,
): RuleNode {
  if (reference.type === 'node') {
    const node = nodes
      ? nodes.get(reference.nodeId)
      : allOutboundNodes(graph).find((n) => n.id === reference.nodeId);
    if (!node || !isOutboundKind(node.data.kind))
      throw new Error('A selected outbound is missing.');
    return node;
  }
  if (policyProfileId(reference.profile) !== reference.id)
    throw new Error('A saved policy profile has an inconsistent identity.');
  const node = makeNode(reference.profile.kind, { x: 0, y: 0 }, `policy-profile-${reference.id}`);
  node.data.label = reference.name;
  node.data.settings = validateSettings(node.data.kind, {
    ...node.data.settings,
    ...reference.profile.settings,
  });
  node.data.settings.tag = `wayrill-policy-profile-${reference.id}`;
  node.data.overrides = bindingsFor(node.data.kind)
    .filter((b) => Object.hasOwn(reference.profile.settings, b.nodeKey))
    .map((b) => b.nodeKey);
  node.data = resolveNodeData(node.data, graph.defaults);
  const problems = [
    ...outboundProblems(node.data)
      .filter((p) => p.severity === 'error')
      .map((p) => p.message),
    ...getDefinition(node.data.kind).fields.flatMap((field) => {
      const problem = fieldProblem(field, node.data.settings);
      return problem ? [`${field.label}: ${problem}`] : [];
    }),
  ];
  if (problems.length) throw new Error(`${reference.name}: ${problems.join(' ')}`);
  return node;
}
export function policyReferenceSet(
  graph: GraphState,
  group: RuleNode,
  sources = readPolicySources(group.data),
): { reference: PolicyReference; origin: string }[] {
  const mode = group.data.settings.selection;
  if (mode === 'prefixes') {
    const prefixes = String(group.data.settings.selectorPrefixes)
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    return allOutboundNodes(graph)
      .filter(
        (n) =>
          isOutboundKind(n.data.kind) &&
          n.data.kind !== 'policy-group' &&
          prefixes.some((p) => settingText(n.data.settings, 'tag').startsWith(p)),
      )
      .map((node) => ({
        reference: { type: 'node' as const, nodeId: node.id },
        origin: 'Native tag prefixes',
      }));
  }
  const candidates: { reference: PolicyReference; origin: string }[] = [];
  if (mode === 'manual' || mode === 'combined')
    candidates.push(...sources.manual.map((reference) => ({ reference, origin: 'Manual set' })));
  if (mode === 'subscription' || mode === 'combined')
    for (const source of sources.subscriptions)
      candidates.push(...source.entries.map((reference) => ({ reference, origin: source.name })));
  const unique = new Map<string, { reference: PolicyReference; origin: string }>();
  for (const item of candidates) {
    const key =
      item.reference.type === 'node'
        ? `node:${item.reference.nodeId}`
        : `profile:${item.reference.id}`;
    const existing = unique.get(key);
    if (
      existing?.reference.type === 'profile' &&
      item.reference.type === 'profile' &&
      policyProfileIdentity(existing.reference.profile) !==
        policyProfileIdentity(item.reference.profile)
    )
      throw new Error('Policy profile identity collision; the outbound set was not changed.');
    if (!existing) unique.set(key, item);
  }
  return [...unique.values()];
}
export function policyCandidates(graph: GraphState, group: RuleNode): PolicyCandidate[] {
  const references = policyReferenceSet(graph, group);
  if (references.length > LIMITS.maxOutbounds)
    throw new Error(
      `${group.data.label}: ${references.length} selected outbounds exceed the service limit of ${OUTBOUND_LIMIT_LABEL} outbounds; narrow the subscription filters. Generated and other graph outbounds also count toward this limit.`,
    );
  const nodes = new Map(allOutboundNodes(graph).map((n) => [n.id, n]));
  return references.map(({ reference, origin }) => {
    const node = resolvePolicyReference(graph, reference, nodes);
    return {
      node,
      reference,
      origin,
      weightTag:
        group.data.preparedWeightTags?.[node.id] ??
        (reference.type === 'profile'
          ? String(reference.profile.settings.tag || reference.name)
          : String(node.data.settings.tag)),
    };
  });
}
const checkedProfiles = new WeakMap<
  PolicyProfile,
  { profile: string; id: string; name: string; defaults: string }
>();
export function policySourceProblems(
  graph: GraphState,
  group: RuleNode,
  sources = readPolicySources(group.data),
): Diagnostic[] {
  const issues: Diagnostic[] = [],
    mode = group.data.settings.selection;
  const add = (message: string, severity: Diagnostic['severity'] = 'error') =>
    issues.push({
      nodeId: group.id,
      fieldKey: 'sources',
      severity,
      message: `${group.data.label}: ${message}`,
    });
  if (mode === 'subscription' || mode === 'combined') {
    if (!sources.subscriptions.length) add('Choose a subscription group.');
    for (const s of sources.subscriptions) {
      if (s.missing)
        add(
          `${s.name} is absent from the stash; using its saved outbound snapshot. Relink or remove this source in Edit Group.`,
          'warning',
        );
      if (s.rejected)
        add(`${s.name}: ${s.rejected} matching unsupported entries are excluded.`, 'warning');
    }
  }
  try {
    const members = policyReferenceSet(graph, group, sources);
    if (!members.length && !group.data.settings.fallbackEnabled)
      add('No outbound matches this set; change its sources or configure a fallback.');
    if (members.length > LIMITS.maxOutbounds)
      add(
        `${members.length} selected outbounds exceed the service limit of ${OUTBOUND_LIMIT_LABEL}. Narrow the filters before running.`,
        'warning',
      );
    const nodes = new Map(allOutboundNodes(graph).map((n) => [n.id, n]));
    const defaults = JSON.stringify(graph.defaults);
    for (const { reference } of members) {
      if (reference.type === 'node') {
        resolvePolicyReference(graph, reference, nodes);
        continue;
      }
      if (members.length > LIMITS.maxOutbounds) continue;
      const profile = JSON.stringify(reference.profile),
        previous = checkedProfiles.get(reference);
      if (
        previous?.profile === profile &&
        previous.id === reference.id &&
        previous.name === reference.name &&
        previous.defaults === defaults
      )
        continue;
      resolvePolicyReference(graph, reference, nodes);
      checkedProfiles.set(reference, { profile, id: reference.id, name: reference.name, defaults });
    }
    if (group.data.settings.fallbackEnabled) {
      if (!sources.fallback) add('Choose a fallback outbound.');
      else resolvePolicyReference(graph, sources.fallback);
    }
  } catch (e) {
    add(e instanceof Error ? e.message : 'Invalid outbound set.');
  }
  return issues;
}
