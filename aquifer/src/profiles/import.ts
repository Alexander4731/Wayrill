import { recordOrEmpty as record } from '../graph/xrayJson';
import { getDefinition, validateSettings } from '../graph/catalog';
import { outboundProblems } from '../graph/outbounds';
import { fieldProblem } from '../graph/settingValidation';
import { normalizeUserAgent } from '../graph/trafficTuning';
import type { SettingValue } from '../graph/types';
import { hydrateProtocolCommon, isProtocolOutbound, specForProtocol } from '../graph/protocols';
import { basicOutboundSettings, type Profile, type ProfileKind } from '@wayrill/core/profileImport';
const str = (x: unknown) => (typeof x === 'string' ? x : '');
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
