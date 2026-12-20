import { expect, it } from 'vitest';
import { intersectPredicates } from './routingPaths';

it('matches exact accounts against Xray user expressions in either filter order', () => {
  const parent = { user: ['regexp:^alice@', 'regexp:(?i)@team\\.test$', 'admin'] };
  const child = { user: 'alice@example.com,admin,bob@TEAM.test,alice2@example.com,bob@teamXtest' };
  for (const [a, b] of [
    [parent, child],
    [child, parent],
  ]) {
    const matches = intersectPredicates(a, b)?.user;
    expect(matches).toEqual(
      expect.arrayContaining(['alice@example.com', 'bob@TEAM.test', 'admin']),
    );
    expect(matches).toHaveLength(3);
  }
  expect(intersectPredicates(parent, { user: ['Alice@example.com'] })).toBeNull();
  expect(intersectPredicates(parent, { user: ['regexp:^alice@', 'other'] })).toEqual({
    user: ['regexp:^alice@'],
  });
  expect(() => intersectPredicates(parent, { user: ['regexp:@example', 'admin'] })).toThrow(
    /user regular expressions/,
  );
});

it('retains Xray protocol prefix matches across chained filters', () => {
  const a = ['http', 'tls'],
    b = ['http/1.1', 'quic'];
  const merged = intersectPredicates({ protocol: a }, { protocol: b })!;
  const protocols = ['', 'http', 'http/1.1', 'http/1.1-extra', 'http/2', 'tls', 'quic'];
  for (const protocol of protocols) {
    const expected =
      !!protocol &&
      a.some((p) => protocol.indexOf(p) === 0) &&
      b.some((p) => protocol.indexOf(p) === 0);
    const actual =
      !!protocol && (merged.protocol as string[]).some((p) => protocol.indexOf(p) === 0);
    expect(actual, protocol).toBe(expected);
  }
  expect(merged.protocol).toEqual(['http/1.1']);
});
it('rejects unrepresentable process conjunctions instead of dropping or broadening them', () => {
  expect(() => intersectPredicates({ process: ['browser'] }, { process: ['C:/Apps/'] })).toThrow(
    /name AND folder/,
  );
  expect(() => intersectPredicates({ process: ['self/'] }, { process: ['browser'] })).toThrow(
    /Runtime process/,
  );
  expect(intersectPredicates({ process: ['self/'] }, { process: ['self/'] })).toEqual({
    process: ['self/'],
  });
});
