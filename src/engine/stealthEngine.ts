import { SENSOR_STALE_MS, capTraceSamples, type DiveOutcome, type SensorErrorEvent } from '../shared/contracts';
import { centerY, spawnPredator, stepPredator, type Point, type Predator, type Sector } from './predatorAi';
import type { NormalizedSample } from './sensorNormalizer';

export interface DiveInput {
  nowMs: number;
  move: Point;
  sensor: NormalizedSample;
  breathTrace: readonly number[];
  opticalHint: string;
  pingFired: boolean;
  error?: SensorErrorEvent;
}

export interface DiveState {
  nowMs: number;
  lastSampleMs: number | null;
  elapsedMs: number;
  status: 'ACTIVE_DIVE' | 'SENSOR_STALE' | 'SENSOR_ERROR' | 'DEBRIEF';
  outcome: DiveOutcome | null;
  player: Point;
  sector: Sector;
  predator: Predator;
  oxygen: number;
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
const MOVE_PER_SECOND = 24;
const PLAYER_RADIUS = 8;
const PREDATOR_RADIUS = 10;
const CONTACT_DISTANCE = PLAYER_RADIUS + PREDATOR_RADIUS;
const MAX_STEP_MS = 50;
const ECHO_MS = 5000;
const PING_MS = 4000;
const MAX_TRACE_AMPLITUDE = 1e6;
const HALF_WIDTHS = { 1: 150, 2: 125, 3: 85 } as const;

export function sectorAt(x: number): Sector {
  return x >= 2000 ? 3 : x >= 1000 ? 2 : 1;
}

export function halfWidth(sector: Sector): number {
  return HALF_WIDTHS[sector];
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
    sector: 1,
    predator: spawnPredator(1),
    oxygen: 100,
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
    return { ...state, nowMs, lastSampleMs, opticalHint, status: 'SENSOR_ERROR', error };
  }
  if (error || tickMs > SENSOR_STALE_MS || nowMs - lastSampleMs > SENSOR_STALE_MS
      || (state.status === 'SENSOR_STALE' && !freshSample)) {
    return { ...state, nowMs, lastSampleMs, opticalHint, status: 'SENSOR_STALE', error: error ?? state.error };
  }
  if (olderSample) return state;

  const cabinNoise = sensor.respiratoryLockPaused;
  const breathStd = sensor.breathPenaltyEnabled && sensor.sensorMode === 'FULL_TELEMETRY' && !cabinNoise
    ? breathDeviation(input.breathTrace)
    : null;
  const load = Math.min(40, Math.max(0, deltaBpm ?? 0)) * 3 + Math.min(60, (breathStd ?? 0) * 40);
  const ringR = 30 + load + (cabinNoise ? 160 : 0);
  const oxygenPerSecond = 0.54 + load * 0.004 + (cabinNoise ? 0.18 : 0);
  const velocityX = move.x / moveLength * MOVE_PER_SECOND;
  const velocityY = move.y / moveLength * MOVE_PER_SECOND;
  const newEcho = freshSample && sensor.whisperStarted ? { x: state.player.x, y: state.player.y } : null;
  let freshEcho = newEcho;
  let { elapsedMs, player, sector, predator, oxygen, outcome } = state;
  let remainingMs = state.status === 'SENSOR_STALE' ? 0 : tickMs;

  do {
    const dtMs = Math.min(MAX_STEP_MS, remainingMs);
    const dt = dtMs / 1000;
    remainingMs -= dtMs;
    elapsedMs += dtMs;
    player = {
      x: Math.max(0, Math.min(BEACON_X, player.x + velocityX * dt)),
      y: player.y + velocityY * dt,
    };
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

    if (Math.abs(player.y - centerY(player.x)) + PLAYER_RADIUS >= halfWidth(sector)
        || Math.hypot(player.x - predator.x, player.y - predator.y) <= CONTACT_DISTANCE) {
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
    sector,
    predator,
    oxygen,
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
