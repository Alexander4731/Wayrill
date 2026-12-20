import { oneOf, jsonRecord } from './xrayJson';
import type { DnsRoute } from './dns';
import { sourceText, sourceTextList, type ListEdits } from './ruleSourceModel';

export type DnsSourceRule = Omit<DnsRoute, 'id' | 'source'>;
export const dnsSourceLists = ['domains', 'expectedIPs', 'unexpectedIPs'] as const;
export const dnsSourceFields = ['name', 'enabled', 'output', 'skipFallback', 'finalQuery'] as const;
export interface DnsSourceRow {
  identity: string;
  role: string;
  base: DnsSourceRule;
  edits: {
    fields?: Partial<Pick<DnsSourceRule, (typeof dnsSourceFields)[number]>>;
    lists?: Partial<Record<(typeof dnsSourceLists)[number], ListEdits>>;
  };
  missing?: boolean;
}

export function validateDnsSourceRow(raw: unknown): DnsSourceRow {
  checkDnsSourceRow(raw);
  return raw;
}
function checkDnsSourceRow(raw: unknown): asserts raw is DnsSourceRow {
  if (
    !jsonRecord(raw) ||
    !sourceText(raw.identity, 128) ||
    !raw.identity ||
    !sourceText(raw.role, 128) ||
    !jsonRecord(raw.base) ||
    raw.base.source !== undefined ||
    raw.base.id !== undefined ||
    !jsonRecord(raw.edits) ||
    (raw.missing !== undefined && typeof raw.missing !== 'boolean')
  )
    throw new Error('Invalid DNS preference source.');
  const base = raw.base;
  if (
    !sourceText(base.name, 128) ||
    !sourceText(base.output, 128) ||
    ['enabled', 'skipFallback', 'finalQuery'].some((key) => typeof base[key] !== 'boolean') ||
    dnsSourceLists.some((key) => !sourceText(base[key]))
  )
    throw new Error('Invalid source DNS preference.');
  if (Object.keys(raw.edits).some((key) => !['fields', 'lists'].includes(key)))
    throw new Error('Invalid DNS preference edits.');
  const { fields, lists } = raw.edits;
  if (
    fields !== undefined &&
    (!jsonRecord(fields) ||
      Object.entries(fields).some(([key, value]) =>
        key === 'name' || key === 'output'
          ? !sourceText(value, 128)
          : !['enabled', 'skipFallback', 'finalQuery'].includes(key) || typeof value !== 'boolean',
      ))
  )
    throw new Error('Invalid DNS preference field override.');
  if (
    lists !== undefined &&
    (!jsonRecord(lists) ||
      Object.entries(lists).some(
        ([key, edit]) =>
          !oneOf(dnsSourceLists, key) ||
          !jsonRecord(edit) ||
          !sourceTextList(edit.added) ||
          !sourceTextList(edit.removed),
      ))
  )
    throw new Error('Invalid local DNS preference entries.');
}
