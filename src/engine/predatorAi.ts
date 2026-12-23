import type { PredatorState } from '../shared/contracts';

export interface Point { x: number; y: number }
export type Sector = 1 | 2 | 3;

export interface Predator extends Point {
  state: PredatorState;
  target: Point | null;
  loudMs: number;
  quietMs: number;
}

interface PredatorInput {
  dtMs: number;
  elapsedMs: number;
  sector: Sector;
  player: Point;
  ringR: number;
  echo: Point | null;
  stunMs?: number;
  flare?: Point | null;
  deadSilent?: boolean;
}

const HUNT_AFTER_MS = 1500;
const RETREAT_AFTER_MS = 3000;
const AMBUSH_LUNGE_RANGE = 95;
const AMBUSH_LUNGE_MULTIPLIER = 1.28;
const FLARE_BLIND_RANGE = 180;

export function centerY(x: number): number {
  return 90 * Math.sin(x * Math.PI / 500) + 16 * Math.sin(x * Math.PI / 250);
}

export function spawnPredator(sector: Sector): Predator {
  return { x: (sector - 0.5) * 1000, y: 60, state: 'PATROL', target: null, loudMs: 0, quietMs: 0 };
}

function steer(from: Point, to: Point, maxDistance: number): Point {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = Math.hypot(dx, dy);
  if (distance <= maxDistance) return to;
  const fraction = maxDistance / distance;
  return { x: from.x + dx * fraction, y: from.y + dy * fraction };
}

export function stepPredator(p: Predator, input: PredatorInput): Predator {
  const { dtMs, elapsedMs, sector, player, ringR, echo, stunMs = 0, flare = null, deadSilent = false } = input;
  if (!Number.isFinite(dtMs) || dtMs < 0 || !Number.isFinite(elapsedMs) || elapsedMs < 0
      || !Number.isFinite(player.x) || !Number.isFinite(player.y) || !Number.isFinite(ringR)) {
    return p;
  }

  const home = spawnPredator(sector);
  if (stunMs > 0) {
    const { x, y } = steer(p, home, 64 * dtMs / 1000);
    return { x, y, state: 'RETREAT', target: null, loudMs: 0, quietMs: 0 };
  }

  const distance = Math.hypot(p.x - player.x, p.y - player.y);
  const loud = ringR >= 65 && distance <= ringR + 10 * sector;
  const heard = echo !== null && Math.hypot(p.x - echo.x, p.y - echo.y) <= 230 + 50 * sector;
  const flareDist = flare !== null ? Math.hypot(p.x - flare.x, p.y - flare.y) : Infinity;
  const flareDistracted = flare !== null && flareDist <= 280 + 40 * sector;
  const flareBlinded = flare !== null && flareDist <= FLARE_BLIND_RANGE;
  const patrolX = home.x + 85 * Math.sin(elapsedMs / 3500);
  const patrol = { x: patrolX, y: home.y + centerY(patrolX) };
  let { state, target, loudMs, quietMs } = p;

  if (flareDistracted && flare) {
    state = 'INVESTIGATE_ECHO';
    target = { x: flare.x, y: flare.y };
    loudMs = 0;
    quietMs = 0;
  } else if (heard) {
    state = 'INVESTIGATE_ECHO';
    target = { x: echo.x, y: echo.y };
    loudMs = 0;
    quietMs = 0;
  } else if (state === 'HUNT' && deadSilent) {
    const pass = distance > 0 ? 45 / distance : 0;
    state = 'INVESTIGATE_ECHO';
    target = { x: player.x + (player.x - p.x) * pass, y: player.y + (player.y - p.y) * pass };
    loudMs = 0;
    quietMs = 0;
  } else if (state === 'PATROL' && loud) {
    state = 'INVESTIGATE_ECHO';
    target = { x: player.x, y: player.y };
    loudMs = dtMs;
    quietMs = 0;
  } else if (state === 'INVESTIGATE_ECHO' || state === 'HUNT') {
    loudMs = loud ? loudMs + dtMs : 0;
    quietMs = loud ? 0 : quietMs + dtMs;

    if (quietMs >= RETREAT_AFTER_MS) {
      state = 'RETREAT';
      target = null;
    } else if (state === 'HUNT' || loudMs >= HUNT_AFTER_MS) {
      state = 'HUNT';
      target = { x: player.x, y: player.y };
    }
  }

  let speed = {
    PATROL: 38,
    INVESTIGATE_ECHO: 52 + sector * 6,
    HUNT: 62 + sector * 7,
    RETREAT: 48,
  }[state];
  if (flareBlinded) speed *= 0.55;
  else if (state === 'HUNT' && distance <= AMBUSH_LUNGE_RANGE) speed *= AMBUSH_LUNGE_MULTIPLIER;

  const destination = state === 'PATROL' ? patrol : state === 'RETREAT' ? home : target ?? p;
  const { x, y } = steer(p, destination, speed * dtMs / 1000);
  if (state === 'RETREAT' && x === home.x && y === home.y) return home;
  return { x, y, state, target, loudMs, quietMs };
}
