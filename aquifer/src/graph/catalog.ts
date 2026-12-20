import { jsonRecord } from './xrayJson';
import { isNativeXrayKind, nativeOutputs, xrayDefinitions } from './xrayNodes';
import type { NodeDefinition, NodeKind, RuleNode, RuleNodeData, SettingValue } from './types';
import { policyDefinitions, policyPorts } from './policies';
import { fakeDnsDefinition } from './fakeDns';
import { readPolicySources } from './policySources';
import { outboundDefinitions } from './outbounds';
import { isInboundKind, proxyDefinition, type ProxyMode } from './inbounds';
import { isRuleTableKind, namedOutputs, readRuleTable, ruleTableDefinitions } from './rules';
import {
  dnsDefinitions,
  dnsOutputs,
  isDnsEditor,
  readDnsFilter,
  readDnsPolicies,
  readDnsServers,
} from './dns';
import { isProtocolInbound, protocolDefinitions } from './protocols';

import { proxyChainDefinition } from './proxyChains';

// Definitions may import graph readers that use this catalog. Build it on first use.
let catalog: NodeDefinition[] | undefined;
export const availableNodes = () =>
  (catalog ??= [
    proxyDefinition,
    ...ruleTableDefinitions,
    ...dnsDefinitions,
    fakeDnsDefinition,
    ...outboundDefinitions,
    ...protocolDefinitions(
      outboundDefinitions.find((d) => d.kind === 'socks-outbound')!,
      proxyDefinition,
    ),
    ...policyDefinitions,
    proxyChainDefinition,
    ...xrayDefinitions,
  ]);

export function getDefinition(kind: NodeKind) {
  const definition = availableNodes().find((item) => item.kind === kind);
  if (!definition) throw new Error('Unknown graph node kind.');
  return definition;
}
export const isNodeKind = (kind: unknown): kind is NodeKind =>
  availableNodes().some((item) => item.kind === kind);
export const getOutputPorts = (kind: NodeKind, data?: RuleNodeData): string[] => {
  const configured = data ?? {
    kind,
    settings: getDefinition(kind).defaults,
    label: '',
    description: '',
  };
  if (kind === 'fakedns') return [];
  if (isNativeXrayKind(kind)) return nativeOutputs(configured).map((p) => p.id);
  if (kind === 'policy-group' || kind === 'proxy-chain' || kind === 'observatory')
    return policyPorts(configured).map((p) => p.id);
  if (isDnsEditor(configured)) return dnsOutputs(configured).map((output) => output.id);
  if (isRuleTableKind(kind))
    return namedOutputs(
      data ?? { kind, settings: getDefinition(kind).defaults, label: '', description: '' },
    ).map((output) => output.id);
  if (kind === 'tun-inbound') return ['traffic', 'dns'];
  if (kind === 'ics-tun') return ['traffic'];
  if (isProtocolInbound(kind)) return ['traffic'];
  if (isInboundKind(kind))
    return ['data', 'dns', ...(configured.settings.encryptedDnsPorts ? ['encrypted-dns'] : [])];
  const category = getDefinition(kind).category;
  return category === 'outbound' ? [] : ['traffic'];
};
export const hasInputPort = (kind: NodeKind) =>
  !['xray-options', 'xray-dns'].includes(kind) && getDefinition(kind).category !== 'inbound';
export const portLabel = (port: string, data?: RuleNodeData) =>
  data && isNativeXrayKind(data.kind)
    ? (nativeOutputs(data).find((p) => p.id === port)?.name ?? port)
    : data &&
        (data.kind === 'policy-group' || data.kind === 'proxy-chain' || data.kind === 'observatory')
      ? (policyPorts(data).find((p) => p.id === port)?.name ?? port)
      : data && isDnsEditor(data)
        ? (dnsOutputs(data).find((output) => output.id === port)?.name ?? port)
        : data && isRuleTableKind(data.kind)
          ? (namedOutputs(data).find((output) => output.id === port)?.name ?? port)
          : port === 'data' ||
              (port === 'traffic' && data && ['tun-inbound', 'ics-tun'].includes(data.kind))
            ? 'Data'
            : port === 'dns'
              ? 'DNS'
              : port === 'encrypted-dns'
                ? 'Encrypted DNS'
                : 'Traffic';

export function makeNode(
  kind: NodeKind,
  position: { x: number; y: number },
  id: string = crypto.randomUUID(),
): RuleNode {
  const definition = getDefinition(kind);
  return {
    id,
    type: 'rule',
    position,
    data: {
      kind,
      label: definition.title,
      description: '',
      settings: { ...definition.defaults },
      overrides: [],
    },
  };
}

export function makeProxyInbound(
  mode: ProxyMode,
  position: RuleNode['position'],
  id?: string,
): RuleNode {
  const node = makeNode('proxy-inbound', position, id);
  node.data.settings.mode = mode;
  return node;
}

export function validateSettings(kind: NodeKind, raw: unknown): Record<string, SettingValue> {
  if (!jsonRecord(raw)) throw new Error('Node settings must be an object.');
  const values = raw;
  if (kind === 'dns-handler' && values.dnsModel !== undefined && values.dnsModel !== 'xray')
    throw new Error('Legacy DNS graph formats are no longer supported.');
  const settings: Record<string, SettingValue> = {};
  for (const field of getDefinition(kind).fields) {
    const value =
      values[field.key] === undefined && ['dnsPorts', 'encryptedDnsPorts'].includes(field.key)
        ? getDefinition(kind).defaults[field.key]
        : values[field.key];
    if (value === undefined && field.optional) continue;
    if (field.type === 'boolean') {
      if (typeof value !== 'boolean') throw new Error(`Invalid ${field.label}.`);
    } else if (field.type === 'number') {
      if (
        typeof value !== 'number' ||
        !Number.isInteger(value) ||
        value < (field.min ?? -Infinity) ||
        value > (field.max ?? Infinity)
      )
        throw new Error(`Invalid ${field.label}.`);
    } else if (
      typeof value !== 'string' ||
      value.length > (field.maxLength ?? 4096) ||
      (field.options && !field.options.includes(value))
    ) {
      throw new Error(`Invalid ${field.label}.`);
    }
    settings[field.key] = value;
  }
  if (kind === 'policy-group') readPolicySources({ kind, settings, label: '', description: '' });
  if (kind === 'dns-servers') readDnsServers(settings);
  else if (kind === 'dns-routing-filter') readDnsFilter(settings);
  else if (kind === 'dns-handler') readDnsPolicies(settings);
  else if (isRuleTableKind(kind)) readRuleTable(settings);
  return settings;
}
