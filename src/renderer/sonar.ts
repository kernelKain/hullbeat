import type { LevelId } from '../engine/campaign';
import { canyonBoundsAt, canyonForks, canyonOuterHalfWidthAt, sectorStart, type CanyonRoad } from '../engine/canyonNetwork';
import { centerY, type Point } from '../engine/predatorAi';
import type { DiveState } from '../engine/stealthEngine';
import type { ConsoleFrame } from './fixtureDive';

const TAU = Math.PI * 2;
const MINT = '#4fffb0';
const AMBER = '#ffbf68';
const RED = '#ff665e';

type Projection = { x: (world: number) => number; y: (world: number) => number; scale: number; levelId?: LevelId };

function hash(seed: number): number {
  let n = Math.imul(seed ^ 0x47a831b2, 0x45d9f3b);
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function line(ctx: CanvasRenderingContext2D, x: number, y: number, toX: number, toY: number) {
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(toX, toY);
  ctx.stroke();
}

function circle(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number) {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, TAU);
}

function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string) {
  ctx.font = '600 9px "JetBrains Mono", "DejaVu Sans Mono", monospace';
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

function grid(ctx: CanvasRenderingContext2D, w: number, h: number, p: Projection, player: Point, t: number) {
  const minor = 25 * p.scale;
  const major = minor * 4;
  const mod = (n: number, d: number) => ((n % d) + d) % d;
  const offsetX = p.x(0);
  const offsetY = p.y(0);
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = mod(offsetX, minor); x < w; x += minor) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
  for (let y = mod(offsetY, minor); y < h; y += minor) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
  ctx.strokeStyle = '#23584145';
  ctx.stroke();
  ctx.beginPath();
  for (let x = mod(offsetX, major); x < w; x += major) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
  for (let y = mod(offsetY, major); y < h; y += major) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
  ctx.strokeStyle = '#37876452';
  ctx.stroke();
  ctx.beginPath();
  for (let x = mod(offsetX, major); x < w; x += major) {
    for (let y = mod(offsetY, major); y < h; y += major) {
      ctx.moveTo(x - 3, y); ctx.lineTo(x + 3, y);
      ctx.moveTo(x, y - 3); ctx.lineTo(x, y + 3);
    }
  }
  ctx.strokeStyle = '#74c5a955';
  ctx.stroke();

  const start = Math.floor((player.x - w / p.scale) / 26);
  const end = Math.ceil((player.x + w / p.scale) / 26);
  const dim = new Path2D();
  const bright = new Path2D();
  for (let i = start; i < end; i += 1) {
    for (let j = -10; j <= 10; j += 1) {
      const n = hash(i * 107 + j * 3391);
      if (n < 0.79) continue;
      const x = p.x(i * 26 + n * 24 + 3 * Math.sin(t * 0.29 + n * 13));
      const y = p.y(j * 27 + 22 * hash(i * 193 + j * 51));
      if (n > 0.97) bright.rect(x, y, 1.5, 1.5);
      else dim.rect(x, y, 0.75, 0.75);
    }
  }
  ctx.fillStyle = '#4b9d7969';
  ctx.fill(dim);
  ctx.fillStyle = '#a2f2cf69';
  ctx.fill(bright);
}

function coast(world: number, side: number, levelId?: LevelId): number {
  return centerY(world) + side * canyonOuterHalfWidthAt(world, levelId);
}

function drawLand(
  ctx: CanvasRenderingContext2D, w: number, h: number, p: Projection, player: Point, side: number, ping: number,
) {
  const from = Math.floor((player.x - 0.36 * w / p.scale) / 5) * 5 - 5;
  const to = from + w / p.scale + 15;
  const samples: { x: number; px: number; edge: number }[] = [];
  const sample = (x: number) => ({ x, px: p.x(x), edge: coast(x, side, p.levelId) });
  const boundaries = [sectorStart(2, p.levelId), sectorStart(3, p.levelId)];
  for (let x = from; x <= to; x += 5) {
    for (const boundary of boundaries) {
      if (boundary > x - 5 && boundary <= x) samples.push(sample(boundary - 0.001), sample(boundary));
    }
    samples.push(sample(x));
  }
  const shore = new Path2D();
  samples.forEach(({ px, edge }, i) => {
    if (!i) shore.moveTo(px, p.y(edge));
    else shore.lineTo(px, p.y(edge));
  });
  const land = new Path2D(shore);
  land.lineTo(w + 20, side < 0 ? -2 : h + 2);
  land.lineTo(-20, side < 0 ? -2 : h + 2);
  land.closePath();

  ctx.save();
  ctx.clip(land);
  const shade = ctx.createLinearGradient(0, side < 0 ? 0 : h, 0, h * 0.5);
  shade.addColorStop(0, '#0e2419');
  shade.addColorStop(0.5, '#102f20');
  shade.addColorStop(1, '#174835');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, w, h);

  const major = new Path2D();
  const near = new Path2D();
  const far = new Path2D();
  for (let band = 1; band <= 19; band += 1) {
    const path = band % 4 === 0 ? major : band < 5 ? near : far;
    const amplitude = Math.min(1.5, band * 0.42);
    const depth = band * 5.9;
    let first = true;
    for (const { x, px, edge } of samples) {
      const ripple = Math.sin(x * 0.044 + band * 0.68) * 3.8
        + Math.sin(x * 0.103 - band * 0.43) * 2.1 + Math.sin(x * 0.018 + band * 0.27) * 5.8
        + Math.sin(x * 0.287 + band * 0.52) * 0.85;
      const y = p.y(edge + side * (depth + ripple * amplitude));
      if (first) path.moveTo(px, y);
      else path.lineTo(px, y);
      first = false;
    }
  }
  ctx.lineWidth = 0.65;
  ctx.strokeStyle = '#4594725e';
  ctx.stroke(far);
  ctx.strokeStyle = '#5bae8a78';
  ctx.stroke(near);
  ctx.lineWidth = 1.1;
  ctx.strokeStyle = '#75bea17a';
  ctx.stroke(major);

  const dim = new Path2D();
  const bright = new Path2D();
  ctx.beginPath();
  for (let i = Math.floor(from / 12); i <= Math.ceil(to / 12); i += 1) {
    const wx = i * 12;
    const cy = coast(wx, side, p.levelId);
    for (let j = 1; j <= 14; j += 1) {
      const value = hash(i * 3037 + j * 107 + side * 1201);
      if (value < 0.44) continue;
      const px = p.x(wx + hash(i * 17 + j * 19) * 12);
      const py = p.y(cy + side * (j * 6 + value * 4));
      if (py < -2 || py > h + 2) continue;
      if (value > 0.89) bright.rect(px, py, value > 0.93 ? 1.7 : 0.8, value > 0.93 ? 1.15 : 0.8);
      else dim.rect(px, py, 0.8, 0.8);
      if (j % 4 === 0 && value > 0.85) {
        ctx.moveTo(px, py);
        ctx.lineTo(px + 6, py - side * 2.5);
      }
    }
  }
  ctx.fillStyle = '#438c6a8f';
  ctx.fill(dim);
  ctx.fillStyle = '#aadcc183';
  ctx.fill(bright);
  ctx.strokeStyle = '#83bb9360';
  ctx.lineWidth = 0.7;
  ctx.stroke();
  ctx.restore();

  ctx.strokeStyle = ping ? `rgba(107,255,195,${0.22 + ping * 0.37})` : '#4aac8352';
  ctx.lineWidth = 5;
  ctx.stroke(shore);
  ctx.strokeStyle = ping ? '#b5ffdc' : '#83e8bc';
  ctx.lineWidth = 1.35;
  ctx.stroke(shore);
}

function drawForks(
  ctx: CanvasRenderingContext2D, w: number, h: number, p: Projection, road: CanyonRoad | null, ping: number,
) {
  ctx.save();
  for (const fork of canyonForks(p.levelId)) {
    if (p.x(fork.startX) > w || p.x(fork.endX) < 0) continue;
    const steps = 48;
    const at = (i: number) => fork.startX + (fork.endX - fork.startX) * i / steps;
    const outline = (scale: number) => {
      const island = new Path2D();
      island.moveTo(p.x(fork.startX), p.y(fork.islandCenterY(fork.startX)));
      for (let i = 1; i <= steps; i += 1) {
        const x = at(i);
        island.lineTo(p.x(x), p.y(fork.islandCenterY(x) - scale * fork.islandHalfWidthAt(x)));
      }
      for (let i = steps - 1; i >= 0; i -= 1) {
        const x = at(i);
        island.lineTo(p.x(x), p.y(fork.islandCenterY(x) + scale * fork.islandHalfWidthAt(x)));
      }
      island.closePath();
      return island;
    };

    const island = outline(1);
    ctx.fillStyle = '#14382b';
    ctx.fill(island);
    ctx.strokeStyle = ping ? '#b5ffdc' : '#83e8bc';
    ctx.lineWidth = 1.4;
    ctx.stroke(island);
    ctx.lineWidth = 0.8;
    ctx.strokeStyle = '#5caa8b9a';
    ctx.stroke(outline(0.74));
    ctx.stroke(outline(0.46));

    for (const [branch, guide, color] of [
      [fork.north, fork.northCenterY, '#87dbc4'],
      [fork.south, fork.southCenterY, '#ffc57e'],
    ] as const) {
      const isActive = road === branch;
      ctx.strokeStyle = isActive ? color : `${color}80`;
      ctx.lineWidth = isActive ? 1.5 : 1;
      ctx.setLineDash([5, 5]);
      ctx.beginPath();
      ctx.moveTo(p.x(fork.startX), p.y(guide(fork.startX)));
      for (let i = 1; i <= steps; i += 1) ctx.lineTo(p.x(at(i)), p.y(guide(at(i))));
      ctx.stroke();
      ctx.setLineDash([]);

      const anchor = at(steps / 2);
      const x = p.x(anchor), y = p.y(guide(anchor)) - 8;
      if (x >= 8 && x <= w - 8 && y >= 12 && y <= h - 8) {
        const title = w >= 625 && h >= 250 ? `${branch.side} · ${branch.name}` : branch.side;
        ctx.font = '600 9px "JetBrains Mono", "DejaVu Sans Mono", monospace';
        const width = ctx.measureText(title).width;
        const left = Math.max(5, Math.min(w - width - 5, x - width / 2));
        ctx.fillStyle = '#081a12e8';
        ctx.fillRect(left - 3, y - 9, width + 6, 12);
        label(ctx, title, left, y, color);
      }
    }
  }
  ctx.restore();
}

function sweepBeam(
  ctx: CanvasRenderingContext2D, x: number, y: number, r: number, time: number, reduced: boolean,
) {
  const sweep = reduced ? -0.76 : time * 0.72;
  ctx.save();
  const beam = ctx.createConicGradient(sweep - 0.96, x, y);
  beam.addColorStop(0, '#55ffba00');
  beam.addColorStop(0.08, '#36f6ac10');
  beam.addColorStop(0.151, '#6effc340');
  beam.addColorStop(0.153, '#55ffba00');
  beam.addColorStop(1, '#55ffba00');
  ctx.fillStyle = beam;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.arc(x, y, r, sweep - 0.96, sweep);
  ctx.closePath();
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#8dffc293';
  line(ctx, x, y, x + Math.cos(sweep) * r, y + Math.sin(sweep) * r);
  ctx.restore();
}

interface ReticleCache {
  w: number;
  h: number;
  innerRings: Path2D;
  outerRing: Path2D;
  crosshair: Path2D;
  minorTicks: Path2D;
  majorTicks: Path2D;
  labels: Array<{ text: string; x: number; y: number }>;
  water: CanvasGradient;
}
let reticleCache: ReticleCache | null = null;

function ensureReticleCache(ctx: CanvasRenderingContext2D, w: number, h: number, r: number, scale: number): ReticleCache {
  if (reticleCache?.w === w && reticleCache.h === h) return reticleCache;
  const x = w * 0.36;
  const y = h * 0.50;
  const innerRings = new Path2D();
  const outerRing = new Path2D();
  const labels: Array<{ text: string; x: number; y: number }> = [];
  for (let i = 1; i <= 4; i += 1) {
    const rr = r * i / 4;
    const target = i === 4 ? outerRing : innerRings;
    target.moveTo(x + rr, y);
    target.arc(x, y, rr, 0, TAU);
    if (i > 1 && r > 100) labels.push({ text: `${Math.round(rr / scale)}`, x: x + rr * 0.72 + 3, y: y + rr * 0.70 });
  }
  const crosshair = new Path2D();
  crosshair.moveTo(x - r, y); crosshair.lineTo(x + r, y);
  crosshair.moveTo(x, y - r); crosshair.lineTo(x, y + r);
  const majorTicks = new Path2D();
  const minorTicks = new Path2D();
  for (let deg = 0; deg < 360; deg += 3) {
    const a = deg * Math.PI / 180;
    const len = deg % 30 === 0 ? 11 : deg % 15 === 0 ? 7 : 3;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    const target = deg % 15 === 0 ? majorTicks : minorTicks;
    target.moveTo(x + (r - len) * cos, y + (r - len) * sin);
    target.lineTo(x + r * cos, y + r * sin);
  }
  const water = ctx.createRadialGradient(x, y, 0, x, y, Math.max(w, h) * 0.82);
  water.addColorStop(0, '#102a21');
  water.addColorStop(0.52, '#0b1e18');
  water.addColorStop(1, '#05100d');
  reticleCache = { w, h, innerRings, outerRing, crosshair, minorTicks, majorTicks, labels, water };
  return reticleCache;
}

function drawReticle(ctx: CanvasRenderingContext2D, cache: ReticleCache) {
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#61c89b53';
  ctx.stroke(cache.innerRings);
  ctx.strokeStyle = '#7be7b783';
  ctx.stroke(cache.outerRing);
  for (const item of cache.labels) label(ctx, item.text, item.x, item.y, '#85bcaa');
  ctx.strokeStyle = '#80d8b480';
  ctx.setLineDash([3, 6]);
  ctx.stroke(cache.crosshair);
  ctx.setLineDash([]);
  ctx.strokeStyle = '#68ca9a74';
  ctx.stroke(cache.minorTicks);
  ctx.strokeStyle = '#a1f1cfaf';
  ctx.stroke(cache.majorTicks);
}

function acoustic(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, color: string) {
  const wash = ctx.createRadialGradient(x, y, 0, x, y, Math.max(1, radius));
  wash.addColorStop(0, `${color}06`);
  wash.addColorStop(0.75, `${color}10`);
  wash.addColorStop(1, `${color}29`);
  circle(ctx, x, y, radius);
  ctx.fillStyle = wash;
  ctx.fill();
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = `${color}d0`;
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.setLineDash([]);
}

let submarine: Path2D | undefined;
let submarineRig: Path2D | undefined;
let submarinePanels: Path2D | undefined;
let angler: Path2D | undefined;
let anglerGills: Path2D | undefined;
let anglerTeeth: Path2D | undefined;

function drawSubmarine(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, t: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size, size);
  for (let i = 0; i < 16; i += 1) {
    const offset = ((i * 4.4 + t * 15) % 67 + 67) % 67;
    const radius = 1.5 - offset / 67;
    ctx.fillStyle = `rgba(178,255,224,${0.48 - offset / 190})`;
    circle(ctx, -31 - offset, Math.sin(i * 17.6 + t * 2) * (2 + offset / 8), radius);
    ctx.fill();
  }
  submarine ??= new Path2D('M-29 -4 L-23 -5 L-16 -8 L-6 -9 L-4 -15 L8 -16 L13 -10 L22 -8 Q35 -6 36 0 Q34 8 21 10 L-15 10 Q-24 8 -29 5 L-32 7 L-34 -6 Z');
  const plate = ctx.createLinearGradient(0, -16, 0, 12);
  plate.addColorStop(0, '#edfff2');
  plate.addColorStop(0.55, '#b5ead1');
  plate.addColorStop(1, '#5d9a84');
  ctx.fillStyle = plate;
  ctx.fill(submarine);
  ctx.strokeStyle = '#d9ffee';
  ctx.lineWidth = 0.9;
  ctx.stroke(submarine);
  ctx.strokeStyle = '#b9f5db';
  ctx.lineWidth = 1.6;
  submarineRig ??= new Path2D('M1 -15 L1 -22 L8 -22 M-31 -1 L-37 -1 M-37 -6 Q-41 -1 -37 5');
  ctx.stroke(submarineRig);
  ctx.strokeStyle = '#35695a';
  ctx.lineWidth = 0.8;
  submarinePanels ??= new Path2D('M-27 4 Q1 8 31 4 M-20 -6 L-20 7 M24 -7 L24 7 M-2 -11 L8 -11 M-4 9 L-13 13 L-19 11');
  ctx.stroke(submarinePanels);
  ctx.fillStyle = '#0b2b23';
  for (const port of [-13, -4, 5, 14]) {
    circle(ctx, port, -1, 2);
    ctx.fill();
  }
  ctx.fillStyle = '#f1fff4';
  ctx.fillRect(29, -2, 3, 2);
  ctx.restore();
  ctx.strokeStyle = '#a7f5d6b0';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x - 23, y + 13); ctx.lineTo(x - 23, y + 20); ctx.lineTo(x - 16, y + 20);
  ctx.moveTo(x + 23, y + 13); ctx.lineTo(x + 23, y + 20); ctx.lineTo(x + 16, y + 20);
  ctx.stroke();
  label(ctx, 'YOU', x - 8, y + 32, '#d5ffeb');
}

function drawAngler(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, t: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size, size);
  const aura = ctx.createRadialGradient(0, 0, 10, 0, 0, 70);
  aura.addColorStop(0, '#b7353440');
  aura.addColorStop(1, '#b7353400');
  ctx.fillStyle = aura;
  circle(ctx, 0, 0, 70);
  ctx.fill();
  ctx.strokeStyle = '#f5575869';
  ctx.setLineDash([3, 5]);
  ctx.beginPath();
  ctx.arc(0, 0, 59, 0.92, 4.8);
  ctx.stroke();
  ctx.setLineDash([]);

  const tail = new Path2D(`M18 -8 Q44 -8 54 ${-13 + Math.sin(t * 2.7) * 5}
    Q60 -17 62 -27 Q67 -6 60 4 Q55 9 60 17 Q46 10 42 5 Q28 9 14 13 Z`);
  ctx.fillStyle = '#61262a';
  ctx.strokeStyle = '#e25859';
  ctx.fill(tail);
  ctx.stroke(tail);
  angler ??= new Path2D(`M-51 -8 Q-45 -18 -30 -19 L-22 -20 L-14 -32 L-11 -18 L-4 -29 L2 -16
    L12 -23 L17 -13 Q30 -11 41 -4 Q29 6 15 9 Q6 21 -18 21 Q-36 22 -47 10
    L-35 9 L-22 1 Q-38 -6 -51 -4 L-55 -8 Z`);
  const scutes = ctx.createLinearGradient(0, -26, 0, 22);
  scutes.addColorStop(0, '#b54b4e');
  scutes.addColorStop(0.52, '#7e3034');
  scutes.addColorStop(1, '#39171d');
  ctx.fillStyle = scutes;
  ctx.fill(angler);
  ctx.strokeStyle = '#ff7470';
  ctx.lineWidth = 1.05;
  ctx.stroke(angler);
  ctx.strokeStyle = '#ff9a82b0';
  anglerGills ??= new Path2D('M-43 -12 Q-37 -30 -54 -34 Q-60 -34 -63 -29 M-20 -13 Q3 -13 24 -4 M-16 -9 Q-11 -5 -13 3 M-9 -10 Q-4 -5 -6 3 M-3 -9 Q2 -4 0 2');
  ctx.stroke(anglerGills);
  ctx.fillStyle = '#a94a49';
  const fin = new Path2D(`M-14 3 Q-4 5 7 17 L-13 ${22 + Math.sin(t * 3) * 2} L-8 12 Z`);
  ctx.fill(fin);
  ctx.stroke(fin);
  ctx.fillStyle = '#ffd3b4';
  anglerTeeth ??= new Path2D('M-47 -5 L-43 1 L-40 -4 L-37 3 L-34 -2 L-30 4 L-27 0 Z M-43 10 L-40 4 L-37 8 L-34 3 L-31 5 Z');
  ctx.fill(anglerTeeth);
  ctx.fillStyle = '#ff755e';
  circle(ctx, -63, -29, 2.8);
  ctx.fill();
  ctx.fillStyle = '#ffb694';
  circle(ctx, -27, -9, 2.9);
  ctx.fill();
  ctx.fillStyle = '#fff6c7';
  circle(ctx, -27.4, -9.7, 1.3);
  ctx.fill();
  ctx.restore();
}

function corners(ctx: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number) {
  ctx.strokeStyle = '#ff736d';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const dx of [-1, 1]) {
    for (const dy of [-1, 1]) {
      ctx.moveTo(x + dx * (rx - 7), y + dy * ry);
      ctx.lineTo(x + dx * rx, y + dy * ry);
      ctx.lineTo(x + dx * rx, y + dy * (ry - 7));
    }
  }
  ctx.stroke();
}

function arrow(ctx: CanvasRenderingContext2D, from: Point, to: Point, color: string) {
  const a = Math.atan2(to.y - from.y, to.x - from.x);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  line(ctx, from.x, from.y, to.x, to.y);
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(to.x - Math.cos(a - 0.55) * 8, to.y - Math.sin(a - 0.55) * 8);
  ctx.lineTo(to.x, to.y);
  ctx.lineTo(to.x - Math.cos(a + 0.55) * 8, to.y - Math.sin(a + 0.55) * 8);
  ctx.stroke();
}

function drawFeatures(ctx: CanvasRenderingContext2D, w: number, h: number, p: Projection, dive: DiveState, ping: number) {
  const inView = (x: number, y: number, pad: number) => x >= -pad && x <= w + pad && y >= -pad && y <= h + pad;
  const detailed = w >= 660 && h >= 300;
  ctx.save();
  ctx.lineWidth = 1;
  for (const beacon of dive.supplyBeacons) {
    if (beacon.collected) continue;
    const x = p.x(beacon.x), y = p.y(beacon.y);
    if (!inView(x, y, 12)) continue;
    ctx.strokeStyle = '#83f4ff';
    ctx.strokeRect(x - 5, y - 5, 10, 10);
    line(ctx, x - 3, y, x + 3, y);
    line(ctx, x, y - 3, x, y + 3);
    if (detailed) label(ctx, 'SUPPLY & O₂', x + 9, y - 7, '#83f4ff');
  }
  for (const buoy of dive.checkpointBuoys) {
    const x = p.x(buoy.x), y = p.y(buoy.y);
    if (!inView(x, y, 14)) continue;
    const ink = dive.checkpoint?.id === buoy.id ? '#70ffa6' : '#ffcf79';
    ctx.strokeStyle = ink;
    circle(ctx, x, y, 7);
    ctx.stroke();
    line(ctx, x - 3, y, x + 3, y);
    if (detailed) label(ctx, 'CHECKPOINT', x + 10, y - 7, ink);
  }
  for (const mine of dive.mines) {
    if (mine.triggered) continue;
    const x = p.x(mine.x), y = p.y(mine.y);
    if (!inView(x, y, 13)) continue;
    ctx.strokeStyle = ping > 0 ? '#ff9389' : '#ed8580c7';
    ctx.fillStyle = ping > 0 ? '#ff9389' : '#a74c52';
    const size = ping > 0 ? 5.5 : 4;
    ctx.beginPath();
    ctx.moveTo(x, y - size); ctx.lineTo(x + size, y); ctx.lineTo(x, y + size); ctx.lineTo(x - size, y);
    ctx.closePath();
    ctx.fill();
    const r = Math.max(7, mine.radius * p.scale);
    circle(ctx, x, y, r);
    ctx.stroke();
    ctx.setLineDash([2, 2]);
    line(ctx, x, y + size, x, y + r + 5);
    ctx.setLineDash([]);
    if (detailed && ping > 0) label(ctx, `MINE ${mine.z > 0 ? '+' : ''}${mine.z}m`, x + r + 5, y + 4, '#ff9389');
  }
  for (const pillar of dive.rockPillars) {
    const x = p.x(pillar.x), y = p.y(pillar.y), r = Math.max(4, pillar.radius * p.scale);
    if (!inView(x, y, r)) continue;
    if (pillar.kind === 'ARCH' || pillar.halfHeight !== undefined) {
      const overhead = (pillar.z ?? 14) >= 0;
      ctx.strokeStyle = overhead ? '#8de3cfb0' : '#e8a96cc0';
      ctx.setLineDash([3, 3]);
      circle(ctx, x, y, r);
      ctx.stroke();
      ctx.setLineDash([]);
      if (detailed && ping > 0 && pillar.halfHeight !== undefined) {
        label(ctx, overhead ? 'OVERHEAD' : 'LOW OBSTACLE', x + r + 4, y, overhead ? '#aaf5e0' : '#ffcb91');
      }
    } else {
      ctx.fillStyle = '#163329d0';
      ctx.strokeStyle = '#68ad90';
      circle(ctx, x, y, r);
      ctx.fill();
      ctx.stroke();
    }
  }
  for (const gate of dive.listeningGates) {
    const gx = p.x(gate.x);
    if (gx < -10 || gx > w + 10) continue;
    const { minY, maxY } = canyonBoundsAt(gate.x, dive.levelId);
    const top = p.y(minY);
    const bot = p.y(maxY);
    const aperture = p.y(gate.apertureY);
    const radius = Math.max(3, p.scale * gate.apertureRadius);
    ctx.strokeStyle = '#5a8071';
    ctx.lineWidth = 2;
    line(ctx, gx, top, gx, aperture - radius);
    line(ctx, gx, aperture + radius, gx, bot);
    ctx.strokeStyle = gate.unlocked ? '#4dffb8' : gate.syncProgress > 0 || gate.bypassProgress > 0 ? '#ffb84d' : '#ff5560';
    circle(ctx, gx, aperture, radius);
    ctx.stroke();
    ctx.lineWidth = 1;
    if (detailed) label(ctx, 'BIO-LOCK IRIS', gx + radius + 5, aperture, String(ctx.strokeStyle));
  }
  for (const cache of dive.resonanceCaches) {
    if (cache.unlocked) continue;
    const x = p.x(cache.x), y = p.y(cache.y);
    if (!inView(x, y, 14)) continue;
    ctx.strokeStyle = '#e0a6ff';
    ctx.fillStyle = '#c678ff38';
    circle(ctx, x, y, 6);
    ctx.fill();
    ctx.stroke();
    if (detailed) label(ctx, 'SONIC SEAL VAULT', x + 9, y + 3, '#e0a6ff');
  }
  for (const flare of dive.flares) {
    const x = p.x(flare.x), y = p.y(flare.y);
    if (!inView(x, y, 22)) continue;
    ctx.strokeStyle = '#8ef8ff';
    circle(ctx, x, y, 6);
    ctx.stroke();
    circle(ctx, x, y, 14);
    ctx.strokeStyle = '#69f0ff55';
    ctx.stroke();
    if (detailed) label(ctx, 'FLARE', x + 10, y - 6, '#8ef8ff');
  }
  for (const torp of dive.torpedoes) {
    const x = p.x(torp.x), y = p.y(torp.y);
    if (!inView(x, y, 12)) continue;
    ctx.fillStyle = '#ffd166';
    circle(ctx, x, y, 3.2);
    ctx.fill();
  }
  ctx.restore();
}

export function sonarScale(w: number, h: number): number {
  return Math.min(h / 380, w / 635);
}

export function drawSonar(
  ctx: CanvasRenderingContext2D, w: number, h: number, view: ConsoleFrame, reduced: boolean,
): void {
  if (w < 1 || h < 1) return;
  const { dive } = view;
  const cx = w * 0.36;
  const cy = h * 0.50;
  const scale = sonarScale(w, h);
  const p = {
    x: (x: number) => cx + (x - dive.player.x) * scale,
    y: (y: number) => cy + (y - dive.player.y) * scale,
    scale,
    levelId: dive.levelId,
  };
  const t = reduced ? 0 : view.timeMs / 1000;
  const ping = Math.max(0, Math.min(1, (dive.pingUntilMs - dive.elapsedMs) / 4000));
  const wallPulse = ping ? 0.5 + ping * 0.5 : 0;
  const radius = Math.min(h * 0.42, w * 0.46);
  ctx.save();
  const cached = ensureReticleCache(ctx, w, h, radius, scale);
  ctx.fillStyle = cached.water;
  ctx.fillRect(0, 0, w, h);
  grid(ctx, w, h, p, dive.player, t);
  const deepReveal = dive.blackout?.reveal === 'DEEP_ECHO';
  const terrainPulse = deepReveal ? Math.max(wallPulse, 0.65) : wallPulse;
  drawLand(ctx, w, h, p, dive.player, -1, terrainPulse);
  drawLand(ctx, w, h, p, dive.player, 1, terrainPulse);
  drawForks(ctx, w, h, p, dive.activeRoad, terrainPulse);
  for (const zone of dive.hazards.blackoutZones) {
    const left = Math.max(0, p.x(zone.startX));
    const right = Math.min(w, p.x(zone.endX));
    if (right <= left) continue;
    ctx.fillStyle = deepReveal && zone === dive.blackout?.zone ? '#20c8e22b' : '#0409118c';
    ctx.fillRect(left, 0, right - left, h);
    ctx.strokeStyle = '#5dc5eb62';
    ctx.setLineDash([3, 5]);
    ctx.strokeRect(left, 0, right - left, h);
    ctx.setLineDash([]);
  }
  if (dive.blackout && !deepReveal) {
    const sight = dive.blackout.sightRange * scale;
    const fade = ctx.createRadialGradient(cx, cy, sight * 0.45, cx, cy, sight);
    fade.addColorStop(0, '#04091100');
    fade.addColorStop(1, '#040911bd');
    ctx.fillStyle = fade;
    ctx.fillRect(0, 0, w, h);
  }
  sweepBeam(ctx, cx, cy, radius, t, reduced);
  drawReticle(ctx, cached);
  acoustic(ctx, cx, cy, dive.ringR * scale, dive.cabinNoise ? AMBER : MINT);
  drawFeatures(ctx, w, h, p, dive, ping);

  if (ping && !reduced) {
    circle(ctx, cx, cy, (1 - ping) * Math.max(w, h) + 12);
    ctx.strokeStyle = `rgba(169,255,213,${ping * 0.65})`;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  const beaconX = p.x(dive.lengthM);
  const beaconY = p.y(centerY(dive.lengthM));
  if (beaconX > 18 && beaconX < w - 18) {
    ctx.strokeStyle = '#9affd5b9';
    circle(ctx, beaconX, beaconY, 14);
    ctx.stroke();
    circle(ctx, beaconX, beaconY, 6);
    ctx.stroke();
    ctx.strokeRect(beaconX - 3, beaconY - 3, 6, 6);
    label(ctx, 'BEACON / 03', beaconX - 30, beaconY + 29, '#bdffe4');
  } else if (beaconX >= w - 18 && w > 420) {
    arrow(ctx, { x: w - 61, y: cy + 91 }, { x: w - 19, y: cy + 91 }, '#a8f1d0a0');
  }

  if (dive.echo) {
    const x = p.x(dive.echo.x);
    const y = p.y(dive.echo.y);
    const age = 1 - (dive.echo.expiresMs - dive.elapsedMs) / 5000;
    for (let i = 0; i < 3; i += 1) {
      const phase = reduced ? (i + 1) / 4 : (age * 2 + i / 3) % 1;
      circle(ctx, x, y, 8 + phase * 42);
      ctx.strokeStyle = `rgba(255,189,96,${(1 - phase) * 0.66})`;
      ctx.stroke();
    }
    ctx.strokeStyle = AMBER;
    ctx.strokeRect(x - 3, y - 3, 6, 6);
    const nearPlayer = Math.hypot(x - cx, y - cy) <= 65;
    const labelX = nearPlayer ? x - 32 : x + 10;
    const labelY = (nearPlayer ? Math.min(y, cy) : y) - 34;
    label(ctx, 'DECOY ECHO', labelX, labelY, AMBER);
  }

  const px = p.x(dive.predator.x);
  const py = p.y(dive.predator.y);
  const searchlight = dive.predator.searchlight;
  if (searchlight) {
    const { headingRad, halfAngleRad, range, contact } = searchlight;
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.arc(px, py, range * scale, headingRad - halfAngleRad, headingRad + halfAngleRad);
    ctx.closePath();
    ctx.fillStyle = contact === 'DETECTED' ? '#ff665e36' : '#ffbf6829';
    ctx.strokeStyle = contact === 'DETECTED' ? RED : AMBER;
    ctx.fill();
    ctx.stroke();
  }
  const size = Math.min(1, Math.max(0.64, w / 900));
  const range = Math.round(Math.hypot(dive.player.x - dive.predator.x, dive.player.y - dive.predator.y));
  if (px > 60 * size && px < w - 60 * size && py > 34 && py < h - 42) {
    if (ping) {
      const target = dive.predator.target;
      const dx = target ? p.x(target.x) - px : Math.cos(dive.elapsedMs / 3500) * 83;
      const dy = target ? p.y(target.y) - py : p.y(centerY(dive.predator.x + dx / scale) + 60) - py;
      const length = Math.hypot(dx, dy);
      if (length > 1) {
        const distance = Math.min(92, length);
        arrow(ctx, { x: px, y: py }, { x: px + dx / length * distance, y: py + dy / length * distance }, '#ff8e86');
      }
    }
    drawAngler(ctx, px, py, size, t);
    corners(ctx, px, py, 56 * size, 25 * size);
    const lx = Math.min(w - 105, px + 24 * size);
    const ly = py + 42 * size;
    ctx.strokeStyle = '#ff7773a0';
    line(ctx, px + 21 * size, py + 26 * size, lx, ly - 5);
    label(ctx, 'CONTACT 01', lx, ly + 5, '#ff9b92');
    label(ctx, `${range} m`, lx, ly + 17, '#ffc2b6');
  } else {
    const x = Math.max(24, Math.min(w - 24, px));
    const y = Math.max(78, Math.min(h - 68, py));
    const a = Math.atan2(py - y, px - x);
    arrow(ctx, { x: x - Math.cos(a) * 17, y: y - Math.sin(a) * 17 }, { x, y }, RED);
    label(ctx, `01 / ${range} m`, Math.max(8, Math.min(w - 80, x - 25)), y + 16, '#ff9b92');
  }
  drawSubmarine(ctx, cx, cy, Math.min(1, Math.max(0.67, w / 820)), t);
  ctx.restore();
}
