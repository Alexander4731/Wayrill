import type { TrafficPoint, TrafficSnapshot } from './traffic';
import { rateScale, unitDecimals, type GraphStyle, type RateUnit } from './trafficDisplay';

export function measuredRate(value: number | null | undefined): value is number {
  return value != null && Number.isFinite(value) && value >= 0;
}

type PlotPoint = { x: number; y: number };
const xy = (x: number, y: number) => `${x.toFixed(2)},${y.toFixed(2)}`;
const slope = (a: PlotPoint, b: PlotPoint) => (b.x > a.x ? (b.y - a.y) / (b.x - a.x) : 0);

// Limit each tangent to the gentler adjacent slope and flatten it at a turn.
// The Bézier controls then stay between the measured rates, even for uneven intervals.
function smoothCurve(points: PlotPoint[]) {
  let path = '';
  let tangent = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i],
      c = points.at(i + 1);
    const dx = (b.x - a.x) / 3;
    const before = slope(a, b);
    const after = c ? slope(b, c) : 0;
    const endTangent =
      before * after > 0 ? Math.sign(before) * Math.min(Math.abs(before), Math.abs(after)) : 0;
    const start = xy(a.x + dx, a.y + tangent * dx);
    const end = xy(b.x - dx, b.y - endTangent * dx);
    path += `C${start} ${end} ${xy(b.x, b.y)}`;
    tangent = endTangent;
  }
  return path;
}

/** All styles use the same measured intervals and break at the same gaps. */
export function trafficRatePath(
  points: readonly TrafficPoint[],
  direction: 'uploadPerSecond' | 'downloadPerSecond',
  windowStart: number,
  x: (elapsedMs: number) => number,
  y: (rate: number) => number,
  graphStyle: GraphStyle = 'bars',
) {
  let path = '';
  const curve: PlotPoint[] = [];
  let previous: TrafficPoint | undefined;
  let previousDrawnEnd: number | undefined;
  for (const point of points) {
    const end = point.elapsedMs;
    const adjacent = previous !== undefined && point.sampleId === previous.sampleId + 1;
    const gap = previous ? end - previous.elapsedMs : 0;
    previous = point;
    const rate = point[direction];
    if (!measuredRate(rate) || end < windowStart) {
      previousDrawnEnd = undefined;
      continue;
    }
    // Older services supply only the sample time. Infer the interval only
    // between consecutive, reasonably close samples.
    const interval =
      measuredRate(point.intervalMs) && point.intervalMs <= end
        ? point.intervalMs
        : adjacent && gap > 0 && gap <= 6000
          ? gap
          : 0;
    const from = Math.max(0, windowStart, end - interval);
    const height = y(rate);
    const right = x(end);
    const connected =
      adjacent &&
      gap > 0 &&
      from < end &&
      previousDrawnEnd !== undefined &&
      Math.abs(from - previousDrawnEnd) <= 1;
    if (!connected) {
      path += smoothCurve(curve);
      curve.length = 0;
      path += `M${xy(x(from), height)}${from < end ? `H${right.toFixed(2)}` : 'h0.001'}`;
    } else if (graphStyle === 'bars') {
      path += `V${height.toFixed(2)}H${right.toFixed(2)}`;
    } else if (graphStyle === 'sawtooth') {
      path += `L${xy(right, height)}`;
    }
    if (graphStyle === 'smooth') curve.push({ x: right, y: height });
    previousDrawnEnd = end;
  }
  return path + smoothCurve(curve);
}

/** All retained samples set one scale, so switching time windows does not rescale the chart. */
export function trafficScale(points: TrafficPoint[], unit: RateUnit = 'binary') {
  let peak = 1;
  for (const { uploadPerSecond, downloadPerSecond } of points) {
    if (measuredRate(uploadPerSecond)) peak = Math.max(peak, uploadPerSecond);
    if (measuredRate(downloadPerSecond)) peak = Math.max(peak, downloadPerSecond);
  }
  const top = peak * 1.15;
  const scale = rateScale(top, unit);
  const decimals = unitDecimals(top / scale.divisor);
  return {
    top,
    unit: scale.unit,
    label: (value: number) => (value / scale.divisor).toFixed(decimals),
  };
}

export function trafficStatus(traffic: TrafficSnapshot | undefined, now: number) {
  if (!traffic) return { live: false, label: 'Waiting for traffic samples' };
  if (traffic.state === 'stopped') return { live: false, label: 'Collection stopped' };
  if (traffic.state === 'unavailable') return { live: false, label: 'Counters unavailable' };
  if (traffic.lastSample && now - traffic.lastSample.timestampMs > 8000)
    return { live: false, label: 'Last sample is stale' };
  if (!traffic.lastSample) return { live: false, label: 'Collecting · waiting for next sample' };
  if (!measuredRate(traffic.uploadPerSecond) && !measuredRate(traffic.downloadPerSecond))
    return { live: true, label: 'Collecting · waiting for an overall rate' };
  return { live: true, label: '' };
}

export function sampleTime(timestampMs: number) {
  return new Date(timestampMs).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}
