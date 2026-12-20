import { commonPath, getNativePath, nativeValue } from './nativeProperties';
import {
  isProtocolInbound,
  isProtocolOutbound,
  type ProtocolOutboundKind,
  type ProtocolSpec,
} from './protocolCatalog';
import { isSettingValue, type SettingValue } from './settings';
import { jsonArray, jsonRecord } from './xrayJson';

type Settings = Record<string, SettingValue>;
const listKeys = ['alpn', 'curvePreferences'];
const jsonKeys = [
  'certificates',
  'echSockopt',
  'sockoptExtra',
  'tlsExtra',
  'realityExtra',
  'xhttpExtra',
  'finalmask',
  'domainsExcluded',
  'ipsExcluded',
  'streamSettings',
];
export function commonValue(
  key: string,
  s: Settings,
  parseXrayJson: (text: string) => unknown,
): unknown {
  const value = s[key];
  if (key === 'tcpFastOpen') return value === 'default' ? undefined : value === 'enabled';
  if (['hysteriaUp', 'hysteriaDown'].includes(key)) return value ? `${value}mbps` : undefined;
  if (listKeys.includes(key))
    return value
      ? String(value)
          .split(/[\n,]/)
          .map((v) => v.trim())
          .filter(Boolean)
      : undefined;
  if (jsonKeys.includes(key)) return value ? parseXrayJson(String(value)) : undefined;
  if (key === 'happyEyeballsEnabled')
    return value
      ? {
          tryDelayMs: s.happyEyeballsDelay,
          prioritizeIPv6: s.happyEyeballsIPv6,
          interleave: s.happyEyeballsInterleave,
          maxConcurrentTry: s.happyEyeballsMax,
        }
      : undefined;
  if (key.startsWith('happyEyeballs') && !s.happyEyeballsEnabled) return undefined;
  return value === '' ? undefined : value;
}
const sharedSocketKeys = [
  'sendThrough',
  'interface',
  'domainStrategy',
  'dialerProxy',
  'tcpFastOpen',
  'tcpKeepAliveIdle',
  'tcpKeepAliveInterval',
  'tcpUserTimeout',
  'happyEyeballsEnabled',
  'happyEyeballsDelay',
  'happyEyeballsIPv6',
  'happyEyeballsInterleave',
  'happyEyeballsMax',
  'targetStrategy',
  'sockoptExtra',
];
const sharedStreamKeys = [
  'fingerprint',
  'alpn',
  'tlsMinVersion',
  'tlsMaxVersion',
  'sessionResumption',
  'disableSystemRoot',
  'cipherSuites',
  'curvePreferences',
  'certificates',
  'tlsExtra',
  'echSockopt',
  'realityShow',
  'realityExtra',
  'userAgent',
  'muxEnabled',
  'muxConcurrency',
  'xudpConcurrency',
  'xudpProxyUDP443',
  'wsHeartbeat',
  'xhttpMode',
  'grpcIdleTimeout',
  'grpcHealthTimeout',
  'grpcPermitWithoutStream',
  'grpcInitialWindow',
  'kcpMtu',
  'kcpTti',
  'kcpUp',
  'kcpDown',
  'kcpCwnd',
  'kcpWindow',
  'hysteriaUdpTimeout',
  'hysteriaUp',
  'hysteriaDown',
  'hysteriaHopInterval',
  'xhttpExtra',
  'finalmask',
];
const sharedInputKeys = [
  'sniffing',
  'sniffHttp',
  'sniffTls',
  'sniffQuic',
  'routeOnly',
  'metadataOnly',
  'domainsExcluded',
  'ipsExcluded',
  'userLevel',
  'streamSettings',
];
export const streamProtocolOutbounds: ProtocolOutboundKind[] = [
  'http-outbound',
  'vmess-outbound',
  'trojan-outbound',
  'shadowsocks-outbound',
  'hysteria-outbound',
];
export const socketProtocolOutbounds: ProtocolOutboundKind[] = [
  ...streamProtocolOutbounds,
  'masque-outbound',
  'wireguard-outbound',
  'dns-outbound',
];
export function commonKeys(kind: string, extraSocketKeys: readonly string[] = []): string[] {
  if (isProtocolInbound(kind))
    return sharedInputKeys.filter(
      (k) =>
        (!['tun-inbound', 'ics-tun'].includes(kind) || k !== 'streamSettings') &&
        (k !== 'userLevel' || ['tun-inbound', 'ics-tun', 'tunnel-inbound'].includes(kind)),
    );
  if (!isProtocolOutbound(kind)) return [];
  return [
    ...(socketProtocolOutbounds.includes(kind) ? [...extraSocketKeys, ...sharedSocketKeys] : []),
    ...(streamProtocolOutbounds.includes(kind)
      ? sharedStreamKeys
      : kind === 'masque-outbound'
        ? sharedStreamKeys.filter((k) => !k.startsWith('mux') && !k.startsWith('xudp'))
        : []),
    ...([
      'http-outbound',
      'vmess-outbound',
      'trojan-outbound',
      'shadowsocks-outbound',
      'dns-outbound',
    ].includes(kind)
      ? ['userLevel']
      : []),
  ];
}
const outboundKeys = [...sharedSocketKeys, ...sharedStreamKeys, 'userLevel'];

export function hydrateProtocolCommon(
  raw: Record<string, unknown>,
  defaults: Settings,
  direction: ProtocolSpec['direction'],
): Settings {
  const s = { ...defaults };
  // Project only known fields. Imported settings and native JSON never choose write targets.
  for (const key of direction === 'inbound' ? sharedInputKeys : outboundKeys) {
    if (!Object.hasOwn(defaults, key)) continue;
    const path = commonPath(key, raw, direction);
    if (!path) continue;
    const value = getNativePath(raw, path);
    if (value === undefined) continue;
    if (key === 'tcpFastOpen' && typeof value === 'boolean')
      s[key] = value ? 'enabled' : 'disabled';
    else if (listKeys.includes(key) && jsonArray(value)) s[key] = value.join(', ');
    else if (jsonKeys.includes(key)) s[key] = JSON.stringify(value);
    else if (key === 'happyEyeballsEnabled') s[key] = jsonRecord(value);
    else if (
      ['hysteriaUp', 'hysteriaDown'].includes(key) &&
      typeof value === 'string' &&
      /^\d+mbps$/i.test(value)
    )
      s[key] = Number(value.replace(/mbps/i, ''));
    else if (key === 'hysteriaHopInterval' && typeof value === 'number') s[key] = String(value);
    else if (key === 'userAgent' && jsonArray(value) && value.every((v) => typeof v === 'string'))
      s[key] = value[0] ?? '';
    else if (isSettingValue(value) && typeof value === typeof s[key]) s[key] = value;
  }
  const sniff = nativeValue(raw, 'sniffing');
  if (direction === 'inbound' && jsonRecord(sniff) && jsonArray(sniff.destOverride))
    for (const [key, name] of [
      ['sniffHttp', 'http'],
      ['sniffTls', 'tls'],
      ['sniffQuic', 'quic'],
    ])
      if (Object.hasOwn(s, key)) s[key] = sniff.destOverride.includes(name);
  return s;
}
