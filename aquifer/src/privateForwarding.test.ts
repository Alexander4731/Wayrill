import { expect, test } from 'vitest';
import { newId, createUserWorkspace, emptyLibrary } from './users/model';
import { compileRemote } from './remoteExport';
import { emptyLayout, restoreRemoteDocument, saveRemoteDocument } from './remoteDocument';
import { remoteView } from './remoteModel';
import { privateProfile, type PrivateForwarding } from './privateForwarding';
import { observedPoolAccounts } from './users/observedPoolAccounts';
import type { SavedSession } from './remoteClient';

test('exports internationalized relay names in the form the service accepts', async () => {
  const host = { id: newId(), credential: newId(), name: 'Desktop', localPort: 5900 };
  const plan = { inboundTag: 'relay', publishers: [host], viewers: [] };
  const profile = (name: string) =>
    privateProfile(
      plan,
      host,
      {
        port: 8443,
        tag: 'relay',
        protocol: 'vless',
        settings: { decryption: 'none', clients: [] },
        streamSettings: {
          network: 'ws',
          security: 'tls',
          wsSettings: { path: '/socket', host: 'münchen.example' },
        },
      },
      { address: '[2001:db8::1]', port: 8443, serverName: name },
    );
  expect((await profile('münchen.example')).relay).toMatchObject({
    address: '2001:db8::1',
    serverName: 'xn--mnchen-3ya.example',
    host: 'xn--mnchen-3ya.example',
  });
  await expect(profile('bad.example:443')).rejects.toThrow('server name');
});

test('private forwards survive deployment readback and keep scoped credentials out of the Pool cache', async () => {
  const ordinary = newId();
  const view = remoteView(
    JSON.stringify({
      inbounds: [
        {
          port: 443,
          tag: 'relay',
          protocol: 'vless',
          settings: { decryption: 'none', clients: [{ id: ordinary, email: 'ordinary' }] },
          streamSettings: { network: 'raw', security: 'tls' },
        },
      ],
      outbounds: [{ protocol: 'freedom', tag: 'direct' }],
      routing: { rules: [{ type: 'field', network: 'tcp', outboundTag: 'direct' }] },
    }),
  );
  const workspace = createUserWorkspace(view.original, emptyLibrary());
  const hosts = ['Desktop', 'Laptop'].map((name) => ({
    id: newId(),
    credential: newId(),
    name,
    localPort: 5900,
  }));
  const all = {
    id: newId(),
    credential: newId(),
    name: 'Both',
    services: hosts.map((host) => host.id),
  };
  const limited = { id: newId(), credential: newId(), name: 'Limited', services: [hosts[1].id] };
  const plan: PrivateForwarding = {
    inboundTag: 'relay',
    publishers: hosts,
    viewers: [all, limited],
  };
  const result = compileRemote(view, workspace, plan);
  expect(result.errors).toEqual([]);
  const routing = result.config.routing as { rules: Record<string, unknown>[] };
  expect(routing.rules.slice(0, 4)).toMatchObject([
    { user: [`wr-private-${all.id}@wayrill.invalid`], domain: [`full:${hosts[0].id}.invalid`] },
    {
      user: [`wr-private-${all.id}@wayrill.invalid`, `wr-private-${limited.id}@wayrill.invalid`],
      domain: [`full:${hosts[1].id}.invalid`],
    },
    { outboundTag: 'wr-private-block' },
    { outboundTag: 'direct' },
  ]);

  const profile = await privateProfile(
    plan,
    all,
    (result.config.inbounds as Record<string, unknown>[])[0],
    { address: 'relay.example', port: 443, serverName: '' },
  );
  expect(profile.services.map(({ id }) => id)).toEqual(all.services);
  expect(JSON.stringify(profile)).not.toContain(hosts[0].credential);

  const text = JSON.stringify(result.config);
  const companion = saveRemoteDocument(view, workspace, emptyLayout(), plan);
  expect(restoreRemoteDocument(text, companion).forwarding).toEqual(plan);
  const cached = await observedPoolAccounts(
    { host: 'relay.example', port: 22, user: 'root', name: 'Relay' } as SavedSession,
    { text, path: '/etc/xray/config.json', sha256: '', bytes: text.length },
  );
  expect(cached.accounts.map(({ name }) => name)).toEqual(['ordinary']);
});
