import { isIpLiteral } from './addressValidation';
import { jsonArray, jsonRecord } from './xrayJson';

export function isSip008Server(
  value: unknown,
): value is Record<string, unknown> & { server: unknown } {
  return jsonRecord(value) && 'server' in value && ('server_port' in value || 'method' in value);
}

/** An envelope owns its server list, even if a provider also supplies a URL. */
export function sip008Rows(document: unknown): unknown[] | undefined {
  if (!jsonRecord(document) || !jsonArray(document.servers)) return;
  if (document.version === undefined && !document.servers.some(isSip008Server)) return;
  if (document.version !== undefined && document.version !== 1)
    throw new Error(
      'Unsupported Shadowsocks subscription version. Wayrill supports SIP008 version 1.',
    );
  if (!document.servers.length || !document.servers.every(isSip008Server))
    throw new Error('Expected a nonempty SIP008 list of Shadowsocks servers.');
  return document.servers;
}

const methods = new Set([
  'aes-128-gcm',
  'aes-256-gcm',
  'aead_aes_128_gcm',
  'aead_aes_256_gcm',
  'chacha20-poly1305',
  'chacha20-ietf-poly1305',
  'aead_chacha20_poly1305',
  'xchacha20-poly1305',
  'xchacha20-ietf-poly1305',
  'aead_xchacha20_poly1305',
  '2022-blake3-aes-128-gcm',
  '2022-blake3-aes-256-gcm',
  '2022-blake3-chacha20-poly1305',
]);

// The bundled core tries padded standard Base64 first, then literal UTF-8.
function keyLength(value: string) {
  const key = value.replace(/[\r\n]/g, '');
  if (key.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(key))
    return (key.length / 4) * 3 - (key.endsWith('==') ? 2 : key.endsWith('=') ? 1 : 0);
  return new TextEncoder().encode(value).length;
}

/** Only pass fields used by Xray. A SIP008 password is literal, never URI-encoded. */
export function sip008Outbound(server: Record<string, unknown>) {
  const { server_port: rawPort, password, method } = server;
  const host = typeof server.server === 'string' ? server.server.trim() : '';
  const address = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (
    !address ||
    /[\s/\\?#@[\]]/.test(address) ||
    ((host !== address || address.includes(':')) && !isIpLiteral(address))
  )
    throw new Error('Invalid SIP008 server address.');
  const port = typeof rawPort === 'string' && /^\d+$/.test(rawPort) ? Number(rawPort) : rawPort;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('SIP008 server_port must be an integer from 1 to 65535.');
  if (['plugin', 'plugin_opts'].some((key) => server[key] != null && server[key] !== ''))
    throw new Error('Shadowsocks plugins are unsupported. Original retained.');
  if (typeof method !== 'string' || !methods.has(method.toLowerCase()))
    throw new Error('Unsupported Shadowsocks cipher. Original retained.');
  if (typeof password !== 'string' || !password)
    throw new Error('A Shadowsocks password is required.');
  const cipher = method.toLowerCase();
  if (cipher.startsWith('2022-')) {
    const keys = password.split(':');
    const size = cipher === '2022-blake3-aes-128-gcm' ? 16 : 32;
    if (
      (cipher.includes('chacha20') && keys.length > 1) ||
      keys.some((key) => keyLength(key) !== size)
    )
      throw new Error('Invalid Shadowsocks 2022 key for this method. Original retained.');
  }
  return { protocol: 'shadowsocks', settings: { address, port, method: cipher, password } };
}
