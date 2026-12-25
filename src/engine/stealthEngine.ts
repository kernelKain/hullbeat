import { SENSOR_STALE_MS, capTraceSamples, type DiveOutcome, type SensorErrorEvent } from '../shared/contracts';
import {
  createBiometricWorld,
  DEAD_SILENT_O2_MULTIPLIER,
  DEAD_SILENT_RING_M,
  GATE_ALARM_NOISE_BONUS,
  GATE_BLOCK_OFFSET,
  stepBiometricGameplay,
  type BiometricWorldState,
  type BreathPhase,
  type ListeningGate,
  type ResonanceCache,
} from './biometricGameplay';
import {
  activeRoadAt, canyonBoundsAt, canyonLength, CANYON_END_X, isInsideCanyon, resolveIslandCollision, roadFeatureY,
  sectorAt, sectorStart, type CanyonRoad,
} from './canyonNetwork';
import { CAMPAIGN_LEVELS, type LevelId } from './campaign';
import { DEFAULT_DIFFICULTY, DIFFICULTIES, type DifficultyId } from './difficulty';
import { createDontLookState, DONT_LOOK_COOLDOWN_MS, stepDontLook, triggerDontLook, type DontLookState } from './dontLook';
import { blackoutView, blackoutZoneAt, diveHazards, type BlackoutView, type DiveHazards } from './diveHazards';
import { centerY, spawnPredator, stepPredator, type Point, type Predator, type Sector } from './predatorAi';
import type { NormalizedSample } from './sensorNormalizer';

export { halfWidth, sectorAt } from './canyonNetwork';

export interface DivePosition extends Point { z: number }
export interface DiveMove extends Point { ascend?: boolean; dive?: boolean }

export interface DiveInput {
  nowMs: number;
  move: DiveMove;
  boost?: boolean;
  fireTorpedo?: boolean;
  deployFlare?: boolean;
  manualDecoy?: boolean;
  sensor: NormalizedSample;
  breathBpm?: number | null;
  breathFresh?: boolean;
  breathTrace: readonly number[];
  opticalHint: string;
  pingFired: boolean;
  eyeShutterFired?: boolean;
  eyesClosed?: boolean;
  eyeTracked?: boolean;
  assistEyes?: boolean;
  assistVoice?: boolean;
  noisyPingFired?: boolean;
  assisted?: boolean;
  dontLookKeyHeld?: boolean;
  triggerDontLookNow?: boolean;
  faceDetected?: boolean;
  error?: SensorErrorEvent;
}

export interface SeaMine extends DivePosition { id: string; radius: number; triggered: boolean }
export interface SupplyBeacon extends Point { id: string; radius: number; collected: boolean }
export interface CheckpointBuoy extends DivePosition { id: string; radius: number }
export interface DiveCheckpoint {
  id: string;
  player: DivePosition;
  oxygen: number;
  hull: number;
  torpedoAmmo: number;
  flareCharges: number;
}
export type PillarKind = 'SPIRE' | 'ARCH' | 'WRECK_HULL' | 'CORAL_ARCH' | 'CARGO_GANTRY' | 'FALLEN_CARGO' | 'STALACTITE' | 'MAGMA_VENT';
export interface RockPillar { id: string; x: number; y: number; radius: number; kind: PillarKind; z?: number; halfHeight?: number }
export interface Torpedo extends DivePosition { id: string; vx: number; vy: number; expiresMs: number }
export interface Flare { id: string; x: number; y: number; expiresMs: number }
export interface ExplosionEvent {
  id: string;
  kind: 'MINE_BLAST' | 'LEVIATHAN_HIT';
  x: number;
  y: number;
  z: number;
  createdMs: number;
  expiresMs: number;
}

export interface DiveState extends Pick<BiometricWorldState,
  'breathHoldArmed' | 'flatBreathMs' | 'deadSilentActive' | 'deadSilentUses' | 'calmMs' | 'deepEchoPings'
  | 'signalImpacts' | 'pulseAggroActive'> {
  nowMs: number;
  lastSampleMs: number | null;
  elapsedMs: number;
  status: 'ACTIVE_DIVE' | 'SENSOR_STALE' | 'SENSOR_ERROR' | 'DEBRIEF';
  outcome: DiveOutcome | null;
  levelId: LevelId | undefined;
  difficulty: DifficultyId;
  lengthM: number;
  player: DivePosition;
  velocity: Point;
  verticalVelocity: number;
  pitchRad: number;
  headingRad: number;
  bankRad: number;
  boosting: boolean;
  sector: Sector;
  activeRoad: CanyonRoad | null;
  predator: Predator;
  hazards: DiveHazards;
  blackout: BlackoutView | null;
  floodlightsOn: boolean;
  oxygen: number;
  hull: number;
  maxHull: number;
  hullFlashUntilMs: number;
  mines: SeaMine[];
  supplyBeacons: SupplyBeacon[];
  checkpointBuoys: CheckpointBuoy[];
  checkpoint: DiveCheckpoint | null;
  checkpointRetries: number;
  lastCheckpointMs: number;
  lastRespawnMs: number;
  rockPillars: RockPillar[];
  torpedoes: Torpedo[];
  torpedoAmmo: number;
  maxTorpedoes: number;
  torpedoCooldownMs: number;
  torpedoNoiseUntilMs: number;
  flares: Flare[];
  flareCharges: number;
  maxFlares: number;
  flareCooldownMs: number;
  explosions: ExplosionEvent[];
  leviathanStunMs: number;
  destroyedMineIds: string[];
  minesDestroyed: number;
  leviathanHits: number;
  lastSupplyMs: number;
  lastExplosionMs: number;
  lastTorpedoMs: number;
  lastFlareMs: number;
  ringR: number;
  breathStd: number | null;
  cabinNoise: boolean;
  respiratoryLockPaused: boolean;
  echo: (DivePosition & { expiresMs: number }) | null;
  pingUntilMs: number;
  calmSync: number;
  silentBallastActive: boolean;
  breathPhase: BreathPhase;
  depthTrim: number;
  listeningGates: ListeningGate[];
  activeGateId: string | null;
  resonanceCaches: ResonanceCache[];
  deepEchoUntilMs: number;
  gateAlarmUntilMs: number;
  lastGateUnlockMs: number;
  lastCacheUnlockMs: number;
  faceMissingMs: number;
  faceBlind: boolean;
  assisted: boolean;
  unranked: boolean;
  dontLook: DontLookState;
  manualPingNoiseUntilMs: number;
  opticalHint: string;
  error: SensorErrorEvent | null;
}

export const MOVE_PER_SECOND = 68;
export const MIN_ALTITUDE = -16;
export const MAX_ALTITUDE = 22;
export const ARCH_ALTITUDE = 14;
export const ARCH_HALF_HEIGHT = 6;
export const BOOST_SPEED_MULTIPLIER = 1.62;
export const TORPEDO_SPEED = 260;
export const MAX_TORPEDOES = 3;
export const TORPEDO_COOLDOWN_MS = 1400;
export const TORPEDO_NOISE_BONUS = 160;
const MANUAL_PING_NOISE_BONUS = 160;
const MANUAL_PING_NOISE_MS = 2_500;
export const TORPEDO_NOISE_MS = 2500;
export const MAX_FLARES = 2;
export const FLARE_RECHARGE_MS = 14_000;
export const FLARE_DURATION_MS = 6000;
export const LEVIATHAN_STUN_MS = 7000;
export const LEVIATHAN_KNOCKBACK = 95;
const TORPEDO_LIFETIME_MS = 3200;
const TORPEDO_RECOIL = 26;
const EXPLOSION_DURATION_MS = 900;
const ACCEL_RATE = 12;
const DRAG_RATE = 6.5;
const STOP_SPEED_EPS = 0.35;
const PLAYER_RADIUS = 8;
const PLAYER_VERTICAL_RADIUS = 3;
const VERTICAL_SPEED = 14;
const PREDATOR_RADIUS = 10;
const CONTACT_DISTANCE = PLAYER_RADIUS + PREDATOR_RADIUS;
const MAX_STEP_MS = 50;
const ECHO_MS = 5000;
const PING_MS = 4000;
const MAX_TRACE_AMPLITUDE = 1e6;
const MAX_HULL = 3;
const CAMPAIGN_OBSTACLES: Record<LevelId, readonly (readonly [number, number, number, PillarKind, number, number])[]> = {
  1: [
    [185, 0, 19, 'CORAL_ARCH', 12, 4], [300, -25, 17, 'CORAL_ARCH', -5, 4],
    [1200, 0, 18, 'CORAL_ARCH', 12, 4], [2310, -12, 16, 'CORAL_ARCH', -5, 4], [2980, 0, 16, 'CORAL_ARCH', 12, 4],
  ],
  2: [
    [1600, 0, 24, 'CARGO_GANTRY', 11, 7], [1655, -2, 20, 'FALLEN_CARGO', -10, 6],
    [2200, 12, 25, 'CARGO_GANTRY', 11, 7], [2260, 2, 22, 'FALLEN_CARGO', -10, 6],
    [3705, 0, 23, 'CARGO_GANTRY', 11, 7], [3765, 0, 22, 'FALLEN_CARGO', -10, 6],
  ],
  3: [
    [260, 0, 22, 'MAGMA_VENT', -10, 9], [312, 0, 20, 'STALACTITE', 15, 11],
    [3070, 0, 21, 'MAGMA_VENT', -10, 9], [3125, 0, 20, 'STALACTITE', 15, 11],
    [4980, 0, 19, 'MAGMA_VENT', -10, 9], [5030, 0, 19, 'STALACTITE', 15, 11],
  ],
};

export function campaignObstacles(levelId: LevelId): RockPillar[] {
  return CAMPAIGN_OBSTACLES[levelId].map(([x, offset, radius, kind, z, halfHeight]) => ({
    id: `pillar-${x}`, x, y: roadFeatureY(x, offset, radius, levelId), radius, kind, z, halfHeight,
  }));
}

export function createWorldFeatures(levelId?: LevelId): {
  mines: SeaMine[];
  supplyBeacons: SupplyBeacon[];
  checkpointBuoys: CheckpointBuoy[];
  rockPillars: RockPillar[];
} {
  const scaleX = (x: number) => Math.round(x * canyonLength(levelId) / CANYON_END_X);
  const checkpointXs = levelId ? CAMPAIGN_LEVELS[levelId].checkpointXs : [1050, 2090];
  return {
    mines: ([
      [520, 64, 18, -10], [780, -67, 18, 12],
      [1280, 62, 18, -10], [1560, -86, 18, -10], [1820, -68, 18, 12],
      [2180, 58, 14, -10], [2420, -86, 14, -10], [2660, 58, 14, 12], [2840, -62, 14, -10],
    ] as const).map(([baseX, offset, radius, z]) => {
      const x = scaleX(baseX);
      return { id: `mine-${x}`, x, y: roadFeatureY(x, offset, radius, levelId), z, radius, triggered: false };
    }),
    supplyBeacons: ([
      [640, -57], [690, 75], [1420, -62], [1560, 96], [2420, 94],
    ] as const).map(([baseX, offset]) => {
      const x = scaleX(baseX);
      return { id: `supply-${x}`, x, y: roadFeatureY(x, offset, 18, levelId), radius: 18, collected: false };
    }),
    checkpointBuoys: checkpointXs.map(x => ({ id: `checkpoint-${x}`, x, y: roadFeatureY(x, 0, 26, levelId), z: 0, radius: 26 })),
    rockPillars: levelId ? campaignObstacles(levelId) : ([
      [390, 54, 24, 'SPIRE'],
      [620, -64, 22, 'ARCH'],
      [910, 48, 26, 'SPIRE'],
      [1150, -64, 22, 'WRECK_HULL'],
      [1410, -106, 24, 'WRECK_HULL'],
      [1650, -62, 22, 'ARCH'],
      [1910, 48, 24, 'SPIRE'],
      [2140, -59, 15, 'SPIRE'],
      [2460, 42, 19, 'ARCH'],
      [2780, 48, 16, 'SPIRE'],
    ] as const).map(([baseX, offset, radius, kind]) => {
      const x = scaleX(baseX);
      return {
        id: `pillar-${x}`, x, y: roadFeatureY(x, offset, radius, levelId), radius, kind,
        ...(kind === 'ARCH' ? { z: ARCH_ALTITUDE } : {}),
      };
    }),
  };
}

function touches(point: Point, feature: Point & { radius: number }, padding = 0): boolean {
  const dx = point.x - feature.x;
  const dy = point.y - feature.y;
  return dx * dx + dy * dy <= (feature.radius + padding) ** 2;
}

function touchesMine(point: DivePosition, mine: SeaMine, xyPad: number, zPad: number): boolean {
  return ((point.x - mine.x) ** 2 + (point.y - mine.y) ** 2) / (mine.radius + xyPad) ** 2
    + ((point.z - mine.z) / (mine.radius + zPad)) ** 2 <= 1;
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

function clampPredator(predator: Predator, previous?: Point, levelId?: LevelId): Predator {
  const x = Math.max(0, Math.min(canyonLength(levelId), predator.x));
  const bounds = canyonBoundsAt(x, levelId);
  const { player } = resolveIslandCollision({ x, y: predator.y }, { x: 0, y: 0 }, PREDATOR_RADIUS, previous, levelId);
  const y = Math.max(bounds.minY + PREDATOR_RADIUS + 0.0001, Math.min(bounds.maxY - PREDATOR_RADIUS - 0.0001, player.y));
  return x === predator.x && y === predator.y ? predator : { ...predator, x, y };
}

function predatorHomeX(sector: Sector, levelId?: LevelId): number {
  if (levelId === 3 && sector === 3) return canyonLength(levelId) - 100;
  return sectorStart(sector, levelId) + canyonLength(levelId) / 6;
}

export function spawnCanyonPredator(sector: Sector, levelId?: LevelId): Predator {
  return clampPredator(spawnPredator(sector, predatorHomeX(sector, levelId)), undefined, levelId);
}

export function createDive(nowMs = 0, levelId?: LevelId, difficulty: DifficultyId = DEFAULT_DIFFICULTY): DiveState {
  const spec = DIFFICULTIES[difficulty];
  const bio = createBiometricWorld(levelId, difficulty);
  const hazards = diveHazards(levelId);
  return {
    levelId,
    difficulty,
    lengthM: canyonLength(levelId),
    nowMs: Number.isFinite(nowMs) && nowMs >= 0 ? nowMs : 0,
    lastSampleMs: null,
    elapsedMs: 0,
    status: 'ACTIVE_DIVE',
    outcome: null,
    player: { x: 0, y: 0, z: 0 },
    velocity: { x: 0, y: 0 },
    verticalVelocity: 0,
    pitchRad: 0,
    headingRad: 0,
    bankRad: 0,
    boosting: false,
    sector: 1,
    activeRoad: null,
    predator: spawnCanyonPredator(1, levelId),
    hazards,
    blackout: blackoutView(blackoutZoneAt(hazards, 0), false, false),
    floodlightsOn: true,
    oxygen: 100,
    hull: spec.hull,
    maxHull: spec.hull,
    hullFlashUntilMs: 0,
    ...createWorldFeatures(levelId),
    checkpoint: null,
    checkpointRetries: spec.retries,
    lastCheckpointMs: 0,
    lastRespawnMs: 0,
    torpedoes: [],
    torpedoAmmo: MAX_TORPEDOES,
    maxTorpedoes: MAX_TORPEDOES,
    torpedoCooldownMs: 0,
    torpedoNoiseUntilMs: 0,
    flares: [],
    flareCharges: MAX_FLARES,
    maxFlares: MAX_FLARES,
    flareCooldownMs: 0,
    explosions: [],
    leviathanStunMs: 0,
    destroyedMineIds: [],
    minesDestroyed: 0,
    leviathanHits: 0,
    lastSupplyMs: 0,
    lastExplosionMs: 0,
    lastTorpedoMs: 0,
    lastFlareMs: 0,
    ringR: 30,
    breathStd: null,
    cabinNoise: false,
    respiratoryLockPaused: false,
    echo: null,
    pingUntilMs: 0,
    calmSync: bio.calmSync,
    signalImpacts: bio.signalImpacts,
    pulseAggroActive: bio.pulseAggroActive,
    breathHoldArmed: bio.breathHoldArmed,
    flatBreathMs: bio.flatBreathMs,
    deadSilentActive: bio.deadSilentActive,
    deadSilentUses: bio.deadSilentUses,
    calmMs: bio.calmMs,
    deepEchoPings: bio.deepEchoPings,
    silentBallastActive: bio.silentBallastActive,
    breathPhase: bio.breathPhase,
    depthTrim: bio.depthTrim,
    listeningGates: bio.listeningGates,
    activeGateId: bio.activeGateId,
    resonanceCaches: bio.resonanceCaches,
    deepEchoUntilMs: bio.deepEchoUntilMs,
    gateAlarmUntilMs: bio.gateAlarmUntilMs,
    lastGateUnlockMs: bio.lastGateUnlockMs,
    lastCacheUnlockMs: bio.lastCacheUnlockMs,
    faceMissingMs: 0,
    faceBlind: false,
    assisted: false,
    unranked: false,
    dontLook: createDontLookState(),
    manualPingNoiseUntilMs: 0,
    opticalHint: '',
    error: null,
  };
}

export function stepDive(state: DiveState, input: DiveInput): DiveState {
  const { levelId, difficulty, lengthM } = state;
  const diffSpec = DIFFICULTIES[difficulty];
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
    return { ...state, nowMs, lastSampleMs, opticalHint, velocity: { x: 0, y: 0 }, boosting: false,
      verticalVelocity: 0, pitchRad: 0, floodlightsOn: true,
      breathHoldArmed: false, flatBreathMs: 0, deadSilentActive: false, status: 'SENSOR_ERROR', error };
  }
  if (error || tickMs > SENSOR_STALE_MS || nowMs - lastSampleMs > SENSOR_STALE_MS
      || (state.status === 'SENSOR_STALE' && !freshSample)) {
    return { ...state, nowMs, lastSampleMs, opticalHint, velocity: { x: 0, y: 0 }, boosting: false,
      verticalVelocity: 0, pitchRad: 0, floodlightsOn: true,
      breathHoldArmed: false, flatBreathMs: 0, deadSilentActive: false, status: 'SENSOR_STALE', error: error ?? state.error };
  }
  if (olderSample) return state;

  const cabinNoise = sensor.respiratoryLockPaused;
  const breathStd = sensor.breathPenaltyEnabled && sensor.sensorMode === 'FULL_TELEMETRY' && !cabinNoise
    ? breathDeviation(input.breathTrace)
    : null;
  const load = Math.min(40, Math.max(0, deltaBpm ?? 0)) * 3 + Math.min(60, (breathStd ?? 0) * 40);
  const steering = move.x !== 0 || move.y !== 0;
  const boosting = Boolean(input.boost) && steering;
  const staticRingLoad = 30 + load + (cabinNoise ? 160 : 0) + (boosting ? 38 : 0);
  const oxygenPerSecond = (0.54 + load * 0.004 + (cabinNoise ? 0.18 : 0) + (boosting ? 0.55 : 0)) * diffSpec.oxygenBurn;
  const targetSpeed = MOVE_PER_SECOND * (boosting ? BOOST_SPEED_MULTIPLIER : 1);
  const targetVx = steering ? (move.x / moveLength) * targetSpeed : 0;
  const targetVy = steering ? (move.y / moveLength) * targetSpeed : 0;
  const targetVz = (Number(Boolean(move.ascend)) - Number(Boolean(move.dive))) * VERTICAL_SPEED;
  let speechDecoyFired = freshSample && sensor.whisperStarted;
  let manualDecoyFired = Boolean(input.manualDecoy && !state.echo);
  const newEcho = speechDecoyFired || manualDecoyFired ? { ...state.player } : null;
  let freshEcho = newEcho;

  let bio: BiometricWorldState = {
    signalImpacts: state.signalImpacts,
    pulseAggroActive: state.pulseAggroActive,
    calmSync: state.calmSync,
    breathHoldArmed: state.breathHoldArmed,
    flatBreathMs: state.flatBreathMs,
    deadSilentActive: state.deadSilentActive,
    deadSilentUses: state.deadSilentUses,
    calmMs: state.calmMs,
    deepEchoPings: state.deepEchoPings,
    silentBallastActive: state.silentBallastActive,
    breathPhase: state.breathPhase,
    depthTrim: state.depthTrim,
    oxygenRegenPerSec: state.silentBallastActive ? 2.2 : 0,
    ringMultiplier: state.silentBallastActive ? 0.65 : 1,
    listeningGates: state.listeningGates,
    activeGateId: state.activeGateId,
    resonanceCaches: state.resonanceCaches,
    cacheRewardGranted: false,
    deepEchoUntilMs: state.deepEchoUntilMs,
    gateAlarmUntilMs: state.gateAlarmUntilMs,
    lastGateUnlockMs: state.lastGateUnlockMs,
    lastCacheUnlockMs: state.lastCacheUnlockMs,
  };
  let eyeShutterEdge = freshSample && Boolean(input.eyeShutterFired);

  let {
    elapsedMs, player, velocity, verticalVelocity, pitchRad, headingRad, bankRad, sector, predator, oxygen, outcome, floodlightsOn,
    hull, hullFlashUntilMs, mines, supplyBeacons, checkpoint, checkpointRetries, lastCheckpointMs, lastRespawnMs,
    torpedoes, torpedoAmmo, torpedoCooldownMs, torpedoNoiseUntilMs,
    flares, flareCharges, flareCooldownMs, explosions, leviathanStunMs,
    destroyedMineIds, minesDestroyed, leviathanHits,
    lastSupplyMs, lastExplosionMs, lastTorpedoMs, lastFlareMs, faceMissingMs, faceBlind, manualPingNoiseUntilMs,
  } = state;
  const assisted = state.assisted || Boolean(input.assisted);
  let unranked = state.unranked || assisted;
  let dontLook = state.dontLook;
  if (freshSample && input.noisyPingFired) manualPingNoiseUntilMs = Math.max(manualPingNoiseUntilMs, elapsedMs + MANUAL_PING_NOISE_MS);

  velocity = { x: velocity.x, y: velocity.y };

  if (input.fireTorpedo && torpedoAmmo > 0 && torpedoCooldownMs <= 0) {
    let aimX = 1;
    let aimY = 0;
    if (steering) {
      aimX = move.x / moveLength;
      aimY = move.y / moveLength;
    } else {
      const speedNow = Math.hypot(velocity.x, velocity.y);
      if (speedNow > 5) {
        aimX = velocity.x / speedNow;
        aimY = velocity.y / speedNow;
      }
    }
    const torpedo: Torpedo = {
      id: `torp-${elapsedMs}-${torpedoAmmo}`,
      x: Math.max(0, Math.min(lengthM, player.x + aimX * 14)),
      y: player.y + aimY * 14,
      z: player.z,
      vx: aimX * TORPEDO_SPEED,
      vy: aimY * TORPEDO_SPEED,
      expiresMs: elapsedMs + TORPEDO_LIFETIME_MS,
    };
    torpedoes = [...torpedoes, torpedo];
    torpedoAmmo -= 1;
    torpedoCooldownMs = TORPEDO_COOLDOWN_MS;
    torpedoNoiseUntilMs = elapsedMs + TORPEDO_NOISE_MS;
    lastTorpedoMs = elapsedMs;
    velocity = { x: velocity.x - aimX * TORPEDO_RECOIL, y: velocity.y - aimY * TORPEDO_RECOIL };
  }

  if (input.deployFlare && flareCharges > 0) {
    const flare: Flare = {
      id: `flare-${elapsedMs}-${flareCharges}`,
      x: player.x,
      y: player.y,
      expiresMs: elapsedMs + FLARE_DURATION_MS,
    };
    flares = [...flares, flare];
    flareCharges -= 1;
    if (flareCooldownMs <= 0) flareCooldownMs = FLARE_RECHARGE_MS;
    lastFlareMs = elapsedMs;
  }

  const initSpeed = Math.hypot(velocity.x, velocity.y);
  let ringR = staticRingLoad + 0.55 * initSpeed + (faceBlind ? 60 : 0) + (elapsedMs < torpedoNoiseUntilMs ? TORPEDO_NOISE_BONUS : 0);
  let remainingMs = state.status === 'SENSOR_STALE' ? 0 : tickMs;

  do {
    const dtMs = Math.min(MAX_STEP_MS, remainingMs);
    const dt = dtMs / 1000;
    remainingMs -= dtMs;
    elapsedMs += dtMs;

    if (torpedoCooldownMs > 0) torpedoCooldownMs = Math.max(0, torpedoCooldownMs - dtMs);
    if (leviathanStunMs > 0) leviathanStunMs = Math.max(0, leviathanStunMs - dtMs);
    if (flareCharges < state.maxFlares) {
      flareCooldownMs = Math.max(0, flareCooldownMs - dtMs);
      if (flareCooldownMs === 0) {
        flareCharges += 1;
        if (flareCharges < state.maxFlares) flareCooldownMs = FLARE_RECHARGE_MS;
      }
    }

    if (dt > 0) {
      const rate = steering ? ACCEL_RATE : DRAG_RATE;
      const blend = 1 - Math.exp(-rate * dt);
      let vx = velocity.x + (targetVx - velocity.x) * blend;
      let vy = velocity.y + (targetVy - velocity.y) * blend;
      if (!steering && Math.hypot(vx, vy) < STOP_SPEED_EPS) {
        vx = 0;
        vy = 0;
      }
      velocity = { x: vx, y: vy };

      const speed = Math.hypot(vx, vy);
      const targetHeading = speed > 4 ? Math.atan2(vy, Math.max(12, Math.abs(vx))) * (vx < -6 ? -0.5 : 1) : 0;
      const targetBank = Math.max(-0.42, Math.min(0.42, (vy / MOVE_PER_SECOND) * 0.34));
      const orientBlend = 1 - Math.exp(-8 * dt);
      headingRad += (targetHeading - headingRad) * orientBlend;
      bankRad += (targetBank - bankRad) * orientBlend;
      const verticalBlend = 1 - Math.exp(-(targetVz === 0 ? DRAG_RATE : 8) * dt);
      verticalVelocity += (targetVz - verticalVelocity) * verticalBlend;
      if (targetVz === 0 && Math.abs(verticalVelocity) < STOP_SPEED_EPS) verticalVelocity = 0;
    }

    const rawZ = player.z + verticalVelocity * dt;
    let nextZ = Math.max(MIN_ALTITUDE, Math.min(MAX_ALTITUDE, rawZ));
    if (nextZ !== rawZ) verticalVelocity = 0;
    let nextX = Math.max(0, Math.min(lengthM, player.x + velocity.x * dt));
    let nextY = player.y + velocity.y * dt;
    for (const gate of bio.listeningGates) {
      const entry = gate.x - GATE_BLOCK_OFFSET;
      const exit = gate.x + GATE_BLOCK_OFFSET;
      const dz = nextZ - gate.apertureZ;
      const dy = nextY - gate.apertureY;
      const clearance = gate.apertureRadius - PLAYER_VERTICAL_RADIUS;
      const radial = Math.hypot(dy, dz);
      if (gate.unlocked && radial <= clearance) continue;
      if (player.x <= entry && nextX > entry) {
        nextX = entry;
        velocity = { x: 0, y: velocity.y };
      } else if (player.x >= exit && nextX < exit) {
        nextX = exit;
        velocity = { x: 0, y: velocity.y };
      } else if (gate.unlocked && player.x > entry && player.x < exit && nextX > entry && nextX < exit) {
        nextY = gate.apertureY + dy * clearance / radial;
        nextZ = gate.apertureZ + dz * clearance / radial;
      }
    }
    for (const pillar of state.rockPillars) {
      const dx = nextX - pillar.x;
      const dy = nextY - pillar.y;
      const minDist = pillar.radius + PLAYER_RADIUS;
      const dist = Math.hypot(dx, dy);
      if (dist < minDist) {
        const halfHeight = pillar.halfHeight ?? (pillar.kind === 'ARCH' ? ARCH_HALF_HEIGHT : undefined);
        if (halfHeight !== undefined) {
          const altitude = pillar.z ?? ARCH_ALTITUDE;
          const clearance = halfHeight + PLAYER_VERTICAL_RADIUS;
          if (Math.abs(nextZ - altitude) >= clearance) continue;
          if (Math.hypot(player.x - pillar.x, player.y - pillar.y) < minDist && Math.abs(player.z - altitude) >= clearance) {
            nextZ = altitude + Math.sign(player.z - altitude) * clearance;
            verticalVelocity = 0;
            continue;
          }
        }
        const nx = dist > 0.001 ? dx / dist : -1;
        const ny = dist > 0.001 ? dy / dist : 0;
        nextX = Math.max(0, Math.min(lengthM, pillar.x + nx * minDist));
        nextY = pillar.y + ny * minDist;
        const vn = velocity.x * nx + velocity.y * ny;
        if (vn < 0) {
          velocity = { x: velocity.x - vn * nx, y: velocity.y - vn * ny };
        }
      }
    }
    const horizontal = resolveIslandCollision({ x: nextX, y: nextY }, velocity, PLAYER_RADIUS, player, levelId);
    player = { ...horizontal.player, z: nextZ };
    velocity = horizontal.velocity;
    pitchRad += (0.28 * verticalVelocity / VERTICAL_SPEED - pitchRad) * (1 - Math.exp(-8 * dt));

    bio = stepBiometricGameplay(bio, {
      dtMs,
      nowMs: elapsedMs,
      player,
      pushingForward: move.x > 0,
      deltaBpm,
      breathBpm: input.breathBpm ?? null,
      breathStd,
      breathFresh: input.breathFresh && sensor.breathPenaltyEnabled,
      breathTrace: input.breathTrace,
      sensorMode: sensor.sensorMode,
      talking: cabinNoise || speechDecoyFired,
      eyesClosed: Boolean(input.eyesClosed),
      assistEyes: Boolean(input.assistEyes),
      assistVoice: Boolean(input.assistVoice),
      speechDecoyFired,
      manualDecoyFired,
      inBlackout: Boolean(blackoutZoneAt(state.hazards, player.x)),
      boosting,
      noisy: elapsedMs < torpedoNoiseUntilMs || elapsedMs < bio.gateAlarmUntilMs || elapsedMs < manualPingNoiseUntilMs
        || Boolean(input.pingFired || eyeShutterEdge || input.deployFlare || manualDecoyFired),
      eyeShutterFired: eyeShutterEdge,
      allowRam: difficulty === 'casual' && Boolean(input.assisted),
      pulseAlertBpm: DIFFICULTIES[difficulty].pulseAlertBpm,
      levelId,
    });
    eyeShutterEdge = false;
    speechDecoyFired = false;
    manualDecoyFired = false;
    if (bio.gateRamDamage) {
      hull = Math.max(0, hull - 1);
      lastExplosionMs = elapsedMs;
      if (hull <= 0) {
        if (checkpoint && checkpointRetries > 0) {
          checkpointRetries -= 1;
          hull = state.maxHull;
          oxygen = Math.max(oxygen, checkpoint.oxygen);
          player = { ...checkpoint.player };
          velocity = { x: 0, y: 0 };
          sector = sectorAt(player.x, levelId);
          predator = spawnCanyonPredator(sector, levelId);
          leviathanStunMs = 4500;
        } else {
          outcome = 'HULL_BREACH';
          break;
        }
      }
    }
    if (bio.cacheRewardGranted) {
      torpedoAmmo = Math.min(state.maxTorpedoes, torpedoAmmo + 1);
      flareCharges = Math.min(state.maxFlares, flareCharges + 1);
    }

    faceMissingMs = input.faceDetected === false ? faceMissingMs + dtMs : 0;
    faceBlind = faceMissingMs >= 3000;
    const moveSpeed = Math.hypot(velocity.x, velocity.y);
    const baseRingNoWeapon = staticRingLoad + 0.55 * moveSpeed + (faceBlind ? 60 : 0);
    const activeNoise = (elapsedMs < torpedoNoiseUntilMs ? TORPEDO_NOISE_BONUS : 0)
      + (elapsedMs < bio.gateAlarmUntilMs ? GATE_ALARM_NOISE_BONUS : 0)
      + (elapsedMs < manualPingNoiseUntilMs ? MANUAL_PING_NOISE_BONUS : 0);
    const deadSilent = bio.deadSilentActive && activeNoise === 0;
    floodlightsOn = !deadSilent;
    const baseRing = (baseRingNoWeapon + activeNoise) * bio.ringMultiplier;
    ringR = deadSilent ? DEAD_SILENT_RING_M : Math.max(18, baseRing);

    const nextSector = sectorAt(player.x, levelId);
    const crossedBoundary = nextSector !== sector;
    const keepPursuing = predator.state === 'HUNT' || predator.state === 'INVESTIGATE_ECHO';
    if (crossedBoundary) {
      sector = nextSector;
      if (!keepPursuing) {
        predator = spawnCanyonPredator(sector, levelId);
        leviathanStunMs = 0;
      }
    }

    if (flares.length > 0) {
      const aliveFlares = flares.filter((f) => elapsedMs < f.expiresMs);
      if (aliveFlares.length !== flares.length) flares = aliveFlares;
    }

    if (explosions.length > 0) {
      const aliveExplosions = explosions.filter((e) => elapsedMs < e.expiresMs);
      if (aliveExplosions.length !== explosions.length) explosions = aliveExplosions;
    }

    if (torpedoes.length > 0) {
      const remainingTorpedoes: Torpedo[] = [];
      for (const torp of torpedoes) {
        const nx = torp.x + torp.vx * dt;
        const ny = torp.y + torp.vy * dt;
        if (elapsedMs >= torp.expiresMs || nx <= 0 || nx >= lengthM || !isInsideCanyon(nx, ny, 0, levelId)
            || resolveIslandCollision({ x: nx, y: ny }, { x: torp.vx, y: torp.vy }, 0, torp, levelId).player.y !== ny) {
          continue;
        }

        let consumed = false;
        for (let i = 0; i < mines.length; i += 1) {
          const mine = mines[i]!;
          if (mine.triggered) continue;
          if (touchesMine({ x: nx, y: ny, z: torp.z }, mine, 8, 8)) {
            if (mines === state.mines) mines = [...mines];
            mines[i] = { ...mine, triggered: true };
            destroyedMineIds = [...destroyedMineIds, mine.id];
            minesDestroyed += 1;
            explosions = [...explosions, {
              id: `exp-mine-${elapsedMs}-${mine.id}`,
              kind: 'MINE_BLAST',
              x: mine.x,
              y: mine.y,
              z: mine.z,
              createdMs: elapsedMs,
              expiresMs: elapsedMs + EXPLOSION_DURATION_MS,
            }];
            lastExplosionMs = elapsedMs;
            consumed = true;
            break;
          }
        }
        if (consumed) continue;

        if (Math.hypot(nx - predator.x, ny - predator.y, torp.z - (predator.z ?? 0)) <= PREDATOR_RADIUS + 14) {
          const pushDx = predator.x - player.x;
          const pushDy = predator.y - player.y;
          const pushLen = Math.hypot(pushDx, pushDy) || 1;
          const knockX = predator.x + (pushDx / pushLen) * LEVIATHAN_KNOCKBACK;
          const knockY = predator.y + (pushDy / pushLen) * LEVIATHAN_KNOCKBACK;
          leviathanStunMs = elapsedMs < bio.deepEchoUntilMs ? LEVIATHAN_STUN_MS * 2 : LEVIATHAN_STUN_MS;
          leviathanHits += 1;
          predator = clampPredator({
            ...predator,
            x: knockX,
            y: knockY,
            state: 'RETREAT',
            target: null,
            loudMs: 0,
            quietMs: 0,
          }, predator, levelId);
          explosions = [...explosions, {
            id: `exp-lev-${elapsedMs}-${leviathanHits}`,
            kind: 'LEVIATHAN_HIT',
            x: nx,
            y: ny,
            z: torp.z,
            createdMs: elapsedMs,
            expiresMs: elapsedMs + EXPLOSION_DURATION_MS,
          }];
          lastExplosionMs = elapsedMs;
          continue;
        }

        remainingTorpedoes.push({ ...torp, x: nx, y: ny });
      }
      torpedoes = remainingTorpedoes;
    }

    let nearestFlare: Point | null = null;
    if (flares.length > 0) {
      let bestDist = Infinity;
      for (const f of flares) {
        const d = Math.hypot(f.x - predator.x, f.y - predator.y);
        if (d < bestDist) {
          bestDist = d;
          nearestFlare = f;
        }
      }
    }

    const lastSearchlightContact = predator.searchlight?.contact;
    predator = clampPredator(stepPredator(predator, {
      dtMs: crossedBoundary && !keepPursuing ? 0 : dtMs,
      elapsedMs,
      sector,
      player,
      ringR,
      echo: freshEcho,
      stunMs: leviathanStunMs,
      flare: nearestFlare,
      deadSilent,
      deltaBpm,
      searchlightEnabled: state.hazards.searchlightSectors.includes(sector),
      playerLit: floodlightsOn,
      playerMoving: Math.hypot(velocity.x, velocity.y, verticalVelocity) > 2,
      homeX: predatorHomeX(sector, levelId),
      speedMultiplier: (levelId ? CAMPAIGN_LEVELS[levelId].predatorSpeed : 1) * diffSpec.predatorSpeed,
      hearingBonusM: diffSpec.hearingBonusM,
      pulseAlertBpm: diffSpec.pulseAlertBpm,
    }), predator, levelId);
    if (predator.searchlight?.contact === 'EVADED' && lastSearchlightContact !== 'EVADED') {
      bio.signalImpacts = { ...bio.signalImpacts, BREATH: { kind: 'BREATH', effect: 'SEARCHLIGHT_EVADED', atMs: elapsedMs } };
    }
    freshEcho = null;
    const bioRegen = !boosting && !deadSilent ? bio.oxygenRegenPerSec * dt : 0;
    const oxygenBurn = oxygenPerSecond * dt * (deadSilent ? DEAD_SILENT_O2_MULTIPLIER : 1);
    oxygen = Math.min(100, Math.max(0, oxygen - oxygenBurn + bioRegen));

    for (let i = 0; i < supplyBeacons.length; i += 1) {
      const beacon = supplyBeacons[i]!;
      if (beacon.collected || !touches(player, beacon, PLAYER_RADIUS)) continue;
      if (supplyBeacons === state.supplyBeacons) supplyBeacons = [...supplyBeacons];
      supplyBeacons[i] = { ...beacon, collected: true };
      oxygen = Math.min(100, oxygen + 30);
      hull = Math.min(state.maxHull, hull + 1);
      torpedoAmmo = Math.min(state.maxTorpedoes, torpedoAmmo + 1);
      lastSupplyMs = elapsedMs;
    }
    for (let i = 0; i < mines.length; i += 1) {
      const mine = mines[i]!;
      if (mine.triggered || !touchesMine(player, mine, PLAYER_RADIUS, PLAYER_VERTICAL_RADIUS)) continue;
      if (mines === state.mines) mines = [...mines];
      mines[i] = { ...mine, triggered: true };
      hull = Math.max(0, hull - 1);
      hullFlashUntilMs = elapsedMs + 1200;
    }

    if (dontLook.phase === 'IDLE' && (input.triggerDontLookNow || (
      dontLook.triggeredCount < diffSpec.dontLookCount
      && sector >= 2
      && bio.activeGateId === null
      && elapsedMs - dontLook.lastFinishedAtMs >= DONT_LOOK_COOLDOWN_MS
      && Math.hypot(player.x - predator.x, player.y - predator.y) <= 320
    ))) {
      dontLook = triggerDontLook(dontLook, elapsedMs, difficulty);
    }
    if (dontLook.phase !== 'IDLE') {
      if (input.dontLookKeyHeld && (dontLook.phase === 'WARN' || dontLook.phase === 'PASS')) {
        unranked = true;
      }
      const dlRes = stepDontLook(dontLook, {
        dtMs,
        nowMs: elapsedMs,
        eyesClosed: Boolean(input.eyesClosed || input.dontLookKeyHeld),
        facePresent: input.dontLookKeyHeld ? true : input.faceDetected !== false && input.eyeTracked !== false,
      });
      dontLook = dlRes.state;
      if (dlRes.justStruck) {
        hull = Math.max(0, hull - 1);
        hullFlashUntilMs = elapsedMs + 1200;
        predator = {
          ...predator,
          state: 'HUNT',
          target: { x: player.x, y: player.y },
          z: player.z,
          loudMs: 3000,
          quietMs: 0,
        };
      }
    }

    const passingBy = deadSilent && (predator.state === 'INVESTIGATE_ECHO' || predator.searchlight?.contact === 'EVADED');
    if (hull === 0 || !isInsideCanyon(player.x, player.y, PLAYER_RADIUS, levelId)
        || (!passingBy && Math.hypot(player.x - predator.x, player.y - predator.y, player.z - (predator.z ?? 0)) <= CONTACT_DISTANCE)) {
      if (checkpoint && checkpointRetries > 0) {
        ({ player, oxygen, hull, torpedoAmmo, flareCharges } = checkpoint);
        checkpointRetries -= 1;
        lastRespawnMs = elapsedMs;
        sector = sectorAt(player.x, levelId);
        predator = spawnCanyonPredator(sector, levelId);
        velocity = { x: 0, y: 0 };
        verticalVelocity = pitchRad = headingRad = bankRad = 0;
        floodlightsOn = true;
        hullFlashUntilMs = 0;
        torpedoes = [];
        flares = [];
        explosions = [];
        torpedoCooldownMs = torpedoNoiseUntilMs = leviathanStunMs = 0;
        flareCooldownMs = flareCharges < state.maxFlares ? FLARE_RECHARGE_MS : 0;
        bio = { ...bio, activeGateId: null, breathHoldArmed: false, flatBreathMs: 0, deadSilentActive: false,
          gateAlarmUntilMs: 0, deepEchoUntilMs: 0 };
        ringR = Math.max(18, staticRingLoad * bio.ringMultiplier);
        break;
      }
      hull = 0;
      outcome = 'HULL_BREACH';
    } else if (oxygen <= 0) {
      outcome = 'O2_DEPLETED';
    } else if (player.x >= lengthM) {
      outcome = 'EXTRACTED';
    } else {
      for (const buoy of state.checkpointBuoys) {
        if (buoy.x <= (checkpoint?.player.x ?? -Infinity) || !touches(player, buoy, PLAYER_RADIUS)) continue;
        checkpoint = { id: buoy.id, player: { x: buoy.x, y: buoy.y, z: buoy.z }, oxygen, hull, torpedoAmmo, flareCharges };
        lastCheckpointMs = elapsedMs;
      }
    }
  } while (remainingMs > 0 && outcome === null);

  const respawned = lastRespawnMs > state.lastRespawnMs;
  const echo = respawned ? null : newEcho
    ? { ...newEcho, expiresMs: elapsedMs + ECHO_MS }
    : state.echo && elapsedMs < state.echo.expiresMs ? state.echo : null;
  const pingUntilMs = respawned ? 0
    : freshSample && (input.pingFired || input.eyeShutterFired || input.noisyPingFired) ? elapsedMs + PING_MS : state.pingUntilMs;
  return {
    levelId,
    difficulty,
    lengthM,
    nowMs,
    lastSampleMs,
    elapsedMs,
    status: outcome === null ? 'ACTIVE_DIVE' : 'DEBRIEF',
    outcome,
    player,
    velocity,
    verticalVelocity,
    pitchRad,
    headingRad,
    bankRad,
    boosting: !respawned && boosting,
    sector,
    activeRoad: activeRoadAt(player.x, player.y, levelId),
    predator,
    hazards: state.hazards,
    blackout: blackoutView(blackoutZoneAt(state.hazards, player.x), bio.deepEchoUntilMs > elapsedMs, pingUntilMs > elapsedMs),
    floodlightsOn,
    oxygen,
    hull,
    maxHull: state.maxHull,
    hullFlashUntilMs,
    mines,
    supplyBeacons,
    checkpointBuoys: state.checkpointBuoys,
    checkpoint,
    checkpointRetries,
    lastCheckpointMs,
    lastRespawnMs,
    rockPillars: state.rockPillars,
    torpedoes,
    torpedoAmmo,
    maxTorpedoes: state.maxTorpedoes,
    torpedoCooldownMs,
    torpedoNoiseUntilMs,
    flares,
    flareCharges,
    maxFlares: state.maxFlares,
    flareCooldownMs,
    explosions,
    leviathanStunMs,
    destroyedMineIds,
    minesDestroyed,
    leviathanHits,
    lastSupplyMs,
    lastExplosionMs,
    lastTorpedoMs,
    lastFlareMs,
    ringR,
    breathStd,
    cabinNoise,
    respiratoryLockPaused: cabinNoise,
    echo,
    pingUntilMs,
    calmSync: bio.calmSync,
    signalImpacts: bio.signalImpacts,
    pulseAggroActive: bio.pulseAggroActive,
    breathHoldArmed: bio.breathHoldArmed,
    flatBreathMs: bio.flatBreathMs,
    deadSilentActive: bio.deadSilentActive,
    deadSilentUses: bio.deadSilentUses,
    calmMs: bio.calmMs,
    deepEchoPings: bio.deepEchoPings,
    silentBallastActive: bio.silentBallastActive,
    breathPhase: bio.breathPhase,
    depthTrim: bio.depthTrim,
    listeningGates: bio.listeningGates,
    activeGateId: bio.activeGateId,
    resonanceCaches: bio.resonanceCaches,
    deepEchoUntilMs: bio.deepEchoUntilMs,
    gateAlarmUntilMs: bio.gateAlarmUntilMs,
    lastGateUnlockMs: bio.lastGateUnlockMs,
    lastCacheUnlockMs: bio.lastCacheUnlockMs,
    faceMissingMs,
    faceBlind,
    assisted,
    unranked,
    dontLook,
    manualPingNoiseUntilMs,
    opticalHint,
    error: null,
  };
}
