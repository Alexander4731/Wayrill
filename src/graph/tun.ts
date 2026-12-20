export {
  DEFAULT_TUN_ADAPTER_NAME,
  DEFAULT_ICS_ADAPTER_NAME,
  tunAdapterNameProblem,
  tunCaptureSettings,
  tunCaptureScope,
} from '@wayrill/core/tun';

export const DEFAULT_ICS_GATEWAY = '10.91.0.1/32';
export const NAT_ROUTING_TAG = 'wr-n';
export const isTunKind = (kind: string) => kind === 'tun-inbound' || kind === 'ics-tun';
