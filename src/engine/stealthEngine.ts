import { SENSOR_STALE_MS, capTraceSamples, type DiveOutcome, type SensorErrorEvent } from '../shared/contracts';
import { centerY, spawnPredator, stepPredator, type Point, type Predator, type Sector } from './predatorAi';
import type { NormalizedSample } from './sensorNormalizer';

export interface DiveInput {
  nowMs: number;
  move: Point;
  boost?: boolean;
  sensor: NormalizedSample;
  breathTrace: readonly number[];
  opticalHint: string;
  pingFired: boolean;
  error?: SensorErrorEvent;
}

export interface SeaMine { id: string; x: number; y: number; radius: number; triggered: boolean }
export interface OxygenVent { id: string; x: number; y: number; radius: number; collected: boolean }
export interface ThermalPlume { id: string; x: number; y: number; radius: number }

export interface DiveState {
  nowMs: number;
  lastSampleMs: number | null;
  elapsedMs: number;
  status: 'ACTIVE_DIVE' | 'SENSOR_STALE' | 'SENSOR_ERROR' | 'DEBRIEF';
  outcome: DiveOutcome | null;
  player: Point;
  velocity: Point;
  boosting: boolean;
  sector: Sector;
  predator: Predator;
  oxygen: number;
  hull: number;
  maxHull: number;
  hullFlashUntilMs: number;
  inThermalPlume: boolean;
  mines: SeaMine[];
  oxygenVents: OxygenVent[];
  thermalPlumes: ThermalPlume[];
  lastPickupMs: number;
  ringR: number;
  breathStd: number | null;
  cabinNoise: boolean;
  respiratoryLockPaused: boolean;
  echo: (Point & { expiresMs: number }) | null;
  pingUntilMs: number;
  opticalHint: string;
  error: SensorErrorEvent | null;
}

const BEACON_X = 3000;
export const MOVE_PER_SECOND = 68;
export const BOOST_SPEED_MULTIPLIER = 1.62;
const PLAYER_RADIUS = 8;
const PREDATOR_RADIUS = 10;
const CONTACT_DISTANCE = PLAYER_RADIUS + PREDATOR_RADIUS;
const MAX_STEP_MS = 50;
const ECHO_MS = 5000;
const PING_MS = 4000;
const MAX_TRACE_AMPLITUDE = 1e6;
const MAX_HULL = 3;
const HALF_WIDTHS = { 1: 150, 2: 125, 3: 85 } as const;

export function sectorAt(x: number): Sector {
  return x >= 2000 ? 3 : x >= 1000 ? 2 : 1;
}

export function halfWidth(sector: Sector): number {
  return HALF_WIDTHS[sector];
}

export function createWorldFeatures(): { mines: SeaMine[]; oxygenVents: OxygenVent[]; thermalPlumes: ThermalPlume[] } {
  return {
    mines: ([
      [520, 64, 18], [780, -67, 18],
      [1280, 62, 18], [1560, -65, 18], [1820, -68, 18],
      [2180, 58, 14], [2420, -62, 14], [2660, 58, 14], [2840, -62, 14],
    ] as const).map(([x, offset, radius]) => ({ id: `mine-${x}`, x, y: centerY(x) + offset, radius, triggered: false })),
    oxygenVents: ([
      [640, 57], [1420, -55], [2080, -48], [2580, 49],
    ] as const).map(([x, offset]) => ({ id: `vent-${x}`, x, y: centerY(x) + offset, radius: 18, collected: false })),
    thermalPlumes: ([
      [460, 30], [1340, -18], [1740, 28], [2360, -18],
    ] as const).map(([x, offset]) => ({ id: `plume-${x}`, x, y: centerY(x) + offset, radius: 58 })),
  };
}

function touches(point: Point, feature: Point & { radius: number }, padding = 0): boolean {
  const dx = point.x - feature.x;
  const dy = point.y - feature.y;
  return dx * dx + dy * dy <= (feature.radius + padding) ** 2;
}

function breathDeviation(trace: readonly number[]): number | null {
  const samples = capTraceSamples(trace);
  let previous: number | null = null;
  let count = 0;
  let mean = 0;
  let squaredDeviation = 0;
  for (const sample of samples) {
    const value = Math.max(-MAX_TRACE_AMPLITUDE, Math.min(MAX_TRACE_AMPLITUDE, sample));
    if (previous !== null) {
      const difference = value - previous;
      count += 1;
      const deviation = difference - mean;
      mean += deviation / count;
      squaredDeviation += deviation * (difference - mean);
    }
    previous = value;
  }
  return count < 2 ? null : Math.sqrt(Math.max(0, squaredDeviation / count));
}

export function createDive(nowMs = 0): DiveState {
  return {
    nowMs: Number.isFinite(nowMs) && nowMs >= 0 ? nowMs : 0,
    lastSampleMs: null,
    elapsedMs: 0,
    status: 'ACTIVE_DIVE',
    outcome: null,
    player: { x: 0, y: 0 },
    velocity: { x: 0, y: 0 },
    boosting: false,
    sector: 1,
    predator: spawnPredator(1),
    oxygen: 100,
    hull: MAX_HULL,
    maxHull: MAX_HULL,
    hullFlashUntilMs: 0,
    inThermalPlume: false,
    ...createWorldFeatures(),
    lastPickupMs: 0,
    ringR: 30,
    breathStd: null,
    cabinNoise: false,
    respiratoryLockPaused: false,
    echo: null,
    pingUntilMs: 0,
    opticalHint: '',
    error: null,
  };
}

export function stepDive(state: DiveState, input: DiveInput): DiveState {
  if (state.status === 'DEBRIEF' || state.status === 'SENSOR_ERROR') return state;
  const { nowMs, move, sensor, error } = input;
  const { monoMs, deltaBpm } = sensor;
  const moveLength = Math.max(1, Math.hypot(move.x, move.y));
  if (!Number.isFinite(nowMs) || nowMs < state.nowMs || !Number.isFinite(moveLength)
      || !Number.isFinite(monoMs) || monoMs < 0 || monoMs > nowMs
      || (deltaBpm !== null && !Number.isFinite(deltaBpm))
      || (error && !Number.isFinite(error.monoMs))) {
    return state;
  }

  const olderSample = state.lastSampleMs !== null && monoMs < state.lastSampleMs;
  const freshSample = state.lastSampleMs === null || monoMs > state.lastSampleMs;
  const lastSampleMs = Math.max(monoMs, state.lastSampleMs ?? monoMs);
  const opticalHint = olderSample ? state.opticalHint : input.opticalHint;
  const tickMs = nowMs - state.nowMs;
  if (error && !(error.code === 'SENSOR_STALE' && error.recoverable)) {
    return { ...state, nowMs, lastSampleMs, opticalHint, velocity: { x: 0, y: 0 }, boosting: false, status: 'SENSOR_ERROR', error };
  }
  if (error || tickMs > SENSOR_STALE_MS || nowMs - lastSampleMs > SENSOR_STALE_MS
      || (state.status === 'SENSOR_STALE' && !freshSample)) {
    return { ...state, nowMs, lastSampleMs, opticalHint, velocity: { x: 0, y: 0 }, boosting: false, status: 'SENSOR_STALE', error: error ?? state.error };
  }
  if (olderSample) return state;

  const cabinNoise = sensor.respiratoryLockPaused;
  const breathStd = sensor.breathPenaltyEnabled && sensor.sensorMode === 'FULL_TELEMETRY' && !cabinNoise
    ? breathDeviation(input.breathTrace)
    : null;
  const load = Math.min(40, Math.max(0, deltaBpm ?? 0)) * 3 + Math.min(60, (breathStd ?? 0) * 40);
  const boosting = Boolean(input.boost) && (move.x !== 0 || move.y !== 0);
  const baseRing = 30 + load + (cabinNoise ? 160 : 0) + (boosting ? 38 : 0);
  const oxygenPerSecond = 0.54 + load * 0.004 + (cabinNoise ? 0.18 : 0) + (boosting ? 0.55 : 0);
  const speed = MOVE_PER_SECOND * (boosting ? BOOST_SPEED_MULTIPLIER : 1);
  const velocity = { x: move.x / moveLength * speed, y: move.y / moveLength * speed };
  const newEcho = freshSample && sensor.whisperStarted ? { x: state.player.x, y: state.player.y } : null;
  let freshEcho = newEcho;
  let { elapsedMs, player, sector, predator, oxygen, outcome } = state;
  let { hull, hullFlashUntilMs, inThermalPlume, mines, oxygenVents, lastPickupMs } = state;
  let ringR = baseRing;
  let remainingMs = state.status === 'SENSOR_STALE' ? 0 : tickMs;

  do {
    const dtMs = Math.min(MAX_STEP_MS, remainingMs);
    const dt = dtMs / 1000;
    remainingMs -= dtMs;
    elapsedMs += dtMs;
    player = {
      x: Math.max(0, Math.min(BEACON_X, player.x + velocity.x * dt)),
      y: player.y + velocity.y * dt,
    };
    inThermalPlume = state.thermalPlumes.some((plume) => touches(player, plume));
    ringR = inThermalPlume ? Math.max(18, baseRing * 0.5) : baseRing;
    const nextSector = sectorAt(player.x);
    const crossedBoundary = nextSector !== sector;
    if (crossedBoundary) {
      sector = nextSector;
      predator = spawnPredator(sector);
    }
    predator = stepPredator(predator, {
      dtMs: crossedBoundary ? 0 : dtMs,
      elapsedMs,
      sector,
      player,
      ringR,
      echo: freshEcho,
    });
    const center = centerY(predator.x);
    const limit = halfWidth(sectorAt(predator.x)) - PREDATOR_RADIUS;
    if (Math.abs(predator.y - center) > limit) {
      predator = { ...predator, y: center + Math.sign(predator.y - center) * limit };
    }
    freshEcho = null;
    oxygen = Math.max(0, oxygen - oxygenPerSecond * dt);

    for (let i = 0; i < oxygenVents.length; i += 1) {
      const vent = oxygenVents[i]!;
      if (vent.collected || !touches(player, vent, PLAYER_RADIUS)) continue;
      if (oxygenVents === state.oxygenVents) oxygenVents = [...oxygenVents];
      oxygenVents[i] = { ...vent, collected: true };
      oxygen = Math.min(100, oxygen + 25);
      lastPickupMs = elapsedMs;
    }
    for (let i = 0; i < mines.length; i += 1) {
      const mine = mines[i]!;
      if (mine.triggered || !touches(player, mine, PLAYER_RADIUS)) continue;
      if (mines === state.mines) mines = [...mines];
      mines[i] = { ...mine, triggered: true };
      hull = Math.max(0, hull - 1);
      hullFlashUntilMs = elapsedMs + 1200;
    }

    if (hull === 0 || Math.abs(player.y - centerY(player.x)) + PLAYER_RADIUS >= halfWidth(sector)
        || Math.hypot(player.x - predator.x, player.y - predator.y) <= CONTACT_DISTANCE) {
      hull = 0;
      outcome = 'HULL_BREACH';
    } else if (oxygen <= 0) {
      outcome = 'O2_DEPLETED';
    } else if (player.x >= BEACON_X) {
      outcome = 'EXTRACTED';
    }
  } while (remainingMs > 0 && outcome === null);

  const echo = newEcho
    ? { ...newEcho, expiresMs: elapsedMs + ECHO_MS }
    : state.echo && elapsedMs < state.echo.expiresMs ? state.echo : null;
  return {
    nowMs,
    lastSampleMs,
    elapsedMs,
    status: outcome === null ? 'ACTIVE_DIVE' : 'DEBRIEF',
    outcome,
    player,
    velocity,
    boosting,
    sector,
    predator,
    oxygen,
    hull,
    maxHull: state.maxHull,
    hullFlashUntilMs,
    inThermalPlume,
    mines,
    oxygenVents,
    thermalPlumes: state.thermalPlumes,
    lastPickupMs,
    ringR,
    breathStd,
    cabinNoise,
    respiratoryLockPaused: cabinNoise,
    echo,
    pingUntilMs: freshSample && input.pingFired ? elapsedMs + PING_MS : state.pingUntilMs,
    opticalHint,
    error: null,
  };
}
