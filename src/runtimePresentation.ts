import type { RuntimeState } from './runtimeSession';
import type { ServiceSnapshot } from './serviceClient';
import type { RuntimeCompilation } from './graph/runtime';
import { matchesApplied, matchesCapture } from './runtimeState';

type RuntimeViewState = Pick<
  RuntimeState,
  'connected' | 'snapshot' | 'savedConfig' | 'savedCapture' | 'savedRevision' | 'savedDisplayNames'
> & { desktop: boolean; capabilities?: string[] };

function proxyStatus(proxy?: ServiceSnapshot['systemProxy']) {
  if (!proxy) return { value: 'Unknown' };
  if (proxy.conflict)
    return { value: 'External change', detail: 'External proxy settings were preserved' };
  if (proxy.recoveryPending)
    return { value: 'Recovery pending', detail: 'Proxy restoration needs attention' };
  if (proxy.managed)
    return {
      value: 'Managed by Wayrill',
      detail: 'User proxy settings · apps may bypass this proxy',
    };
  return { value: 'Not managed' };
}

// The applied profile includes the capture sidecar. A cached snapshot is useful
// history, but cannot establish what is running while the service is offline.
export function runtimePresentation(
  runtime: RuntimeViewState,
  draft: RuntimeCompilation | null,
  {
    poolDocumentMatches,
    syncingPool,
    pending,
  }: {
    poolDocumentMatches?: boolean;
    syncingPool?: boolean;
    pending?: boolean;
  } = {},
) {
  const { snapshot, desktop } = runtime;
  const current = desktop && runtime.connected && !!snapshot;
  const profileCurrent = current && runtime.savedRevision === snapshot.config.revision;
  const resourcesChanged = current && !!snapshot.resources?.restartRequired;
  const appliedMatch =
    profileCurrent &&
    !syncingPool &&
    snapshot.config.present &&
    (poolDocumentMatches ??
      (matchesApplied(draft?.config ?? null, runtime.savedConfig, !!draft?.resolverActivity) &&
        matchesCapture(draft?.capture, runtime.savedCapture) &&
        (!runtime.capabilities?.includes('xray.routingLog') ||
          (matchesCapture(draft?.displayNames?.routing, runtime.savedDisplayNames?.routing) &&
            matchesCapture(
              draft?.displayNames?.routingDefault,
              runtime.savedDisplayNames?.routingDefault,
            )))));
  const unavailable = desktop ? 'Service offline' : 'Desktop app required';
  const core = {
    value: current ? snapshot.core.state : 'Unknown',
    detail: current
      ? `v${snapshot.core.version}${snapshot.core.pid ? ` · PID ${snapshot.core.pid}` : ''}`
      : desktop && snapshot
        ? `Service offline · last known: ${snapshot.core.state}`
        : unavailable,
  };
  let recoveryLabel: string | undefined;
  if (
    current &&
    snapshot.recovery?.desiredState === 'unknown' &&
    snapshot.recovery.state === 'waiting'
  ) {
    recoveryLabel = 'Checking saved routing…';
  } else if (current && snapshot.recovery?.desiredState === 'running') {
    if (snapshot.recovery.state === 'blocked') recoveryLabel = 'Recovery needs attention';
    else if (snapshot.recovery.state === 'waiting') recoveryLabel = 'Recovering routing…';
    else if (snapshot.network?.state === 'waiting') recoveryLabel = 'Waiting for network…';
    else if (snapshot.network?.state === 'settling' || snapshot.network?.state === 'reconnecting')
      recoveryLabel = 'Reconnecting…';
  }
  const routingLabel = current
    ? (recoveryLabel ?? core.value.charAt(0).toUpperCase() + core.value.slice(1))
    : desktop
      ? 'Offline'
      : 'Preview';
  function comparison() {
    if (syncingPool) return 'Syncing Pool graph…';
    if (!snapshot?.config.present) return 'Draft not applied';
    if (!profileCurrent) return 'Comparing draft…';
    if (poolDocumentMatches) return 'Pool graph up to date';
    if (pending) return 'Checking graph…';
    if (!draft) return 'Graph errors';
    if (poolDocumentMatches === false) return 'Unapplied local edits';
    return appliedMatch ? 'Draft matches' : 'Draft changed';
  }
  const resourceState = !resourcesChanged
    ? ''
    : snapshot.resources?.reloadPending
      ? 'Resource reload pending'
      : 'Resource reload required';
  const applied = {
    value: current
      ? snapshot.config.present
        ? `Revision ${snapshot.config.revision}`
        : 'Not applied'
      : 'Unknown',
    detail:
      !current && desktop && snapshot?.config.present
        ? `Last known: revision ${snapshot.config.revision} · comparison unavailable`
        : '',
  };
  const proxy = proxyStatus(current ? snapshot.systemProxy : undefined);
  const running = current && snapshot.core.state === 'running' && !recoveryLabel;
  const tunState =
    !current || !snapshot.tun
      ? 'Unknown'
      : snapshot.network?.state === 'waiting'
        ? 'Waiting for uplink'
        : snapshot.network?.state === 'settling' || snapshot.network?.state === 'reconnecting'
          ? 'Reconnecting'
          : snapshot.tun.state;
  const tun = { value: tunState, running: running && tunState === 'running' };
  const footer = !desktop
    ? 'Draft only · browser session'
    : !current
      ? 'Runtime unknown · service offline'
      : `Xray ${core.value}${snapshot.config.present ? ` · r${snapshot.config.revision}` : ''} · ${comparison()}${resourceState ? ` · ${resourceState}` : ''}`;
  return {
    current,
    running,
    routingLabel,
    appliedMatch,
    core,
    applied,
    proxy,
    tun,
    footer,
    description: [recoveryLabel, footer, proxy.detail && `Windows proxy: ${proxy.value}`]
      .filter(Boolean)
      .join(' · '),
  };
}
