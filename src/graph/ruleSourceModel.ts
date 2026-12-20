import { oneOf, jsonArray, jsonRecord } from './xrayJson';
import { readRuleApplications, type RuleApplication } from './applications';
import type { TableRule } from './rules';

export type SourceRule = Omit<TableRule, 'id' | 'source'>;
export interface ListEdits {
  added: string[];
  removed: string[];
}
export interface RuleEdits {
  fields?: Partial<Pick<SourceRule, 'name' | 'enabled' | 'output' | 'matchAll' | 'targetMatch'>>;
  conditions?: Record<string, string | null>;
  domain?: ListEdits;
  ip?: ListEdits;
  applications?: { added: RuleApplication[]; removed: string[] };
}
export interface SourceRow {
  identity?: string;
  named: boolean;
  role: string;
  base: SourceRule;
  edits: RuleEdits;
  missing?: boolean;
}
export interface RuleSource {
  version: 1;
  kind: 'url' | 'file';
  location: string;
  allowHttp: boolean;
  viaWayrill: boolean;
  updatedAt: string;
  bindings: Record<string, string>;
  /** v2rayN clipboard and URL lists need not carry the profile's RuleVersion. */
  v2rayNMatch?: 'any' | 'all';
}
const withinLimit = (value: string, max: number) => value.length <= max && !value.includes('\0');
export const sourceText = (value: unknown, max = 16384): value is string =>
  typeof value === 'string' && withinLimit(value, max);
export const sourceTextList = (value: unknown, max = 16384) =>
  jsonArray(value) && value.length <= 4096 && value.every((v) => sourceText(v, max));
export function validateRuleSource(raw: unknown): RuleSource {
  checkRuleSource(raw);
  return raw;
}
function checkRuleSource(raw: unknown): asserts raw is RuleSource {
  if (
    !jsonRecord(raw) ||
    raw.version !== 1 ||
    !oneOf(['url', 'file'], raw.kind) ||
    !sourceText(raw.location, 32768) ||
    !raw.location.trim() ||
    typeof raw.allowHttp !== 'boolean' ||
    typeof raw.viaWayrill !== 'boolean' ||
    !sourceText(raw.updatedAt, 64) ||
    !Number.isFinite(Date.parse(raw.updatedAt)) ||
    (raw.v2rayNMatch !== undefined && raw.v2rayNMatch !== 'any' && raw.v2rayNMatch !== 'all') ||
    !jsonRecord(raw.bindings) ||
    Object.keys(raw.bindings).length > 128 ||
    Object.entries(raw.bindings).some(
      ([key, value]) => !withinLimit(key, 512) || !sourceText(value, 128),
    )
  )
    throw new Error('Invalid filter source.');
  if (raw.kind === 'url') {
    let url: URL;
    try {
      url = new URL(raw.location);
    } catch {
      throw new Error('Invalid filter source URL.');
    }
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.hash ||
      (url.protocol === 'http:' && !raw.allowHttp)
    )
      throw new Error('Invalid filter source URL.');
  }
}
export function validateSourceRow(
  raw: unknown,
  validateBase: (base: { output: string }) => void,
  conditionKeys: ReadonlySet<string>,
): SourceRow {
  checkSourceRow(raw, validateBase, conditionKeys);
  return raw;
}
function checkSourceRow(
  raw: unknown,
  validateBase: (base: { output: string }) => void,
  conditionKeys: ReadonlySet<string>,
): asserts raw is SourceRow {
  if (
    !jsonRecord(raw) ||
    typeof raw.named !== 'boolean' ||
    !sourceText(raw.role, 512) ||
    (raw.identity !== undefined && (!sourceText(raw.identity, 512) || !raw.identity.trim())) ||
    (raw.missing !== undefined && typeof raw.missing !== 'boolean') ||
    !jsonRecord(raw.base) ||
    raw.base.source !== undefined ||
    raw.base.id !== undefined ||
    !jsonRecord(raw.edits)
  )
    throw new Error('Invalid sourced traffic rule.');
  if (!sourceText(raw.base.output, 128)) throw new Error('Invalid source rule output.');
  validateBase({ ...raw.base, output: raw.base.output });
  const edits = raw.edits;
  if (
    Object.keys(edits).some(
      (key) => !['fields', 'conditions', 'domain', 'ip', 'applications'].includes(key),
    )
  )
    throw new Error('Invalid traffic rule edits.');
  if (edits.fields !== undefined) {
    if (!jsonRecord(edits.fields)) throw new Error('Invalid traffic rule edits.');
    for (const [key, value] of Object.entries(edits.fields)) {
      if (key === 'enabled' || key === 'matchAll') {
        if (typeof value !== 'boolean') throw new Error('Invalid traffic rule switch.');
      } else if (key === 'targetMatch') {
        if (!oneOf(['any', 'all'], value)) throw new Error('Invalid traffic matching mode.');
      } else if (!['name', 'output'].includes(key) || !sourceText(value, 128))
        throw new Error('Invalid traffic rule field override.');
    }
  }
  if (
    edits.conditions !== undefined &&
    (!jsonRecord(edits.conditions) ||
      Object.entries(edits.conditions).some(
        ([key, value]) =>
          !conditionKeys.has(key) ||
          ['domain', 'ip', 'process'].includes(key) ||
          (value !== null && !sourceText(value, 16384)),
      ))
  )
    throw new Error('Invalid traffic condition override.');
  for (const key of ['domain', 'ip']) {
    const list = edits[key];
    if (
      list !== undefined &&
      (!jsonRecord(list) || !sourceTextList(list.added) || !sourceTextList(list.removed))
    )
      throw new Error('Invalid local domain or IP entries.');
  }
  if (edits.applications !== undefined) {
    if (!jsonRecord(edits.applications) || !sourceTextList(edits.applications.removed, 8192))
      throw new Error('Invalid local process entries.');
    readRuleApplications(edits.applications.added);
  }
}
