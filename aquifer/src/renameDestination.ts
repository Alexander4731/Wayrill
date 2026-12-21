import { renameSelectorPrefixes } from '@wayrill/core/prefixSelectors';
import { renamePolicyWeights } from '@wayrill/core/policyWeights';
import { jsonArray, jsonRecord } from './graph/xrayJson';
import { get, objectAt, propertyKey } from './nativeProperties';

type Settings = Record<string, unknown>;
const objects = (value: unknown): Settings[] => (jsonArray(value) ? value.filter(jsonRecord) : []);

/** Operates on the caller's private configuration copy; no source or graph is mutated. */
export function renameDestination(
  config: Settings,
  previous: Settings,
  next: Settings,
  group: boolean,
  index: number,
) {
  const oldTag = get(previous, 'tag'),
    newTag = get(next, 'tag');
  if (oldTag === newTag) return;
  const routing = objectAt(config, 'routing'),
    outbounds = objects(get(config, 'outbounds'));
  const groups = objects(get(routing, 'balancers'));
  if (typeof newTag !== 'string' || !newTag.trim())
    throw new Error('Keep a nonempty tag for this destination.');
  if ((group ? groups : outbounds).some((item, i) => i !== index && get(item, 'tag') === newTag))
    throw new Error(`Another ${group ? 'policy group' : 'outbound'} already uses this tag.`);
  if (typeof oldTag !== 'string' || !oldTag) return;
  const replace = (item: Settings, key: string) => {
    if (get(item, key) === oldTag) item[propertyKey(item, key)] = newTag;
  };
  for (const rule of objects(get(routing, 'rules')))
    replace(rule, group ? 'balancerTag' : 'outboundTag');
  if (group) return;
  for (const item of groups) replace(item, 'fallbackTag');
  replace(objectAt(config, 'geodata'), 'outbound');
  const streams: Settings[] = [];
  for (const item of [...outbounds, ...objects(get(config, 'inbounds'))]) {
    replace(objectAt(item, 'proxySettings'), 'tag');
    if (jsonRecord(get(item, 'streamSettings'))) streams.push(objectAt(item, 'streamSettings'));
  }
  for (const stream of streams) {
    replace(objectAt(stream, 'sockopt'), 'dialerProxy');
    const xhttp = objectAt(stream, 'xhttpSettings');
    for (const parent of [xhttp, objectAt(xhttp, 'extra')]) {
      if (jsonRecord(get(parent, 'downloadSettings')))
        streams.push(objectAt(parent, 'downloadSettings'));
    }
  }
  const others = new Set(
    outbounds
      .map((item) => get(item, 'tag'))
      .filter((tag, i): tag is string => i !== index && typeof tag === 'string'),
  );
  const rename = { previous: oldTag, tag: newTag, others };
  for (const [item, key] of [
    ...groups.map((item) => [item, 'selector'] as const),
    ...[objectAt(config, 'observatory'), objectAt(config, 'burstObservatory')].map(
      (item) => [item, 'subjectSelector'] as const,
    ),
  ]) {
    const value = get(item, key);
    const prefixes =
      typeof value === 'string'
        ? [value]
        : jsonArray(value)
          ? value.filter((item): item is string => typeof item === 'string')
          : [];
    const updated = renameSelectorPrefixes(prefixes, rename);
    if (key === 'selector' && prefixes.some((p) => oldTag.startsWith(p))) {
      const strategy = objectAt(item, 'strategy');
      const settings = objectAt(strategy, 'settings');
      const costs = get(settings, 'costs');
      if (String(get(strategy, 'type')).toLowerCase() === 'leastload' && costs != null)
        settings[propertyKey(settings, 'costs')] = renamePolicyWeights(costs, rename);
    }
    if (updated === prefixes) continue;
    item[propertyKey(item, key)] = typeof value === 'string' ? updated[0] : updated;
  }
}
