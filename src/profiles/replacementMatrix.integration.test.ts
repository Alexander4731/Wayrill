import { expect, it } from 'vitest';
import { analyzeGraph } from '../graph/analysis';
import { checkCoreConfig } from '../test/coreIntegration';
import { graph, replacementCases } from './replacementMatrix.fixture';
import { fixtureId } from '../graph/protocolFixtures';
import { applyStashedProfile } from './graph';
import { importProfiles } from './import';

it('runs imported VMess and SIP008 profiles through the graph compiler and the pinned core', () => {
  const sources = [
    `vmess://${fixtureId}@127.0.0.1:443?encryption=chacha20-poly1305&security=tls&type=ws&sni=qa.example.test&path=%2Fedge`,
    JSON.stringify({
      version: 1,
      servers: [
        {
          server: '::1',
          server_port: '8388',
          method: 'chacha20-ietf-poly1305',
          password: 'secret:qa',
        },
      ],
    }),
  ];
  for (const text of sources) {
    const entry = importProfiles(text).groups[0].entries[0];
    const next = applyStashedProfile(graph, entry, { x: 0, y: 0 }, 'proxy');
    const { issues, compilation } = analyzeGraph(next);
    expect(issues.filter((issue) => issue.severity === 'error')).toEqual([]);
    const result = checkCoreConfig('import-' + entry.protocol, compilation!.config);
    expect(result.status, result.stdout + result.stderr).toBe(0);
  }
});

for (const { label, candidate } of replacementCases) {
  it(label + ' passes the pinned Xray configuration parser', () => {
    const next = candidate();
    expect(next.edges.filter((edge) => edge.target === 'proxy')).toMatchObject(
      graph.edges.filter((edge) => edge.target === 'proxy'),
    );
    expect(next.nodes.find((node) => node.id === 'proxy')?.data.settings.tag).toBe('proxy');
    const { issues, compilation } = analyzeGraph(next);
    expect(issues.filter((issue) => issue.severity === 'error')).toEqual([]);
    const result = checkCoreConfig('replacement-' + label, compilation!.config);
    expect(result.error).toBeUndefined();
    expect(result.status, result.stdout + result.stderr).toBe(0);
  });
}
