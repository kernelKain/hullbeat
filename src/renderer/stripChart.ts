import { CAMPAIGN_LEVELS } from '../engine/campaign';
import { canyonLength, canyonOuterHalfWidthAt, sectorStart } from '../engine/canyonNetwork';
import { centerY } from '../engine/predatorAi';
import type { DiveEventType, DiveOutcome, DiveSessionLog } from '../shared/contracts';

export const STRIP_WIDTH = 1600;
export const STRIP_HEIGHT = 900;

const CAVITY = '#07110d';
const GRID = '#122920';
const RULE = '#335747';
const MINT = '#4fffb0';
const ICE = '#7edce8';
const INK = '#9adbc0';
const CREAM = '#e5d7bf';
const AMBER = '#ffb84d';
const RED = '#ff5c5c';
const FONT = '"JetBrains Mono", "DejaVu Sans Mono", monospace';
const MAP = { left: 102, right: 1502, top: 163, bottom: 479 };
const STRIPS = { left: 274, right: 1502, pulseTop: 581, pulseBottom: 687, breathTop: 703, breathBottom: 815 };
const OUTCOME_COLOR: Record<DiveOutcome, string> = { EXTRACTED: MINT, HULL_BREACH: RED, O2_DEPLETED: AMBER, ABORTED: INK };
const EVENT_STYLE = {
  PING: ['PING', MINT], DECOY_WHISPER: ['DECOY WHISPER', AMBER], DEGRADED: ['DEGRADED', AMBER],
  CLOSE_CALL: ['CLOSE CALL', RED], BREACH: ['BREACH', RED],
  CHECKPOINT: ['CHECKPOINT', '#f5dd81'], SILENT_GATE: ['SILENT GATE', '#a8a9ff'],
} satisfies Record<DiveEventType, [string, string]>;
const LEGEND = ['PING', 'DECOY_WHISPER', 'DEGRADED', 'CLOSE_CALL', 'BREACH', 'CHECKPOINT', 'SILENT_GATE'] as const;
const SECTORS = ['THE SHELF', 'THE NARROWS', 'HADAL GATE'] as const;

type ChartOptions = { synthetic?: boolean };
type Ctx = CanvasRenderingContext2D;

function cap(value: number, min: number, max: number) {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min;
}

function text(ctx: Ctx, label: string, x: number, y: number, color = INK, size = 14, weight = 600) {
  ctx.font = `${weight} ${size}px ${FONT}`;
  ctx.fillStyle = color;
  ctx.fillText(label, x, y);
}

function line(ctx: Ctx, x: number, y: number, toX: number, toY: number, color: string, width = 1) {
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(toX, toY);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

function box(ctx: Ctx, x: number, y: number, w: number, h: number, fill: string, stroke: string) {
  ctx.fillStyle = fill;
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
}

function pill(ctx: Ctx, label: string, x: number, y: number, color: string) {
  ctx.font = `700 13px ${FONT}`;
  const width = Math.ceil(ctx.measureText(label).width) + 21;
  box(ctx, x, y, width, 25, '#14231c', color);
  text(ctx, label, x + 10, y + 18, color, 13, 700);
  return width;
}

export function formatDiveDuration(durationSec: number): string {
  const sec = Number.isFinite(durationSec) ? Math.max(0, Math.floor(durationSec)) : 0;
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
}

function marker(ctx: Ctx, type: DiveEventType, x: number, y: number, size = 8) {
  const [, color] = EVENT_STYLE[type];
  ctx.save();
  ctx.translate(x, y);
  // The dark backplate keeps symbols legible where the route and envelope cross.
  ctx.beginPath();
  ctx.arc(0, 0, size + 3, 0, Math.PI * 2);
  ctx.fillStyle = CAVITY;
  ctx.fill();
  ctx.fillStyle = ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.beginPath();
  switch (type) {
    case 'PING':
      ctx.moveTo(0, -size); ctx.lineTo(size, 0); ctx.lineTo(0, size); ctx.lineTo(-size, 0);
      ctx.closePath(); ctx.fill(); break;
    case 'DECOY_WHISPER':
      ctx.arc(0, 0, size, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.arc(0, 0, size * 0.4, 0, Math.PI * 2); ctx.fill(); break;
    case 'DEGRADED':
      ctx.fillRect(-size * 0.64, -size * 0.64, size * 1.28, size * 1.28); break;
    case 'CLOSE_CALL':
      ctx.moveTo(0, -size); ctx.lineTo(size, size * 0.7); ctx.lineTo(-size, size * 0.7);
      ctx.closePath(); ctx.fill(); break;
    case 'BREACH':
      ctx.moveTo(-size, -size); ctx.lineTo(size, size);
      ctx.moveTo(-size, size); ctx.lineTo(size, -size); ctx.stroke(); break;
    case 'CHECKPOINT':
      ctx.strokeRect(-size * 0.7, -size * 0.7, size * 1.4, size * 1.4); break;
    case 'SILENT_GATE':
      ctx.arc(0, 0, size * 0.75, 0, Math.PI * 2); ctx.stroke(); break;
  }
  ctx.restore();
}

function header(ctx: Ctx, log: DiveSessionLog, synthetic: boolean) {
  text(ctx, 'HULLBEAT // NAVAL SONAR STRIP CHART', 43, 53, CREAM, 31, 800);
  const stamp = new Date(log.startedAtIso);
  text(ctx, `${Number.isFinite(stamp.valueOf()) ? stamp.toISOString().slice(0, 19).replace('T', ' ') + ' UTC' : 'UTC UNAVAILABLE'}    ·    ${formatDiveDuration(log.durationSec)}    ·    SECTOR 0${log.sectorReached} / 03`, 45, 91);
  const width = pill(ctx, log.outcome.replaceAll('_', ' '), 831, 73, OUTCOME_COLOR[log.outcome]);
  if (synthetic || log.synthetic) pill(ctx, 'FIXTURE SIMULATION', 846 + width, 73, AMBER);
  else if (log.assisted || log.unranked) pill(ctx, 'UNRANKED', 846 + width, 73, AMBER);
  box(ctx, 1305, 20, 250, 83, '#0c2118', CREAM);
  ctx.strokeRect(1310.5, 25.5, 239, 72);
  ctx.textAlign = 'center';
  if (log.composure) {
    line(ctx, 1430, 28, 1430, 96, RULE);
    text(ctx, 'COMPOSURE', 1489, 46, INK, 13, 700);
    text(ctx, log.composure.grade, 1489, 87, ICE, 38, 800);
  }
  const gradeX = log.composure ? 1370 : 1430;
  text(ctx, log.composure ? 'SILENT RUN' : 'SILENT RUNNING GRADE', gradeX, 46, INK, 14, 700);
  text(ctx, log.silentRunningGrade, gradeX, 87, log.silentRunningGrade === 'BREACH' ? RED : MINT,
    log.silentRunningGrade === 'BREACH' && log.composure ? 24 : 38, 800);
  ctx.textAlign = 'left';
  line(ctx, 32, 112.5, 1568, 112.5, RULE);
}

const mapY = (y: number) => MAP.top + (cap(y, -220, 220) + 220) / 440 * (MAP.bottom - MAP.top);

function wallTrace(ctx: Ctx, side: -1 | 1, edgeOffset: number, mapX: (x: number) => number, levelId: DiveSessionLog['levelId']) {
  const length = canyonLength(levelId);
  for (let i = 0; i <= 300; i += 1) {
    const x = i * length / 300;
    const center = centerY(x);
    const width = canyonOuterHalfWidthAt(x, levelId);
    const y = center + side * (width + edgeOffset + (edgeOffset ? 4 * Math.sin(x / 43 + edgeOffset) : 0));
    if (i === 0) ctx.moveTo(mapX(x), mapY(y));
    else ctx.lineTo(mapX(x), mapY(y));
  }
}

function drawMap(ctx: Ctx, log: DiveSessionLog) {
  const { left, right, top, bottom } = MAP;
  const length = canyonLength(log.levelId);
  const mapX = (x: number) => left + cap(x, 0, length) / length * (right - left);
  box(ctx, 32, 122, 1536, 414, '#0a1913', RULE);
  for (const [index, sector] of SECTORS.entries()) {
    const x = mapX(index * length / 3);
    text(ctx, `0${index + 1} /`, x + 11, 148, MINT, 13, 800);
    text(ctx, sector, x + 62, 148, CREAM, 17, 800);
  }
  ctx.save();
  ctx.beginPath(); ctx.rect(left, top, right - left, bottom - top); ctx.clip();
  ctx.fillStyle = '#081811';
  ctx.fillRect(left, top, right - left, bottom - top);
  for (let x = 0; x <= length; x += 125) line(ctx, mapX(x), top, mapX(x), bottom, GRID);
  for (let y = -200; y <= 200; y += 50) line(ctx, left, mapY(y), right, mapY(y), GRID);
  for (const side of [-1, 1] as const) {
    ctx.beginPath();
    wallTrace(ctx, side, 0, mapX, log.levelId);
    ctx.lineTo(right, side < 0 ? top : bottom);
    ctx.lineTo(left, side < 0 ? top : bottom);
    ctx.closePath();
    ctx.fillStyle = '#142b1f';
    ctx.fill();
    for (let band = 1; band <= 6; band += 1) {
      ctx.beginPath();
      wallTrace(ctx, side, band * 11, mapX, log.levelId);
      ctx.strokeStyle = band % 2 ? '#294e3b' : '#1b392a';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.beginPath(); wallTrace(ctx, side, 0, mapX, log.levelId); ctx.strokeStyle = '#619e81'; ctx.lineWidth = 1.7; ctx.stroke();
  }
  const route = log.track;
  const start = route[0];
  if (start) {
    ctx.beginPath();
    ctx.moveTo(mapX(start.x), mapY(start.y - start.ringR));
    for (const p of route) ctx.lineTo(mapX(p.x), mapY(p.y - p.ringR));
    for (let i = route.length - 1; i >= 0; i -= 1) {
      const p = route[i];
      if (p) ctx.lineTo(mapX(p.x), mapY(p.y + p.ringR));
    }
    ctx.closePath();
    ctx.fillStyle = '#4fffb032';
    ctx.fill();
  }
  ctx.setLineDash([7, 7]);
  for (const id of [2, 3] as const) {
    const x = mapX(sectorStart(id, log.levelId));
    line(ctx, x, top, x, bottom, '#78ae92', 1.35);
  }
  ctx.setLineDash([]);
  let previous = start;
  for (const p of route) {
    if (previous) line(ctx, mapX(previous.x), mapY(previous.y), mapX(p.x), mapY(p.y),
      p.ringR >= 120 ? RED : p.ringR >= 65 ? AMBER : MINT, 3);
    previous = p;
  }
  ctx.restore();
  ctx.strokeStyle = RULE; ctx.lineWidth = 1; ctx.strokeRect(left, top, right - left, bottom - top);
  if (start) {
    ctx.fillStyle = MINT;
    ctx.fillRect(mapX(start.x) - 2, mapY(start.y) - 2, 4, 4);
  } else text(ctx, 'NO TRACK RECORDED', left + 18, bottom - 18, INK);
  for (const e of log.events) marker(ctx, e.type, mapX(e.x), mapY(e.y));
  const beaconY = mapY(centerY(length));
  ctx.beginPath(); ctx.arc(right, beaconY, 9, 0, Math.PI * 2); ctx.strokeStyle = CREAM; ctx.lineWidth = 2; ctx.stroke();
  ctx.beginPath(); ctx.arc(right, beaconY, 3, 0, Math.PI * 2); ctx.fillStyle = MINT; ctx.fill();
  text(ctx, 'EXTRACTION BEACON', right - 175, beaconY - 16, CREAM, 12, 750);
  for (const y of [-200, 0, 200]) text(ctx, `${y}m`, 45, mapY(y) + 4, INK, 12);
  ctx.textAlign = 'center';
  const increment = length <= 3600 ? 500 : 1000;
  for (let x = 0; x < length - increment / 3; x += increment) text(ctx, `${x}m`, mapX(x), 495, INK, 12);
  text(ctx, `${length}m`, mapX(length), 495, INK, 12);
  ctx.textAlign = 'left';
  let keyX = 116;
  for (const type of LEGEND) {
    const [label] = EVENT_STYLE[type];
    marker(ctx, type, keyX, 518, 6);
    text(ctx, label, keyX + 13, 523, CREAM, 12);
    keyX += 31 + ctx.measureText(label).width;
  }
  line(ctx, 1006, 518, 1031, 518, MINT, 3); text(ctx, 'QUIET', 1038, 523, INK, 12);
  line(ctx, 1112, 518, 1137, 518, AMBER, 3); text(ctx, 'ELEVATED', 1144, 523, INK, 12);
  line(ctx, 1244, 518, 1269, 518, RED, 3); text(ctx, 'HIGH', 1276, 523, INK, 12);
  box(ctx, 1345, 511, 20, 12, '#214834', '#569077'); text(ctx, 'ACOUSTIC ENVELOPE', 1372, 523, INK, 12);
}

function telemetry(ctx: Ctx, log: DiveSessionLog) {
  const { left, right, pulseTop, pulseBottom, breathTop, breathBottom } = STRIPS;
  const duration = Number.isFinite(log.durationSec) ? Math.max(0, log.durationSec) : 0;
  const timeX = (t: number) => left + cap(t / (duration || 1), 0, 1) * (right - left);
  box(ctx, 32, 552, 1536, 290, '#0a1913', RULE);
  box(ctx, left, pulseTop, right - left, pulseBottom - pulseTop, '#081811', RULE);
  box(ctx, left, breathTop, right - left, breathBottom - breathTop, '#081811', RULE);
  const timeSteps = Math.min(8, Math.floor(duration));
  ctx.textAlign = 'center';
  for (let i = 0; i <= timeSteps; i += 1) {
    const t = i / (timeSteps || 1) * duration;
    const x = timeX(t);
    line(ctx, x, pulseTop, x, breathBottom, GRID);
    text(ctx, formatDiveDuration(t), x, 832, INK, 11);
  }
  ctx.textAlign = 'left';
  for (const [top, bottom] of [[pulseTop, pulseBottom], [breathTop, breathBottom]] as const) {
    for (let i = 1; i < 4; i += 1) {
      const y = top + (bottom - top) * i / 4;
      line(ctx, left, y, right, y, GRID);
    }
  }
  text(ctx, 'HEART RATE (BPM)', 48, 603, MINT, 16, 800);
  text(ctx, 'RESPIRATION STABILITY', 48, 726, ICE, 14, 800);
  text(ctx, '/ BALLAST', 48, 745, ICE, 14, 800);
  pill(ctx, `PEAK +${log.peakDeltaBpm} ΔBPM`, 48, 617, INK);
  const pulseValues = log.bioSeries.flatMap(({ bpm }) => bpm !== null && Number.isFinite(bpm) ? [bpm] : []);
  const resting = log.restingBpm;
  if (resting !== null && Number.isFinite(resting)) pulseValues.push(resting);
  const pulseMin = cap(Math.min(60, ...pulseValues) - 4, 0, 180);
  const pulseMax = cap(Math.max(80, ...pulseValues) + 4, pulseMin + 10, 190);
  const breathMax = cap(Math.max(0.8, ...log.bioSeries.map(({ breathStd }) => cap(breathStd ?? 0, 0, 1e6))), 0.8, 1e6);
  const pulseY = (v: number) => pulseBottom - 7 - cap((v - pulseMin) / (pulseMax - pulseMin), 0, 1) * (pulseBottom - pulseTop - 14);
  const breathY = (v: number) => breathBottom - 7 - cap(v / breathMax, 0, 1) * (breathBottom - breathTop - 14);
  if (resting !== null && Number.isFinite(resting)) {
    ctx.setLineDash([5, 6]);
    line(ctx, left, pulseY(resting), right, pulseY(resting), '#76a991');
    ctx.setLineDash([]);
    text(ctx, `RESTING ${resting} BPM`, 48, 667, INK, 13);
  }
  let degradedStart: number | null = null;
  function shadeDegraded(end: number) {
    if (degradedStart === null) return;
    const x = timeX(degradedStart);
    const w = Math.min(right - x, Math.max(2, timeX(end) - x));
    ctx.fillStyle = '#ffb84d2d';
    ctx.fillRect(x, breathTop, w, breathBottom - breathTop);
    text(ctx, 'PULSE + ACOUSTIC', Math.min(x + 6, right - 136), breathTop + 17, AMBER, 11, 700);
    degradedStart = null;
  }
  for (const s of log.bioSeries) {
    if (s.mode === 'PULSE_ACOUSTIC_DEGRADED') degradedStart ??= s.t;
    else shadeDegraded(s.t);
  }
  shadeDegraded(duration);
  ctx.setLineDash([3, 6]);
  for (const event of log.events) {
    const x = timeX(event.t);
    line(ctx, x, pulseTop, x, breathBottom, `${EVENT_STYLE[event.type][1]}85`);
  }
  ctx.setLineDash([]);
  for (const e of log.events) marker(ctx, e.type, timeX(e.t), pulseTop, 4);

  function series(key: 'bpm' | 'breathStd', y: (n: number) => number, color: string) {
    let previous: { x: number; y: number } | null = null;
    for (const sample of log.bioSeries) {
      const value = sample[key];
      if (value === null || !Number.isFinite(value)) { previous = null; continue; }
      const point = { x: timeX(sample.t), y: y(value) };
      if (previous) line(ctx, previous.x, previous.y, point.x, point.y, color, 2.1);
      else {
        ctx.fillStyle = color;
        ctx.fillRect(point.x - 1.5, point.y - 1.5, 3, 3);
      }
      previous = point;
    }
  }
  series('bpm', pulseY, MINT);
  series('breathStd', breathY, ICE);
  text(ctx, 'TIME SINCE DIVE START', 48, 832, INK, 11);
}

export function drawStripChart(ctx: Ctx, log: DiveSessionLog, options: ChartOptions = {}): void {
  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  box(ctx, 0, 0, STRIP_WIDTH, STRIP_HEIGHT, CAVITY, CREAM);
  ctx.strokeStyle = '#957f61'; ctx.strokeRect(7.5, 7.5, STRIP_WIDTH - 15, STRIP_HEIGHT - 15);
  header(ctx, log, options.synthetic === true);
  drawMap(ctx, log);
  telemetry(ctx, log);
  line(ctx, 32, 851.5, 1568, 851.5, RULE);
  text(ctx, 'LOCAL PHYSIOLOGICAL LOG · SCHEMA v1.0 · ZERO VIDEO FRAMES STORED · NON-MEDICAL INTERACTIVE GAME', 42, 876, CREAM, 13, 700);
  if (log.composure) {
    const c = log.composure;
    ctx.textAlign = 'right';
    const gateCount = log.levelId ? CAMPAIGN_LEVELS[log.levelId].gateXs.length : 3;
    text(ctx, `CALM ${c.calmSeconds}s · GATES ${c.silentGates}/${gateCount} · CACHES ${c.voiceCaches}/3 · ECHO ${c.deepEchoPings} · DEAD SILENT ${c.deadSilentUses}`,
      1558, 876, ICE, 12, 700);
  }
  ctx.restore();
}

export function renderStripChartPng(log: DiveSessionLog, options?: ChartOptions): string {
  const canvas = document.createElement('canvas');
  canvas.width = STRIP_WIDTH;
  canvas.height = STRIP_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('The chart export canvas is unavailable.');
  drawStripChart(ctx, log, options);
  return canvas.toDataURL('image/png');
}
