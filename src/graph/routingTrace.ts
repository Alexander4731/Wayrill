import { recordArray } from './xrayJson';
/** Display names and editor IDs stay outside the configuration. */
export type RoutingHop = {
  filterId: string;
  ruleId: string | null;
  rule: string;
  outputId: string;
  output: string;
};
const traces = new WeakMap<object, RoutingHop[]>();
export type RoutingInput = { nodeId: string; port: string };
const inputs = new WeakMap<object, RoutingInput>();
export function setRoutingInput<T extends object>(rule: T, input: RoutingInput | undefined): T {
  if (input) inputs.set(rule, input);
  return rule;
}
export const getRoutingInput = (rule: object) => inputs.get(rule);
export function setRoutingTrace<T extends object>(rule: T, trail: RoutingHop[]): T {
  if (trail.length) traces.set(rule, trail);
  return rule;
}
export const getRoutingTrace = (rule: object) => traces.get(rule);
export function copyRoutingTrace<T extends object>(from: object, to: T): T {
  setRoutingInput(to, inputs.get(from));
  const trail = traces.get(from);
  return trail ? setRoutingTrace(to, trail) : to;
}

/**
 * Preserve just the branch decisions the bundled router needs for IP retries.
 * Expansion shares each entering hop across its descendants, even when the
 * same filter is reached through different parents. Zero means fall through.
 * An explicit match-all is an ordinary decision and must never trigger DNS.
 */
export function markIPFallbacks(routing: Record<string, unknown>) {
  if (
    String(routing.domainStrategy).toLowerCase() !== 'ipifnonmatch' ||
    !recordArray(routing.rules)
  )
    return;
  const rules = routing.rules;
  const ipInputs = new Set<RoutingInput | undefined>();
  const fallbackInputs = new Set<RoutingInput | undefined>();
  for (const rule of rules) {
    const trace = getRoutingTrace(rule);
    if (!trace) continue;
    if (rule.ip) ipInputs.add(getRoutingInput(rule));
    if (trace.some((hop) => hop.ruleId === null)) fallbackInputs.add(getRoutingInput(rule));
  }
  if (!ipInputs.size || !fallbackInputs.size) return;
  const ids = new Map<RoutingInput | RoutingHop | undefined, number>();
  function id(key: RoutingInput | RoutingHop | undefined) {
    if (!ids.has(key)) ids.set(key, ids.size + 1);
    return ids.get(key)!;
  }
  for (const rule of rules) {
    const input = getRoutingInput(rule);
    const trace = getRoutingTrace(rule);
    if (
      !trace ||
      !ipInputs.has(input) ||
      !fallbackInputs.has(input) ||
      (!rule.ip && !trace.some((hop) => hop.ruleId === null))
    )
      continue;
    rule.wayrillPath = [id(input), ...trace.map((hop) => (hop.ruleId === null ? 0 : id(hop)))];
  }
}
