import { parseIpNetwork } from './addressValidation';

// Input is canonical, so each IPv6 component is a hex word and any
// embedded dotted IPv4 suffix has already become two words.
function addressNumber(address: string): bigint {
  if (!address.includes(':'))
    return address.split('.').reduce((n, octet) => (n << 8n) | BigInt(octet), 0n);
  const [left, right = ''] = address.split('::').map(
    (part) =>
      part &&
      part
        .split(':')
        .map((word) => word.padStart(4, '0'))
        .join(''),
  );
  return BigInt(`0x${left.padEnd(32 - right.length, '0')}${right}`);
}

/** Numeric CIDR bounds shared by routing intersections and network diagnostics. */
export function subnet(text: string, context: 'routing' | 'interface' = 'interface') {
  const network = parseIpNetwork(text, context);
  if (!network) return;
  const { address, bits, prefix } = network;
  const size = 1n << BigInt(bits - prefix);
  const low = (addressNumber(address) / size) * size;
  return { family: bits, low, high: low + size - 1n };
}

export function addressInPrefix(address: string, prefix: string): boolean {
  if (address.includes('/')) return false;
  const ip = subnet(address),
    range = subnet(prefix);
  return (
    !!ip && !!range && ip.family === range.family && ip.low >= range.low && ip.high <= range.high
  );
}

export function prefixesOverlap(first: string, second: string): boolean {
  const a = subnet(first),
    b = subnet(second);
  return !!a && !!b && a.family === b.family && a.low <= b.high && b.low <= a.high;
}

export function isLoopbackAddress(address: string): boolean {
  return (
    address.toLowerCase() === 'localhost' ||
    ['127.0.0.0/8', '::1/128', '::ffff:7f00:0/104'].some((prefix) =>
      addressInPrefix(address, prefix),
    )
  );
}
