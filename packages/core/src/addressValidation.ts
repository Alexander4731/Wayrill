import { nativeValue } from './nativeProperties';
import { jsonRecord } from './xrayJson';

/** Bracketed IPv6 or an unbracketed host followed by a numeric port. */
export function parseListenEndpoint(value: string) {
  const match = /^(?:\[([^\]]+)\]|([^:]+)):(\d+)$/.exec(value);
  if (!match) return;
  return { listen: match.at(1) ?? match[2], port: Number(match[3]) };
}

// Leaf validators shared by node schemas, protocol forms and graph compilers.
export function canonicalIp(address: string): string | undefined {
  if (address.includes(':')) {
    if (/[\s[\]%]/.test(address)) return;
    try {
      return new URL(`http://[${address}]/`).hostname.slice(1, -1);
    } catch {
      return;
    }
  }
  const parts = address.split('.');
  return parts.length === 4 &&
    parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255)
    ? address
    : undefined;
}
export const isIpLiteral = (address: string): boolean => canonicalIp(address) !== undefined;

/** An interface or address pool requires a literal address and an explicit prefix. */
export function parseIpPrefix(value: unknown) {
  if (typeof value !== 'string') return;
  const parts = value.split('/');
  if (parts.length !== 2 || !/^\d+$/.test(parts[1])) return;
  const address = canonicalIp(parts[0]);
  if (!address) return;
  const bits = address.includes(':') ? 128 : 32;
  const prefix = Number(parts[1]);
  if (prefix > bits) return;
  return { address, bits, prefix };
}

export function ipProblem(value: string): boolean {
  const item = value.replace(/^!+/, '');
  if (/^(geoip:|ext:|ext-ip:)[^\s]+$/.test(item)) return false;
  return item.includes('/') ? !parseIpPrefix(item) : !isIpLiteral(item);
}
export function domainProblem(value: string): string | null {
  if (/^regexp:/.test(value)) {
    if (!value.slice(7)) return 'A regular expression cannot be empty.';
    return null;
  } // Go RE2 is validated by the core later, not JavaScript's different regex engine.
  if (
    /^(domain:|full:|keyword:|geosite:|dotless:)/.test(value) &&
    !value.slice(value.indexOf(':') + 1)
  )
    return 'A domain condition cannot be empty.';
  if (/\s/.test(value)) return 'Use one domain condition per line without spaces.';
  return null;
}
export const dnsIpLiteral = isIpLiteral;
export const isLocalResolver = (address: string) =>
  address.toLowerCase() === 'localhost' || /^(tcp|https|h2c|quic)\+local:\/\//i.test(address);
export function nativeResolverUsesRouter(server: unknown): boolean {
  const address = jsonRecord(server) ? nativeValue(server, 'address') : server;
  return (
    typeof address === 'string' && address.toLowerCase() !== 'fakedns' && !isLocalResolver(address)
  );
}
export function dnsAddressProblem(address: string): string | null {
  if (dnsIpLiteral(address) || address.toLowerCase() === 'localhost') return null;
  try {
    const url = new URL(address);
    if (
      !['tcp:', 'tcp+local:', 'https:', 'https+local:', 'quic+local:'].includes(url.protocol) ||
      !url.hostname ||
      url.username ||
      url.password ||
      url.hash
    )
      throw new Error();
    if (
      (url.protocol.startsWith('tcp') || url.protocol === 'quic+local:') &&
      ((url.pathname && url.pathname !== '/') || url.search)
    )
      throw new Error();
    return null;
  } catch {
    return 'Use a UDP IP, tcp://host:port, https://host/dns-query, localhost, or a supported +local URL.';
  }
}
