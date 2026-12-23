import { Maximize2, Minimize2, Minus, Plus, RotateCcw } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type PointerEvent } from 'react';
import { canyonLength } from '../engine/canyonNetwork';
import { MAX_ALTITUDE, MIN_ALTITUDE } from '../engine/stealthEngine';
import { DIVE_EVENT_TYPES, type DiveEvent, type DiveSessionLog } from '../shared/contracts';
import {
  CHART_LEGEND, FULL_TIMELINE, MAX_CHART_ZOOM, MIN_CHART_ZOOM, chartHit, chartTime, chartX,
  panTimeline, timelineSpan, zoomTimeline, type ChartSeries, type Timeline,
} from './interactiveStripChart';

const METRICS = ['ROUTE', 'ALTITUDE', 'ACOUSTIC', 'PULSE', 'BREATH'] as const;
type Metric = typeof METRICS[number];
type Sample = { t: number; value: number | null | undefined };
type Hit = ReturnType<typeof chartHit>;
const LANES = [
  { name: '01 / ROUTE · ALTITUDE · NOISE', top: 12, height: 83 },
  { name: '02 / PULSE · ΔBPM', top: 102, height: 76 },
  { name: '03 / BREATH STABILITY', top: 185, height: 76 },
] as const;
const HEIGHT = 286;
const PIN_Y = 42;

function trace(samples: readonly Sample[], x: (t: number) => number, y: (value: number) => number) {
  let started = false;
  let previous = -Infinity;
  return samples.map(({ t, value }) => {
    if (value == null || !Number.isFinite(value)) { started = false; return ''; }
    const lead = started && t - previous <= 1.1 ? 'L' : 'M';
    started = true;
    previous = t;
    return `${lead}${x(t).toFixed(2)},${y(value).toFixed(2)}`;
  }).join(' ');
}

function scale(value: number, minimum: number, maximum: number, top: number, bottom: number) {
  return bottom - Math.max(0, Math.min(1, (value - minimum) / (maximum - minimum))) * (bottom - top);
}

const unit = (value: number | null | undefined, suffix = '') => value == null ? '—' : `${value}${suffix}`;
const clock = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, '0')}`;
const seconds = (t: number) => `${Number(t.toFixed(1))}s`;

function ExactReadout({ hit, legend }: { hit: Hit | null; legend: ChartSeries | null }) {
  const data = legend ? CHART_LEGEND[legend] : hit?.event ? CHART_LEGEND[hit.event.type] : null;
  const { track, bio } = hit ?? {};
  return <>
    <strong>{data?.title || (hit ? 'Recorded position and signals' : 'Inspect a moment')}</strong>
    {hit && <time>{clock(hit.t)}</time>}
    <p>{data?.description ?? (hit
      ? 'Compare the sub’s movement, noise and signals at this point in the dive.'
      : 'Hover or tap the timeline. Use the arrow keys to inspect samples, or focus a legend item to learn what it means.')}</p>
    {hit && <dl>
      <div><dt>Route</dt><dd>{unit(track?.x, ' m')} / {unit(track?.y, ' m lateral')}</dd></div>
      <div><dt>Altitude</dt><dd>{unit(track?.z, ' m')}</dd></div>
      <div><dt>Noise ring</dt><dd>{unit(track?.ringR, ' m')}</dd></div>
      <div><dt>Predator</dt><dd>{unit(track?.predatorDist, ' m')}</dd></div>
      <div><dt>Pulse</dt><dd>{unit(bio?.bpm, ' BPM')}</dd></div>
      <div><dt>Breath variation</dt><dd>{unit(bio?.breathStd)}</dd></div>
      {hit.event && <div><dt>Event position</dt><dd>{hit.event.x} m / {hit.event.y} m lateral</dd></div>}
      {track && track.t !== hit.t && <div><dt>Route sample</dt><dd>{clock(track.t)}</dd></div>}
      {bio && bio.t !== hit.t && <div><dt>Signal sample</dt><dd>{clock(bio.t)}</dd></div>}
    </dl>}
  </>;
}

export function InteractiveStripChart({ log, synthetic = false }: { log: DiveSessionLog; synthetic?: boolean }) {
  const [view, setView] = useState<Timeline>(FULL_TIMELINE);
  const [hover, setHover] = useState<Hit | null>(null);
  const [curve, setCurve] = useState<Metric | null>(null);
  const [legendHover, setLegendHover] = useState<ChartSeries | null>(null);
  const [legendFocus, setLegendFocus] = useState<ChartSeries | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [width, setWidth] = useState(800);
  const [dragging, setDragging] = useState(false);
  const graph = useRef<SVGSVGElement>(null);
  const drag = useRef<{ x: number; view: Timeline; moved: boolean } | null>(null);
  const title = useId();
  const help = useId();
  const clipping = useId();
  const duration = log.durationSec;
  const left = 12;
  const right = Math.max(100, width - 12);
  const legend = legendHover ?? legendFocus;
  const plot = { left, right };
  const toX = (t: number) => chartX(t, view, duration, plot);
  const windowEnd = view.start + timelineSpan(view, duration);
  const exclusive = legend !== null;

  useEffect(() => {
    const node = graph.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.max(120, Math.round(entry.contentRect.width)));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const node = graph.current;
    if (!node) return;
    function wheel(event: WheelEvent) {
      if (!event.deltaY || event.ctrlKey) return;
      event.preventDefault();
      const bounds = node!.getBoundingClientRect();
      const anchor = (event.clientX - bounds.left - left) / (right - left);
      const factor = event.deltaY < 0 ? 1.25 : 0.8;
      setHover(null);
      setView(current => zoomTimeline(current, current.zoom * factor, anchor, duration));
    }
    node.addEventListener('wheel', wheel, { passive: false });
    return () => node.removeEventListener('wheel', wheel);
  }, [duration, right]);

  const series = useMemo<Record<Metric, Sample[]>>(() => ({
    ROUTE: log.track.map(({ t, x }) => ({ t, value: x })),
    ALTITUDE: log.track.map(({ t, z }) => ({ t, value: z })),
    ACOUSTIC: log.track.map(({ t, ringR }) => ({ t, value: ringR })),
    PULSE: log.bioSeries.map(({ t, bpm }) => ({ t, value: bpm })),
    BREATH: log.bioSeries.map(({ t, breathStd }) => ({ t, value: breathStd })),
  }), [log]);
  const lateral = useMemo(() => log.track.map(({ t, y }) => ({ t, value: y })), [log.track]);
  const lateralLimit = useMemo(() => Math.max(100, ...lateral.map(({ value }) => Math.abs(value))), [lateral]);
  const lateralY = (n: number) => scale(n, -lateralLimit, lateralLimit, 54, 90);

  const valueY = useMemo<Record<Metric, (n: number) => number>>(() => {
    const pulseRange = log.bioSeries.flatMap(({ bpm }) => bpm === null ? [] : [bpm]);
    const minPulse = Math.min(60, log.restingBpm ?? 60, ...pulseRange) - 4;
    const maxPulse = Math.max(80, log.restingBpm ?? 80, ...pulseRange) + 4;
    const maxNoise = Math.max(100, ...log.track.map(({ ringR }) => ringR));
    const maxBreath = Math.max(0.8, ...log.bioSeries.map(({ breathStd }) => breathStd ?? 0));
    return {
      ROUTE: n => scale(n, 0, canyonLength(log.levelId), 54, 90),
      ALTITUDE: n => scale(n, MIN_ALTITUDE, MAX_ALTITUDE, 54, 90),
      ACOUSTIC: n => scale(n, 0, maxNoise, 54, 90),
      PULSE: n => scale(n, minPulse, maxPulse, 126, 172),
      BREATH: n => scale(n, 0, maxBreath, 210, 255),
    };
  }, [log]);
  const paths = useMemo(() => {
    const x = (t: number) => chartX(t, view, duration, { left, right });
    const traces = METRICS.map(metric => trace(series[metric], x, valueY[metric]));
    const side = trace(lateral, x, n => scale(n, -lateralLimit, lateralLimit, 54, 90));
    const noiseRuns: Sample[][] = [];
    for (const point of series.ACOUSTIC) {
      const last = noiseRuns.at(-1);
      if (!last || point.t - last.at(-1)!.t > 1.1) noiseRuns.push([point]);
      else last.push(point);
    }
    const envelope = noiseRuns.map(run =>
      `${trace(run, x, valueY.ACOUSTIC)} L${x(run.at(-1)!.t)},90 L${x(run[0]!.t)},90 Z`).join(' ');
    return { traces, side, envelope };
  }, [series, lateral, lateralLimit, view, duration, right, valueY]);

  function inspect(event: PointerEvent<SVGSVGElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - bounds.left;
    const y = event.clientY - bounds.top;
    const data = (event.target as Element).closest('[data-pin]')?.getAttribute('data-pin');
    const hit = chartHit(log, view, plot, x, Math.abs(y - PIN_Y) <= 12, data != null ? log.events[Number(data)] : undefined);
    const values = { ROUTE: hit.track?.x, ALTITUDE: hit.track?.z, ACOUSTIC: hit.track?.ringR, PULSE: hit.bio?.bpm, BREATH: hit.bio?.breathStd };
    const nearest = METRICS.reduce<{ metric: Metric | null; distance: number }>((current, metric) => {
      const value = values[metric];
      const distance = value == null ? Infinity : Math.abs(valueY[metric](value) - y);
      return distance < current.distance ? { metric, distance } : current;
    }, { metric: null, distance: 8 });
    setCurve(hit.event ? null : hit.track && Math.abs(lateralY(hit.track.y) - y) < nearest.distance ? 'ROUTE' : nearest.metric);
    setHover(hit);
  }

  function changeZoom(target: number, anchor = 0.5) {
    setHover(null);
    setView(current => zoomTimeline(current, target, anchor, duration));
  }

  function keyboardTime(direction: -1 | 1) {
    setCurve(null);
    const time = hover?.t ?? chartTime(left, view, duration, plot);
    const next = Math.max(0, Math.min(duration, time + direction * Math.max(0.5, timelineSpan(view, duration) / 75)));
    const span = timelineSpan(view, duration);
    const nextView = {
      ...view, start: next < view.start ? next : next > windowEnd ? Math.max(0, next - span) : view.start,
    };
    setView(nextView);
    setHover(chartHit(log, nextView, plot, chartX(next, nextView, duration, plot), false));
  }

  const points: Record<Metric, number | null | undefined> = {
    ROUTE: hover?.track?.x, ALTITUDE: hover?.track?.z, ACOUSTIC: hover?.track?.ringR,
    PULSE: hover?.bio?.bpm, BREATH: hover?.bio?.breathStd,
  };
  const hoveredX = hover ? toX(hover.t) : null;
  const ticks = Math.max(2, Math.min(8, Math.floor(width / 110)));
  const pinEvents = log.events.map((event, index) => ({ event, index, x: toX(event.t) }))
    .filter(({ x }) => x >= left && x <= right);
  const lastPin = [-Infinity, -Infinity, -Infinity];
  const layoutPins = pinEvents.map(pin => {
    const lane = lastPin.findIndex(previous => pin.x - previous >= 13);
    const index = lane < 0 ? 0 : lane;
    lastPin[index] = pin.x;
    return { ...pin, y: PIN_Y + (index - 1) * 9 };
  });
  const titleId = `${title}-title`;
  const pulse = hover?.bio?.bpm;
  const delta = pulse != null && log.restingBpm != null ? Number((pulse - log.restingBpm).toFixed(2)) : null;

  return <figure className="interactive-strip" data-expanded={expanded} aria-labelledby={titleId}>
    <header className="strip-header">
      <div><p>{synthetic ? 'FIXTURE SIMULATION' : 'LOCAL DIVE RECORD'}</p><h2 id={titleId}>Dive Timeline</h2></div>
      <div className="strip-toolbar" role="group" aria-label="Timeline zoom and layout">
        {[1, 2, 4].map(zoom => <button key={zoom} type="button" aria-pressed={view.zoom === zoom}
          onClick={() => changeZoom(zoom)}>{zoom}×</button>)}
        <button type="button" title="Zoom in" aria-label="Zoom in" disabled={view.zoom >= MAX_CHART_ZOOM} onClick={() => changeZoom(view.zoom * 1.25)}><Plus size={16} /></button>
        <button type="button" title="Zoom out" aria-label="Zoom out" disabled={view.zoom <= MIN_CHART_ZOOM} onClick={() => changeZoom(view.zoom * 0.8)}><Minus size={16} /></button>
        <button type="button" onClick={() => { setView(FULL_TIMELINE); setHover(null); }}><RotateCcw size={14} /> Reset</button>
        <button type="button" aria-pressed={expanded} onClick={() => setExpanded(value => !value)}>
          {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />} {expanded ? 'Restore Width' : 'Expand Full-Width'}
        </button>
      </div>
    </header>
    <div className="strip-viewport" data-dragging={dragging}>
      <svg ref={graph} className="strip-graph" width="100%" height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`}
        role="group" aria-label="Interactive dive timeline" aria-describedby={help} tabIndex={0}
        onKeyDown={event => {
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault();
            keyboardTime(event.key === 'ArrowLeft' ? -1 : 1);
          } else if (event.key === 'Escape') setHover(null);
        }}
        onPointerDown={event => {
          if (event.button !== 0) return;
          event.currentTarget.focus({ preventScroll: true });
          inspect(event);
          if (view.zoom === 1) return;
          drag.current = { x: event.clientX, view, moved: false };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => {
          const pan = drag.current;
          const distance = pan ? event.clientX - pan.x : 0;
          if (!pan || (!pan.moved && Math.abs(distance) < 4)) { inspect(event); return; }
          pan.moved = true;
          setDragging(true);
          setHover(null);
          setView(panTimeline(pan.view, distance, duration, right - left));
        }}
        onLostPointerCapture={() => { drag.current = null; setDragging(false); }}
        onPointerLeave={event => { if (!drag.current && event.pointerType !== 'touch') setHover(null); }}
      >
        <defs><clipPath id={clipping}><rect x={left} y="12" width={right - left} height="249" /></clipPath></defs>
        {LANES.map(lane => <g key={lane.name}>
          <rect className="strip-lane" x={left} y={lane.top} width={right - left} height={lane.height} rx="3" />
          <text className="strip-lane-title" x={left + 8} y={lane.top + 15}>{lane.name}</text>
        </g>)}
        {Array.from({ length: ticks + 1 }, (_, index) => {
          const t = Math.min(duration, view.start + index / ticks * timelineSpan(view, duration));
          const x = left + index / ticks * (right - left);
          return <g key={index}>
            <line className="strip-gridline" x1={x} x2={x} y1="29" y2="260" />
            <text className="strip-tick" x={x} y="278" textAnchor={index === 0 ? 'start' : index === ticks ? 'end' : 'middle'}>{seconds(t)}</text>
          </g>;
        })}
        <g clipPath={`url(#${clipping})`}>
          <path fill={CHART_LEGEND.ACOUSTIC.color} opacity={exclusive && legend !== 'ACOUSTIC' ? 0.03 : 0.13} d={paths.envelope} />
          {log.restingBpm != null && <line x1={left} x2={right} y1={valueY.PULSE(log.restingBpm)} y2={valueY.PULSE(log.restingBpm)}
            stroke="#699887" strokeDasharray="3 5" opacity="0.64" />}
          {METRICS.map((metric, index) => <path key={metric} data-series={metric} fill="none" stroke={CHART_LEGEND[metric].color}
            strokeWidth={legend === metric ? 3 : 1.8} strokeDasharray={metric === 'ALTITUDE' ? '4 3' : undefined}
            opacity={exclusive && legend !== metric ? 0.24 : 1} d={paths.traces[index]} />)}
          <path fill="none" stroke={CHART_LEGEND.ROUTE.color} strokeWidth={legend === 'ROUTE' ? 2.2 : 1}
            strokeDasharray="1 4" opacity={exclusive && legend !== 'ROUTE' ? 0.19 : 0.74} d={paths.side} />
          {layoutPins.map(({ event, x, index, y }) => {
            const pin = CHART_LEGEND[event.type];
            const selected = hover?.event === event || legend === event.type;
            return <g key={index} opacity={exclusive && !selected ? 0.28 : 1}>
              <line x1={x} x2={x} y1={y} y2="260" stroke={pin.color} strokeDasharray="2 5" strokeOpacity={selected ? 0.85 : 0.26} />
              <circle data-pin={index} cx={x} cy={y} r={selected ? 5.5 : 4.3} fill={pin.color} stroke="#061812" strokeWidth="1.2">
                <title>{pin.title} · {clock(event.t)}</title>
              </circle>
            </g>;
          })}
          {hoveredX !== null && <>
            <line className="strip-crosshair" x1={hoveredX} x2={hoveredX} y1="13" y2="260" />
            {hover?.track && <circle pointerEvents="none" cx={hoveredX} cy={lateralY(hover.track.y)} r="2.5"
              fill={CHART_LEGEND.ROUTE.color} stroke="#071611" />}
            {METRICS.map(metric => {
              const value = points[metric];
              return value == null ? null : <circle key={metric} pointerEvents="none" cx={hoveredX} cy={valueY[metric](value)}
                r="3.5" fill={CHART_LEGEND[metric].color} stroke="#071611" />;
            })}
          </>}
        </g>
      </svg>
      {(hover || legend) && <aside className="strip-tooltip" data-side={hoveredX != null && hoveredX > width / 2 ? 'start' : 'end'} role="tooltip">
        <ExactReadout hit={hover} legend={legend ?? (hover ? curve : null)} />
        {hover && <p className="strip-delta">ΔBPM {delta === null ? '—' : `${delta > 0 ? '+' : ''}${delta} from baseline`}</p>}
      </aside>}
    </div>
    <figcaption className="strip-caption">
      <div className="strip-legend" role="group" aria-label="Series and event legend">
        {[...METRICS, ...DIVE_EVENT_TYPES].map(key => <button key={key} type="button" data-legend={key}
          onFocus={() => setLegendFocus(key)} onBlur={() => setLegendFocus(null)}
          onPointerEnter={() => setLegendHover(key)} onPointerLeave={() => setLegendHover(null)}>
          <span style={{ backgroundColor: CHART_LEGEND[key].color }} aria-hidden="true" />{CHART_LEGEND[key].title}
        </button>)}
      </div>
      <p id={help} className="strip-help">Scroll to zoom · Drag to pan · Arrow keys inspect samples</p>
      <output className="strip-range" data-zoom={view.zoom} data-start={view.start}>
        {Number(view.zoom.toFixed(2))}× · {seconds(view.start)}–{seconds(Math.min(duration, windowEnd))}
      </output>
    </figcaption>
    {hover && <p className="strip-sr-only" role="status">
      {clock(hover.t)}; {hover.event ? CHART_LEGEND[hover.event.type].title : 'sample'}; altitude {unit(hover.track?.z, ' metres')};
      {' '}pulse {unit(pulse, ' BPM')}; breath variation {unit(hover.bio?.breathStd)}
    </p>}
  </figure>;
}
