import type { PredatorState } from '../shared/contracts';

export interface Point { x: number; y: number }
export type Sector = 1 | 2 | 3;

export interface PredatorSearchlight {
  headingRad: number;
  range: number;
  halfAngleRad: number;
  altitude: number;
  contact: 'CLEAR' | 'DETECTED' | 'EVADED';
}

export interface Predator extends Point {
  z: number;
  state: PredatorState;
  target: Point | null;
  loudMs: number;
  quietMs: number;
  searchlight?: PredatorSearchlight;
}

interface PredatorInput {
  dtMs: number;
  elapsedMs: number;
  sector: Sector;
  player: Point & { z?: number };
  ringR: number;
  echo: Point | null;
  stunMs?: number;
  flare?: Point | null;
  deadSilent?: boolean;
  deltaBpm?: number | null;
  searchlightEnabled?: boolean;
  playerLit?: boolean;
  playerMoving?: boolean;
  homeX?: number;
  speedMultiplier?: number;
  hearingBonusM?: number;
  pulseAlertBpm?: number;
}

export const PULSE_AGGRO_THRESHOLD = 12;
export const HEARING_THRESHOLD_M = 60;
const PREDATOR_VERTICAL_SPEED = 9;
const PREDATOR_MIN_Z = -16;
const PREDATOR_MAX_Z = 22;
const HUNT_AFTER_MS = 1500;
const RETREAT_AFTER_MS = 3000;
const AMBUSH_LUNGE_RANGE = 95;
const AMBUSH_LUNGE_MULTIPLIER = 1.28;
const FLARE_BLIND_RANGE = 180;

function searchlightAt(p: Predator, input: PredatorInput): PredatorSearchlight {
  const headingRad = Math.PI + Math.sin(input.elapsedMs / 1350) * 0.9;
  const halfAngleRad = input.sector === 3 ? 0.30 : 0.25;
  const range = input.sector === 3 ? 125 : 105;
  const altitude = 6;
  const dx = input.player.x - p.x;
  const dy = input.player.y - p.y;
  const axial = dx * Math.cos(headingRad) + dy * Math.sin(headingRad);
  const inCone = axial > 0 && axial <= range
    && axial >= Math.hypot(dx, dy, (input.player.z ?? 0) - altitude) * Math.cos(halfAngleRad);
  const contact = !inCone ? 'CLEAR' : input.deadSilent ? 'EVADED'
    : input.playerLit || input.playerMoving ? 'DETECTED' : 'CLEAR';
  return { headingRad, range, halfAngleRad, altitude, contact };
}

export function centerY(x: number): number {
  return 90 * Math.sin(x * Math.PI / 500) + 16 * Math.sin(x * Math.PI / 250);
}

export function spawnPredator(sector: Sector, homeX = (sector - 0.5) * 1000): Predator {
  return { x: homeX, y: 60, z: 0, state: 'PATROL', target: null, loudMs: 0, quietMs: 0 };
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

  const home = spawnPredator(sector, input.homeX);
  const speedMultiplier = input.speedMultiplier ?? 1;
  const currentZ = Number.isFinite(p.z) ? p.z : 0;
  if (stunMs > 0) {
    const { x, y } = steer(p, home, 64 * speedMultiplier * dtMs / 1000);
    return { x, y, z: currentZ, state: 'RETREAT', target: null, loudMs: 0, quietMs: 0 };
  }

  const distance = Math.hypot(p.x - player.x, p.y - player.y);
  const heard = echo !== null && Math.hypot(p.x - echo.x, p.y - echo.y) <= 230 + 50 * sector;
  const flareDist = flare !== null ? Math.hypot(p.x - flare.x, p.y - flare.y) : Infinity;
  const flareDistracted = flare !== null && flareDist <= 280 + 40 * sector;
  const flareBlinded = flare !== null && flareDist <= FLARE_BLIND_RANGE;
  const deltaBpm = input.deltaBpm ?? 0;
  const alertBpm = input.pulseAlertBpm ?? PULSE_AGGRO_THRESHOLD;
  const aggroFloor = Math.max(0, alertBpm - 8);
  const aggro = Number.isFinite(deltaBpm) ? Math.min(24, Math.max(0, deltaBpm - aggroFloor)) / 8 : 0;
  const hearingBonusM = input.hearingBonusM ?? 0;
  const searchlight = input.searchlightEnabled && !flareBlinded ? searchlightAt(p, input) : undefined;
  const loud = !deadSilent && ((ringR >= HEARING_THRESHOLD_M && distance <= ringR + 10 * sector + 24 * aggro + hearingBonusM)
    || searchlight?.contact === 'DETECTED');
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
  else if (state === 'HUNT') {
    speed *= 1 + 0.2 * aggro;
    if (distance <= AMBUSH_LUNGE_RANGE) speed *= AMBUSH_LUNGE_MULTIPLIER;
  }

  const destination = state === 'PATROL' ? patrol : state === 'RETREAT' ? home : target ?? p;
  const { x, y } = steer(p, destination, speed * speedMultiplier * dtMs / 1000);
  const targetZ = state === 'HUNT' ? (player.z ?? 0) : 0;
  const maxDz = (state === 'HUNT' ? PREDATOR_VERTICAL_SPEED * speedMultiplier : 4) * dtMs / 1000;
  const dz = targetZ - currentZ;
  const rawZ = Math.abs(dz) <= maxDz ? targetZ : currentZ + Math.sign(dz) * maxDz;
  const z = Math.max(PREDATOR_MIN_Z, Math.min(PREDATOR_MAX_Z, rawZ));
  if (state === 'RETREAT' && x === home.x && y === home.y) return home;
  return { x, y, z, state, target, loudMs, quietMs, ...(searchlight && { searchlight }) };
}
