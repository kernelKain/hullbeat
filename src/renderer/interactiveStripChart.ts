import type { DiveEvent, DiveEventType, DiveSessionLog } from '../shared/contracts';

export const MIN_CHART_ZOOM = 1;
export const MAX_CHART_ZOOM = 4;
export const FULL_TIMELINE = { start: 0, zoom: 1 };
export interface Timeline { start: number; zoom: number }
export interface PlotRange { left: number; right: number }
type Metric = 'ROUTE' | 'ALTITUDE' | 'ACOUSTIC' | 'PULSE' | 'BREATH';
export type ChartSeries = Metric | DiveEventType;

export const CHART_LEGEND: Record<ChartSeries, { title: string; color: string; description: string }> = {
  ROUTE: { title: 'Route', color: '#65edb3', description: 'Solid green shows forward distance traveled. Dotted green shows sideways movement. The blue altitude trace completes the 3D route.' },
  ALTITUDE: { title: 'Altitude', color: '#7cbafc', description: 'How far the sub climbed or dived relative to its starting depth. Older logs may not have altitude.' },
  ACOUSTIC: { title: 'Noise ring', color: '#e4bf77', description: 'Radius of the sub’s noise in metres. A larger ring makes it easier for the Leviathan to hear you.' },
  PULSE: { title: 'Pulse / ΔBPM', color: '#7af4be', description: 'Pulse in beats per minute. ΔBPM shows how far the reading is from your starting baseline; a rise can make the predator more aggressive.' },
  BREATH: { title: 'Breath stability', color: '#83dbef', description: 'How much the breathing signal varied; lower values mean steadier breathing in the game. A gap means no usable reading was recorded.' },
  PING: { title: 'Sonar ping', color: '#82f4b1', description: 'A sonar pulse revealed nearby terrain, but it could also attract the Leviathan.' },
  DECOY_WHISPER: { title: 'Decoy', color: '#ffd18b', description: 'The sub released an echo to draw the Leviathan toward the spot where the decoy started.' },
  DEGRADED: { title: 'Signal drop', color: '#f4bc68', description: 'The breathing signal became unreliable. The game kept pulse and sound-based play available, including keyboard controls.' },
  CLOSE_CALL: { title: 'Close call', color: '#ff9a8a', description: 'The Leviathan came within 95 m of the sub. A close call can lower the Silent Running grade.' },
  BREACH: { title: 'Dive loss', color: '#ff797d', description: 'The dive ended because the sub ran out of hull or oxygen.' },
  CHECKPOINT: { title: 'Checkpoint', color: '#f5dd81', description: 'A checkpoint buoy saved the sub and its supplies for a possible retry.' },
  SILENT_GATE: { title: 'Silent gate', color: '#a8a9ff', description: 'A Bio-Lock Iris opened without an alarm. Quiet passage counts toward the Composure grade.' },
};

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const timelineLength = (duration: number) => duration > 0 ? duration : 1;
export const timelineSpan = (view: Timeline, duration: number) => timelineLength(duration) / view.zoom;

export function chartX(t: number, view: Timeline, duration: number, plot: PlotRange): number {
  return plot.left + (t - view.start) / timelineSpan(view, duration) * (plot.right - plot.left);
}

export function chartTime(x: number, view: Timeline, duration: number, plot: PlotRange): number {
  const ratio = clamp((x - plot.left) / Math.max(1, plot.right - plot.left), 0, 1);
  return view.start + ratio * timelineSpan(view, duration);
}

export function zoomTimeline(view: Timeline, targetZoom: number, anchor: number, duration: number): Timeline {
  const size = timelineLength(duration);
  const zoom = clamp(targetZoom, MIN_CHART_ZOOM, MAX_CHART_ZOOM);
  const position = clamp(anchor, 0, 1);
  const start = clamp(view.start + position * (timelineSpan(view, duration) - size / zoom), 0, size - size / zoom);
  return { start, zoom };
}

export function panTimeline(view: Timeline, pixels: number, duration: number, size: number): Timeline {
  const span = timelineSpan(view, duration);
  return { ...view, start: clamp(view.start - pixels * span / Math.max(1, size), 0, timelineLength(duration) - span) };
}

export function nearestSample<T extends { t: number }>(samples: readonly T[], time: number): T | null {
  if (!samples.length) return null;
  let low = 0;
  let high = samples.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (samples[middle]!.t < time) low = middle + 1;
    else high = middle;
  }
  const before = samples[low - 1], after = samples[low];
  return before && (!after || time - before.t <= after.t - time) ? before : after ?? null;
}

function nearby<T extends { t: number }>(samples: readonly T[], time: number): T | null {
  const sample = nearestSample(samples, time);
  return sample && Math.abs(sample.t - time) <= 1 ? sample : null;
}

export function chartHit(log: DiveSessionLog, view: Timeline, plot: PlotRange, x: number, testPins: boolean, pin?: DiveEvent) {
  const duration = log.durationSec;
  const time = chartTime(x, view, duration, plot);
  const within = (t: number) => t >= view.start && t <= view.start + timelineSpan(view, duration);
  const nearest = testPins ? nearestSample(log.events, time) : null;
  const event = pin ?? (nearest && within(nearest.t) && Math.abs(chartX(nearest.t, view, duration, plot) - x) <= 9 ? nearest : null);
  const sample = nearby(log.track, time) ?? nearby(log.bioSeries, time);
  const t = event?.t ?? (sample && within(sample.t) ? sample.t : Math.min(time, duration));
  return { t, event, track: nearby(log.track, t), bio: nearby(log.bioSeries, t) };
}
