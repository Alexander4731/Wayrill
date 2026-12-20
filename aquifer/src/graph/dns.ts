import { ownValue, oneOf, recordArray, jsonArray, parseJson } from './xrayJson';
import { dnsIpLiteral as literal, dnsAddressProblem, isLocalResolver } from './addressValidation';
export { dnsAddressProblem, isLocalResolver } from './addressValidation';
import { domainProblem, ipProblem, listEntries, portRangeProblem } from './rules';
import type {
  Diagnostic,
  NodeDefinition,
  RuleNodeData,
  SettingDefinition,
  SettingValue,
} from './types';

export const families = ['inherit', 'UseIP', 'UseIPv4', 'UseIPv6', 'UseSystem'] as const;
export const familyNames: Record<string, string> = {
  inherit: 'Use handler setting',
  UseIP: 'IPv4 and IPv6',
  UseIPv4: 'IPv4 only',
  UseIPv6: 'IPv6 only',
  UseSystem: 'Follow system availability',
};
export interface DnsServer {
  id: string;
  name: string;
  enabled: boolean;
  address: string;
  port: number;
  queryStrategy: string;
  clientIP: string;
  timeoutMs: number;
  cache: string;
  stale: string;
  staleTTL: number;
}
export interface DnsOutput {
  id: string;
  name: string;
  // Permanent fallback port role; never selected by an output checkbox.
  fallback: boolean;
}
export interface DnsRoute {
  id: string;
  name: string;
  enabled: boolean;
  output: string;
  domains: string;
  expectedIPs: string;
  unexpectedIPs: string;
  skipFallback: boolean;
  finalQuery: boolean;
}
export interface DnsFilter {
  fallbackFirst?: boolean;
  outputs: DnsOutput[];
  rules: DnsRoute[];
  fallbackMode: string;
  parallel: boolean;
}
export interface DnsPolicy {
  id: string;
  name: string;
  enabled: boolean;
  domain: string;
  qType: string;
  action: 'resolve' | 'forward' | 'return' | 'drop';
  rCode: number;
}
export const newDnsServer = (id: string = crypto.randomUUID()): DnsServer => ({
  id,
  name: 'DNS server',
  enabled: true,
  address: '1.1.1.1',
  port: 53,
  queryStrategy: 'inherit',
  clientIP: '',
  timeoutMs: 4000,
  cache: 'inherit',
  stale: 'inherit',
  staleTTL: 0,
});
export const newDnsPolicy = (id: string = crypto.randomUUID()): DnsPolicy => ({
  id,
  name: 'DNS query rule',
  enabled: true,
  domain: '',
  qType: '65',
  action: 'return',
  rCode: 0,
});
const initialPolicies: DnsPolicy[] = [
  { ...newDnsPolicy('addresses'), name: 'Resolve A / AAAA', qType: '1,28', action: 'resolve' },
];
const nativeHandlerDefaults: Record<string, SettingValue> = {
  tag: 'dns-handler',
  disableCache: false,
  policyRules: JSON.stringify(initialPolicies),
  policyDefault: 'return',
  policyRCode: 0,
  queryStrategy: 'UseIP',
  hosts: '{}',
  clientIP: '',
  useSystemHosts: false,
  serveStale: false,
  serveExpiredTTL: 0,
  rewriteNetwork: 'udp',
  rewriteAddress: '1.1.1.1',
  rewritePort: 53,
};
const nativeHandlerFields: SettingDefinition[] = (
  [
    { key: 'tag', label: 'Handler tag', type: 'text', required: true, maxLength: 128 },
    { key: 'disableCache', label: 'Disable resolver cache', type: 'boolean' },
    {
      key: 'policyRules',
      label: 'DNS query policy',
      type: 'json',
      jsonShape: 'array',
      maxLength: 524288,
    },
    {
      key: 'policyDefault',
      label: 'Other record types',
      type: 'select',
      options: ['forward', 'return', 'drop'],
    },
    { key: 'policyRCode', label: 'Default response code', type: 'number', min: 0, max: 65535 },
    {
      key: 'queryStrategy',
      label: 'Address family',
      type: 'select',
      options: families.slice(1),
      optionLabels: familyNames,
    },
    {
      key: 'hosts',
      label: 'Static hosts / bootstrap',
      type: 'json',
      jsonShape: 'object',
      maxLength: 131072,
    },
    { key: 'clientIP', label: 'EDNS client IP', type: 'text', maxLength: 128, required: false },
    { key: 'useSystemHosts', label: 'Use system hosts', type: 'boolean' },
    { key: 'serveStale', label: 'Serve stale cached answers', type: 'boolean' },
    { key: 'serveExpiredTTL', label: 'Stale answer TTL', type: 'number', min: 0, max: 4294967295 },
    {
      key: 'rewriteNetwork',
      label: 'Forwarded query network',
      type: 'select',
      options: ['udp', 'tcp'],
    },
    { key: 'rewriteAddress', label: 'Forwarded query address', type: 'text', maxLength: 4096 },
    { key: 'rewritePort', label: 'Forwarded query port', type: 'number', min: 1, max: 65535 },
  ] satisfies SettingDefinition[]
).map((field) => ({ ...field, defaultValue: nativeHandlerDefaults[field.key] }));
export const dnsDefinitions: NodeDefinition[] = [
  {
    kind: 'dns-handler',
    title: 'DNS handler',
    group: 'Rules & filters',
    category: 'rule',
    summary: 'Xray DNS query policy, address family, cache and static hosts',
    defaults: nativeHandlerDefaults,
    fields: nativeHandlerFields,
  },
  {
    kind: 'dns-routing-filter',
    title: 'DNS routing filter',
    group: 'Rules & filters',
    category: 'filter',
    summary: 'Domain preferences, answer IP checks and resolver fallback',
    defaults: {
      outputs: JSON.stringify([{ id: 'default', name: 'Fallback', fallback: true }]),
      rules: '[]',
      fallbackMode: 'always',
      parallel: false,
    },
    fields: [
      {
        key: 'outputs',
        label: 'Named resolver outputs',
        type: 'json',
        jsonShape: 'array',
        maxLength: 65536,
      },
      {
        key: 'rules',
        label: 'Domain preferences',
        type: 'json',
        jsonShape: 'array',
        maxLength: 524288,
      },
      {
        key: 'fallbackMode',
        label: 'Fallback policy',
        type: 'select',
        options: ['always', 'when-unmatched', 'disabled'],
      },
      { key: 'parallel', label: 'Parallel equivalent servers', type: 'boolean' },
      {
        key: 'fallbackFirst',
        label: 'Fallback servers first in core config',
        type: 'boolean',
        optional: true,
      },
    ],
  },
  {
    kind: 'dns-servers',
    title: 'DNS server(s)',
    group: 'Outbounds',
    category: 'rule',
    summary: 'One or more UDP, TCP, DoH or local resolvers',
    defaults: { servers: JSON.stringify([newDnsServer('server-1')]) },
    fields: [
      { key: 'servers', label: 'DNS servers', type: 'json', jsonShape: 'array', maxLength: 524288 },
    ],
  },
];
export const isNativeDnsHandler = (data: RuleNodeData) => data.kind === 'dns-handler';
export const isDnsEditor = (data: RuleNodeData) =>
  isNativeDnsHandler(data) || data.kind === 'dns-routing-filter' || data.kind === 'dns-servers';
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !jsonArray(v);
const text = (v: unknown, max = 16384): v is string => typeof v === 'string' && v.length <= max;
const integer = (v: unknown, min: number, max: number) =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
function rows(raw: SettingValue, max: number): Record<string, unknown>[] {
  const value: unknown = parseJson(String(raw));
  if (!recordArray(value) || value.length > max) throw new Error(`Use at most ${max} entries.`);
  const ids = new Set<string>();
  for (const row of value) {
    if (
      !text(row.id, 128) ||
      !/^[a-zA-Z0-9_-]+$/.test(row.id) ||
      ids.has(row.id) ||
      !text(row.name, 128)
    )
      throw new Error('Invalid or duplicate entry identity.');
    ids.add(row.id);
  }
  return value;
}
export function readDnsServers(settings: Record<string, SettingValue>): DnsServer[] {
  const value = rows(settings.servers, 32);
  if (!value.length) throw new Error('Keep at least one DNS server.');
  if (
    !value.every(
      (r): r is typeof r & DnsServer =>
        typeof r.enabled === 'boolean' &&
        text(r.address, 4096) &&
        integer(r.port, 1, 65535) &&
        oneOf(families, r.queryStrategy) &&
        text(r.clientIP, 128) &&
        integer(r.timeoutMs, 1, 600000) &&
        oneOf(['inherit', 'enabled', 'disabled'], r.cache) &&
        oneOf(['inherit', 'enabled', 'disabled'], r.stale) &&
        integer(r.staleTTL, 0, 4294967295),
    )
  )
    throw new Error('Invalid DNS server settings.');
  return value;
}
export function readDnsFilter(settings: Record<string, SettingValue>): DnsFilter {
  const outputs = rows(settings.outputs, 16),
    rules = rows(settings.rules, 128);
  if (
    !outputs.every((o): o is typeof o & DnsOutput => typeof o.fallback === 'boolean') ||
    outputs.filter((o) => o.fallback).length !== 1
  )
    throw new Error('Keep exactly one Fallback output and up to 15 named resolver outputs.');
  if (
    !rules.every((r): r is typeof r & DnsRoute => {
      if (
        typeof r.enabled !== 'boolean' ||
        !text(r.output, 128) ||
        !outputs.some((o) => o.id === r.output) ||
        !text(r.domains) ||
        !text(r.expectedIPs) ||
        !text(r.unexpectedIPs) ||
        typeof r.skipFallback !== 'boolean' ||
        typeof r.finalQuery !== 'boolean'
      )
        return false;

      return true;
    })
  )
    throw new Error('Invalid DNS preference rule.');
  const fallbackFirst = ownValue(settings, 'fallbackFirst');
  if (
    !['always', 'when-unmatched', 'disabled'].includes(String(settings.fallbackMode)) ||
    typeof settings.parallel !== 'boolean' ||
    (fallbackFirst !== undefined && typeof fallbackFirst !== 'boolean')
  )
    throw new Error('Invalid DNS fallback policy.');
  return {
    // Keep the stored port identity when a connected node is edited. Its name and role are fixed.
    outputs: outputs.map((o) => (o.fallback ? { ...o, name: 'Fallback' } : o)),
    rules,
    fallbackMode: String(settings.fallbackMode),
    parallel: settings.parallel,
    ...(fallbackFirst !== undefined ? { fallbackFirst } : {}),
  };
}
export function readDnsPolicies(settings: Record<string, SettingValue>): DnsPolicy[] {
  const value = rows(settings.policyRules, 128);
  if (
    !value.every(
      (r): r is typeof r & DnsPolicy =>
        typeof r.enabled === 'boolean' &&
        text(r.domain) &&
        text(r.qType, 4096) &&
        oneOf(['resolve', 'forward', 'return', 'drop'], r.action) &&
        integer(r.rCode, 0, 65535),
    )
  )
    throw new Error('Invalid DNS query policy.');
  return value;
}
export function dnsOutputs(data: RuleNodeData): { id: string; name: string }[] {
  try {
    if (isNativeDnsHandler(data))
      return [
        { id: 'resolver', name: 'Resolver' },
        ...(dnsUsesForward(data) ? [{ id: 'forward', name: 'Forward queries' }] : []),
      ];
    if (data.kind === 'dns-routing-filter') return readDnsFilter(data.settings).outputs;
    if (data.kind === 'dns-servers')
      return readDnsServers(data.settings).some((s) => s.enabled && !isLocalResolver(s.address))
        ? [{ id: 'queries', name: 'Query traffic' }]
        : [];
  } catch {
    /* Invalid file or draft is diagnosed separately. */
  }
  return [];
}
export const dnsUsesForward = (data: RuleNodeData) =>
  data.settings.policyDefault === 'forward' ||
  readDnsPolicies(data.settings).some((r) => r.enabled && r.action === 'forward');
export function dnsProblems(data: RuleNodeData): Diagnostic[] {
  if (!isDnsEditor(data)) return [];
  const issues: Diagnostic[] = [];
  let location: Partial<Diagnostic> = {};
  const add = (
    message: string,
    fieldKey?: string,
    severity: 'error' | 'warning' = 'error',
    focusField?: string,
  ) => issues.push({ ...location, message, fieldKey: focusField ?? fieldKey, severity });
  const domains = (value: string, name: string, fieldKey = 'domains') => {
    for (const d of listEntries(value)) {
      const p = domainProblem(d);
      if (p) add(`${name}: ${p}`, fieldKey);
    }
  };
  const ips = (value: string, name: string, fieldKey: string) => {
    for (const ip of listEntries(value))
      if (ip !== '*' && ipProblem(ip))
        add(`${name}: invalid IP, CIDR or GeoIP entry ${ip}.`, fieldKey);
  };
  try {
    if (data.kind === 'dns-servers') {
      const servers = readDnsServers(data.settings);
      if (!servers.some((s) => s.enabled)) add('Enable at least one DNS server.', 'servers');
      for (const s of servers.filter((s) => s.enabled)) {
        location = { rowId: s.id };
        if (!s.name.trim()) add('Give each active server a name.', 'servers', 'error', 'name');
        const p = dnsAddressProblem(s.address);
        if (p) add(`${s.name}: ${p}`, 'servers', 'error', 'address');
        if (s.clientIP && !literal(s.clientIP))
          add(`${s.name}: EDNS client IP must be an IP literal.`, 'servers', 'error', 'clientIP');
        if (isLocalResolver(s.address))
          add(
            `${s.name}: local mode bypasses Xray traffic routing.`,
            'servers',
            'warning',
            'address',
          );
        if (s.address.includes('://')) {
          const host = new URL(s.address).hostname.replace(/^\[|\]$/g, '');
          if (!literal(host))
            add(
              `${s.name}: configure hostname bootstrap in the handler’s static hosts, or ensure your selected path can resolve it without re-entry.`,
              'servers',
              'warning',
              'address',
            );
        }
      }
    } else if (data.kind === 'dns-routing-filter') {
      const f = readDnsFilter(data.settings),
        names = new Set<string>();
      for (const o of f.outputs) {
        location = { outputId: o.id };
        const name = o.name.trim().toLowerCase();
        if (!name || names.has(name))
          add('Output names must be nonempty and unique.', 'outputs', 'error', 'name');
        names.add(name);
      }
      for (const r of f.rules.filter((r) => r.enabled)) {
        location = { rowId: r.id };
        if (!r.name.trim()) add('Give every active preference a name.', 'rules', 'error', 'name');
        if (!listEntries(r.domains).length)
          add(
            `${r.name}: enter a domain preference; use Fallback for unmatched names.`,
            'rules',
            'error',
            'domains',
          );
        domains(r.domains, r.name);
        ips(r.expectedIPs, `${r.name} expected IPs`, 'expectedIPs');
        ips(r.unexpectedIPs, `${r.name} rejected IPs`, 'unexpectedIPs');
      }
      location = {};
      if (f.fallbackMode === 'disabled')
        add(
          'Xray uses its first configured server when no preference matches, even with fallback disabled.',
          'fallbackMode',
          'warning',
        );
    } else {
      const s = data.settings;
      if (!String(s.tag).trim()) add('Give the handler a tag.', 'tag');
      if (
        !oneOf(families.slice(1), s.queryStrategy) ||
        !['forward', 'return', 'drop'].includes(String(s.policyDefault)) ||
        !integer(s.policyRCode, 0, 65535) ||
        !integer(s.serveExpiredTTL, 0, 4294967295) ||
        !integer(s.rewritePort, 1, 65535)
      )
        add('Invalid handler address family, response code, TTL or forward port.');
      if (
        ['disableCache', 'serveStale', 'useSystemHosts'].some(
          (key) => typeof s[key] !== 'boolean',
        ) ||
        !['udp', 'tcp'].includes(String(s.rewriteNetwork))
      )
        add('Invalid handler resolver policy.');
      if (s.clientIP && !literal(String(s.clientIP)))
        add('EDNS client IP must be an IP literal.', 'clientIP');
      let hosts: unknown;
      try {
        hosts = parseJson(String(s.hosts));
      } catch {
        add('Static hosts must be a JSON object.', 'hosts');
      }
      if (hosts !== undefined) {
        if (!object(hosts)) add('Static hosts must be a JSON object.', 'hosts');
        else
          for (const [key, value] of Object.entries(hosts)) {
            domains(key, 'Static host key', 'hosts');
            const targets = jsonArray(value) ? value : [value];
            if (!targets.length || targets.some((t) => !text(t, 4096) || !t.trim() || /\s/.test(t)))
              add(`Invalid static host target for ${key}.`, 'hosts');
            if (targets.length > 1 && targets.some((t) => !literal(String(t))))
              add(`Multiple host targets for ${key} must be IP literals.`, 'hosts');
          }
      }
      const policies = readDnsPolicies(s);
      for (const [index, r] of policies.entries()) {
        location = { rowId: r.id };
        if (r.enabled) {
          if (!r.name.trim())
            add('Give every active policy a name.', 'policyRules', 'error', 'name');
          domains(r.domain, r.name, 'domain');
          const p = portRangeProblem(r.qType, 0);
          if (p) add(`${r.name}: ${p}`, 'policyRules', 'error', 'qType');
          if (
            r.action === 'resolve' &&
            !['1', '28', '1,28', '28,1'].includes(r.qType.replace(/\s/g, ''))
          )
            add(
              `${r.name}: built-in resolution supports A (1) and AAAA (28).`,
              'policyRules',
              'error',
              'qType',
            );
          if (
            !r.qType.trim() &&
            !r.domain.trim() &&
            policies.slice(index + 1).some((next) => next.enabled)
          )
            add(
              `${r.name}: this catch-all hides later policies.`,
              'policyRules',
              'warning',
              'qType',
            );
        }
      }
      location = {};
      if (dnsUsesForward(data) && !literal(String(s.rewriteAddress)))
        add('Forwarded queries need an explicit UDP/TCP IP address.', 'rewriteAddress');
    }
  } catch (error) {
    add(error instanceof Error ? error.message : 'Invalid DNS configuration.');
  }
  return issues;
}
