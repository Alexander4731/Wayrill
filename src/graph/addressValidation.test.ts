import { expect, it } from 'vitest';
import { makeNode } from './catalog';
import { dnsAddressProblem, ipProblem, parseIpPrefix } from './addressValidation';
import { fakeDnsPools } from './fakeDns';

it('keeps resource matchers out of DNS server addresses and FakeDNS pool CIDRs', () => {
  for (const expression of ['ext-ip:geoip.dat:private', '!!192.0.2.0/24']) {
    expect(dnsAddressProblem(expression)).not.toBeNull();
  }
  const node = makeNode('fakedns', { x: 0, y: 0 });
  node.data.settings.pools = JSON.stringify({
    ipPool: 'ext-ip:geoip.dat:private/24',
    poolSize: 2,
  });
  expect(() => fakeDnsPools(node.data)).toThrow('IPv4 or IPv6 CIDR');
});

it('detects loopback even when a FakeDNS pool uses dotted IPv4 inside IPv6', () => {
  const range = '::ffff:127.0.0.0/104';
  expect(ipProblem(range)).toBe(true);
  expect(parseIpPrefix(range)).toMatchObject({ bits: 128, prefix: 104 });
  const node = makeNode('fakedns', { x: 0, y: 0 });
  node.data.settings.pools = JSON.stringify({ ipPool: range, poolSize: 16 });
  expect(() => fakeDnsPools(node.data)).toThrow(/loopback/);
});
