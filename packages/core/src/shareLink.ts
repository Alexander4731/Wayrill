import { canonicalIp } from './addressValidation';

// Custom URL schemes leave Unicode names percent-encoded. Let the special URL
// host parser decode them once and apply IDNA. Decoding before interpolation
// could turn an escaped character into a new authority or a path.
export function serverAddress(host: string): string {
  if (host.includes(':')) {
    const ip = canonicalIp(host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host);
    if (ip) return ip;
  } else if (host && !/[\s/\\?#@[\]]/.test(host)) {
    try {
      return new URL(`https://${host}/`).hostname;
    } catch {
      // Report the same error for invalid hostnames and malformed IP literals.
    }
  }
  throw new Error('Invalid server address. Original retained.');
}

const streamKeys = [
  'type',
  'security',
  'sni',
  'fp',
  'alpn',
  'host',
  'path',
  'serviceName',
  'authority',
  'mode',
  'headerType',
  'pbk',
  'sid',
  'spx',
  'pqv',
  'ech',
  'vcn',
  'pcs',
  'fm',
  'allowInsecure',
  'insecure',
];
const otherKeys = [...streamKeys, 'peer', 'seed', 'pinSHA256'];
function parameters(protocol: string) {
  switch (protocol) {
    case 'wireguard:':
      return ['publickey', 'presharedkey', 'reserved', 'address', 'mtu', 'dns', 'keepalive', 'fm'];
    case 'vless:':
      return [...streamKeys, 'encryption', 'flow', 'extra', 'mtu'];
    case 'vmess:':
      return [...otherKeys, 'encryption', 'extra'];
    case 'hysteria:':
    case 'hy2:':
    case 'hysteria2:':
      return [...otherKeys, 'obfs', 'obfs-password', 'mport', 'hop-interval', 'up', 'down'];
    default:
      return otherKeys;
  }
}

/** Share links encode a transport path in the query, never in the URL path. */
export function parseShareUrl(source: string): URL {
  let url: URL;
  try {
    url = new URL(source);
  } catch {
    throw new Error('Malformed protocol link. Original retained.');
  }
  if (url.pathname && url.pathname !== '/')
    throw new Error('Unexpected URL path. Use the path query parameter. Original retained.');
  const allowed = parameters(url.protocol);
  const q = url.searchParams;
  const seen = new Set<string>();
  for (const key of q.keys()) {
    if (!allowed.includes(key))
      throw new Error(
        `Unmapped ${url.protocol.slice(0, -1)} parameter ${key.slice(0, 64)}. Original retained.`,
      );
    if (seen.has(key))
      throw new Error(`Repeated ${key} parameters are ambiguous. Original retained.`);
    seen.add(key);
  }
  if (
    ['allowInsecure', 'insecure'].some((k) => q.has(k) && !['0', 'false', ''].includes(q.get(k)!))
  )
    throw new Error('The pinned core removed insecure TLS. Original retained.');
  return url;
}

const transportKeys = new Map<string, string[]>([
  ['path', ['raw', 'ws', 'httpupgrade', 'xhttp', 'masque']],
  ['host', ['raw', 'ws', 'httpupgrade', 'xhttp', 'grpc', 'masque']],
  ['serviceName', ['grpc']],
  ['authority', ['grpc']],
  ['mode', ['grpc', 'xhttp']],
  ['extra', ['xhttp']],
  ['headerType', ['raw', 'kcp']],
  ['mtu', ['kcp']],
  ['seed', ['kcp']],
  ['obfs', ['hysteria']],
  ['mport', ['hysteria']],
  ['up', ['hysteria']],
  ['down', ['hysteria']],
]);

/** Validate before projecting options onto either editor fields or native Xray JSON. */
export function validateLinkStream(url: URL, network: string, security: string) {
  if (url.protocol === 'wireguard:') return;
  const q = url.searchParams;
  for (const [key, networks] of transportKeys)
    if (q.get(key) && !networks.includes(network))
      throw new Error(`${key} is not mapped for this transport. Original retained.`);
  if (network === 'raw') {
    const header = q.get('headerType') || 'none';
    if (header !== 'http' && header !== 'none')
      throw new Error('Unmapped RAW header type. Original retained.');
    if (header !== 'http' && (q.get('host') || q.get('path')))
      throw new Error('RAW host/path requires the HTTP header type. Original retained.');
  }
  if (network === 'grpc') {
    const mode = q.get('mode');
    if (mode !== null && mode !== 'gun' && mode !== 'multi')
      throw new Error('Unsupported gRPC mode. Original retained.');
    const host = q.get('host');
    if (host && (url.protocol === 'vless:' || (q.has('authority') && q.get('authority') !== host)))
      throw new Error('Use authority for the gRPC host. Original retained.');
  }
  if (security !== 'reality' && ['pbk', 'sid', 'spx', 'pqv'].some((k) => q.has(k)))
    throw new Error('REALITY parameters require REALITY security. Original retained.');
  if (
    security === 'none' &&
    ['sni', 'peer', 'fp', 'alpn', 'ech', 'vcn', 'pcs', 'pinSHA256'].some((k) => q.has(k))
  )
    throw new Error('TLS parameters require TLS or REALITY security. Original retained.');
  if (
    security === 'reality' &&
    ['peer', 'alpn', 'ech', 'vcn', 'pcs', 'pinSHA256'].some((k) => q.has(k))
  )
    throw new Error('These TLS parameters are not mapped to REALITY. Original retained.');
}
