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
  activeRoadAt, canyonBoundsAt, CANYON_END_X as BEACON_X, isInsideCanyon, resolveIslandCollision, roadFeatureY,
  sectorAt, type CanyonRoad,
} from './canyonNetwork';
import { spawnPredator, stepPredator, type Point, type Predator, type Sector } from './predatorAi';
import type { NormalizedSample } from './sensorNormalizer';

export { halfWidth, sectorAt } from './canyonNetwork';

export interface DiveInput {
  nowMs: number;
  move: Point;
  boost?: boolean;
  fireTorpedo?: boolean;
  deployFlare?: boolean;
  sensor: NormalizedSample;
  breathBpm?: number | null;
  breathFresh?: boolean;
  breathTrace: readonly number[];
  opticalHint: string;
  pingFired: boolean;
  eyeShutterFired?: boolean;
  error?: SensorErrorEvent;
}

export interface SeaMine { id: string; x: number; y: number; radius: number; triggered: boolean }
export interface OxygenVent { id: string; x: number; y: number; radius: number; collected: boolean }
export interface ThermalPlume { id: string; x: number; y: number; radius: number }
export interface SalvagePod { id: string; x: number; y: number; radius: number; collected: boolean }
export type PillarKind = 'SPIRE' | 'ARCH' | 'WRECK_HULL';
export interface RockPillar { id: string; x: number; y: number; radius: number; kind: PillarKind }
export interface CurrentZone { id: string; x: number; y: number; radius: number; pushY: number }
export interface Torpedo { id: string; x: number; y: number; vx: number; vy: number; expiresMs: number }
export interface Flare { id: string; x: number; y: number; expiresMs: number }
export interface ExplosionEvent {
  id: string;
  kind: 'MINE_BLAST' | 'LEVIATHAN_HIT';
  x: number;
  y: number;
  createdMs: number;
  expiresMs: number;
}

export interface DiveState extends Pick<BiometricWorldState,
  'breathHoldArmed' | 'flatBreathMs' | 'deadSilentActive' | 'deadSilentUses' | 'calmMs' | 'deepEchoPings'> {
  nowMs: number;
  lastSampleMs: number | null;
  elapsedMs: number;
  status: 'ACTIVE_DIVE' | 'SENSOR_STALE' | 'SENSOR_ERROR' | 'DEBRIEF';
  outcome: DiveOutcome | null;
  player: Point;
  velocity: Point;
  headingRad: number;
  bankRad: number;
  boosting: boolean;
  inCurrent: boolean;
  sector: Sector;
  activeRoad: CanyonRoad | null;
  predator: Predator;
  oxygen: number;
  hull: number;
  maxHull: number;
  hullFlashUntilMs: number;
  inThermalPlume: boolean;
  mines: SeaMine[];
  oxygenVents: OxygenVent[];
  thermalPlumes: ThermalPlume[];
  salvagePods: SalvagePod[];
  rockPillars: RockPillar[];
  currents: CurrentZone[];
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
  salvageCollected: number;
  lastPickupMs: number;
  lastSalvageMs: number;
  lastExplosionMs: number;
  lastTorpedoMs: number;
  lastFlareMs: number;
  ringR: number;
  breathStd: number | null;
  cabinNoise: boolean;
  respiratoryLockPaused: boolean;
  echo: (Point & { expiresMs: number }) | null;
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
  opticalHint: string;
  error: SensorErrorEvent | null;
}

export const MOVE_PER_SECOND = 68;
export const BOOST_SPEED_MULTIPLIER = 1.62;
export const TORPEDO_SPEED = 260;
export const MAX_TORPEDOES = 3;
export const TORPEDO_COOLDOWN_MS = 1400;
export const TORPEDO_NOISE_BONUS = 160;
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
const PREDATOR_RADIUS = 10;
const CONTACT_DISTANCE = PLAYER_RADIUS + PREDATOR_RADIUS;
const MAX_STEP_MS = 50;
const ECHO_MS = 5000;
const PING_MS = 4000;
const MAX_TRACE_AMPLITUDE = 1e6;
const MAX_HULL = 3;
export function createWorldFeatures(): {
  mines: SeaMine[];
  oxygenVents: OxygenVent[];
  thermalPlumes: ThermalPlume[];
  salvagePods: SalvagePod[];
  rockPillars: RockPillar[];
  currents: CurrentZone[];
} {
  return {
    mines: ([
      [520, 64, 18], [780, -67, 18],
      [1280, 62, 18], [1560, -86, 18], [1820, -68, 18],
      [2180, 58, 14], [2420, -86, 14], [2660, 58, 14], [2840, -62, 14],
    ] as const).map(([x, offset, radius]) => ({ id: `mine-${x}`, x, y: roadFeatureY(x, offset, radius), radius, triggered: false })),
    oxygenVents: ([
      [640, -57], [1420, -55], [2080, -48], [2530, -49],
    ] as const).map(([x, offset]) => ({ id: `vent-${x}`, x, y: roadFeatureY(x, offset, 18), radius: 18, collected: false })),
    thermalPlumes: ([
      [460, 30], [1340, 90], [1740, 28], [2360, -18],
    ] as const).map(([x, offset]) => ({ id: `plume-${x}`, x, y: roadFeatureY(x, offset, 58), radius: 58 })),
    salvagePods: ([
      [700, 74], [1640, -72], [2480, 94],
    ] as const).map(([x, offset]) => ({ id: `salvage-${x}`, x, y: roadFeatureY(x, offset, 18), radius: 18, collected: false })),
    rockPillars: ([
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
    ] as const).map(([x, offset, radius, kind]) => ({ id: `pillar-${x}`, x, y: roadFeatureY(x, offset, radius), radius, kind })),
    currents: ([
      [560, 58, 60, 26],
      [1480, 54, 60, -26],
      [2340, 34, 52, 24],
    ] as const).map(([x, offset, radius, pushY]) => ({ id: `current-${x}`, x, y: roadFeatureY(x, offset, radius), radius, pushY })),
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

function clampPredator(predator: Predator, previous?: Point): Predator {
  const x = Math.max(0, Math.min(BEACON_X, predator.x));
  const bounds = canyonBoundsAt(x);
  const { player } = resolveIslandCollision({ x, y: predator.y }, { x: 0, y: 0 }, PREDATOR_RADIUS, previous);
  const y = Math.max(bounds.minY + PREDATOR_RADIUS + 0.0001, Math.min(bounds.maxY - PREDATOR_RADIUS - 0.0001, player.y));
  return x === predator.x && y === predator.y ? predator : { ...predator, x, y };
}

export function spawnCanyonPredator(sector: Sector): Predator {
  return clampPredator(spawnPredator(sector));
}

export function createDive(nowMs = 0): DiveState {
  const bio = createBiometricWorld();
  return {
    nowMs: Number.isFinite(nowMs) && nowMs >= 0 ? nowMs : 0,
    lastSampleMs: null,
    elapsedMs: 0,
    status: 'ACTIVE_DIVE',
    outcome: null,
    player: { x: 0, y: 0 },
    velocity: { x: 0, y: 0 },
    headingRad: 0,
    bankRad: 0,
    boosting: false,
    inCurrent: false,
    sector: 1,
    activeRoad: null,
    predator: spawnCanyonPredator(1),
    oxygen: 100,
    hull: MAX_HULL,
    maxHull: MAX_HULL,
    hullFlashUntilMs: 0,
    inThermalPlume: false,
    ...createWorldFeatures(),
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
    salvageCollected: 0,
    lastPickupMs: 0,
    lastSalvageMs: 0,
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
    return { ...state, nowMs, lastSampleMs, opticalHint, velocity: { x: 0, y: 0 }, boosting: false,
      breathHoldArmed: false, flatBreathMs: 0, deadSilentActive: false, status: 'SENSOR_ERROR', error };
  }
  if (error || tickMs > SENSOR_STALE_MS || nowMs - lastSampleMs > SENSOR_STALE_MS
      || (state.status === 'SENSOR_STALE' && !freshSample)) {
    return { ...state, nowMs, lastSampleMs, opticalHint, velocity: { x: 0, y: 0 }, boosting: false,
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
  const baseRingNoWeapon = 30 + load + (cabinNoise ? 160 : 0) + (boosting ? 38 : 0);
  const oxygenPerSecond = 0.54 + load * 0.004 + (cabinNoise ? 0.18 : 0) + (boosting ? 0.55 : 0);
  const targetSpeed = MOVE_PER_SECOND * (boosting ? BOOST_SPEED_MULTIPLIER : 1);
  const targetVx = steering ? (move.x / moveLength) * targetSpeed : 0;
  const targetVy = steering ? (move.y / moveLength) * targetSpeed : 0;
  const newEcho = freshSample && sensor.whisperStarted ? { x: state.player.x, y: state.player.y } : null;
  let freshEcho = newEcho;

  let bio: BiometricWorldState = {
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
    currentResistance: state.silentBallastActive ? 0.25 : 1,
    listeningGates: state.listeningGates,
    activeGateId: state.activeGateId,
    resonanceCaches: state.resonanceCaches,
    cacheRewardGranted: false,
    deepEchoUntilMs: state.deepEchoUntilMs,
    gateAlarmUntilMs: state.gateAlarmUntilMs,
    lastGateUnlockMs: state.lastGateUnlockMs,
    lastCacheUnlockMs: state.lastCacheUnlockMs,
  };
  let eyeShutterEdge = Boolean(input.eyeShutterFired);

  let {
    elapsedMs, player, velocity, headingRad, bankRad, inCurrent, sector, predator, oxygen, outcome,
    hull, hullFlashUntilMs, inThermalPlume, mines, oxygenVents, salvagePods,
    torpedoes, torpedoAmmo, torpedoCooldownMs, torpedoNoiseUntilMs,
    flares, flareCharges, flareCooldownMs, explosions, leviathanStunMs,
    destroyedMineIds, minesDestroyed, leviathanHits, salvageCollected,
    lastPickupMs, lastSalvageMs, lastExplosionMs, lastTorpedoMs, lastFlareMs,
  } = state;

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
      x: Math.max(0, Math.min(BEACON_X, player.x + aimX * 14)),
      y: player.y + aimY * 14,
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

  let ringR = baseRingNoWeapon + (elapsedMs < torpedoNoiseUntilMs ? TORPEDO_NOISE_BONUS : 0);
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

    let currentPushY = 0;
    inCurrent = false;
    for (const cur of state.currents) {
      if (touches(player, cur)) {
        inCurrent = true;
        currentPushY += cur.pushY * bio.currentResistance;
      }
    }

    if (dt > 0) {
      const rate = steering ? ACCEL_RATE : DRAG_RATE;
      const blend = 1 - Math.exp(-rate * dt);
      let vx = velocity.x + (targetVx - velocity.x) * blend;
      let vy = velocity.y + ((targetVy + currentPushY) - velocity.y) * blend;
      if (!steering && !inCurrent && Math.hypot(vx, vy) < STOP_SPEED_EPS) {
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
    }

    const prevX = player.x;
    let nextX = Math.max(0, Math.min(BEACON_X, player.x + velocity.x * dt));
    for (const gate of bio.listeningGates) {
      if (!gate.unlocked && prevX <= gate.x - GATE_BLOCK_OFFSET && nextX > gate.x - GATE_BLOCK_OFFSET) {
        nextX = gate.x - GATE_BLOCK_OFFSET;
        velocity = { x: 0, y: velocity.y };
      }
    }
    let nextY = player.y + velocity.y * dt;
    for (const pillar of state.rockPillars) {
      if (pillar.kind === 'ARCH') continue;
      const dx = nextX - pillar.x;
      const dy = nextY - pillar.y;
      const minDist = pillar.radius + PLAYER_RADIUS;
      const dist = Math.hypot(dx, dy);
      if (dist < minDist) {
        const nx = dist > 0.001 ? dx / dist : -1;
        const ny = dist > 0.001 ? dy / dist : 0;
        nextX = Math.max(0, Math.min(BEACON_X, pillar.x + nx * minDist));
        nextY = pillar.y + ny * minDist;
        const vn = velocity.x * nx + velocity.y * ny;
        if (vn < 0) {
          velocity = { x: velocity.x - vn * nx, y: velocity.y - vn * ny };
        }
      }
    }
    ({ player, velocity } = resolveIslandCollision({ x: nextX, y: nextY }, velocity, PLAYER_RADIUS, player));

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
      talking: cabinNoise || sensor.whisperStarted,
      boosting,
      noisy: elapsedMs < torpedoNoiseUntilMs || elapsedMs < bio.gateAlarmUntilMs
        || Boolean(input.pingFired || eyeShutterEdge || input.deployFlare),
      eyeShutterFired: eyeShutterEdge,
    });
    eyeShutterEdge = false;
    if (bio.cacheRewardGranted) {
      torpedoAmmo = Math.min(state.maxTorpedoes, torpedoAmmo + 1);
      flareCharges = Math.min(state.maxFlares, flareCharges + 1);
    }

    const activeNoise = (elapsedMs < torpedoNoiseUntilMs ? TORPEDO_NOISE_BONUS : 0)
      + (elapsedMs < bio.gateAlarmUntilMs ? GATE_ALARM_NOISE_BONUS : 0);
    const deadSilent = bio.deadSilentActive && activeNoise === 0;
    const baseRing = (baseRingNoWeapon + activeNoise) * bio.ringMultiplier;
    inThermalPlume = state.thermalPlumes.some((plume) => touches(player, plume));
    ringR = deadSilent ? DEAD_SILENT_RING_M : inThermalPlume ? Math.max(18, baseRing * 0.5) : Math.max(18, baseRing);

    const nextSector = sectorAt(player.x);
    const crossedBoundary = nextSector !== sector;
    if (crossedBoundary) {
      sector = nextSector;
      predator = spawnCanyonPredator(sector);
      leviathanStunMs = 0;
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
        if (elapsedMs >= torp.expiresMs || nx <= 0 || nx >= BEACON_X || !isInsideCanyon(nx, ny)
            || resolveIslandCollision({ x: nx, y: ny }, { x: torp.vx, y: torp.vy }, 0, torp).player.y !== ny) {
          continue;
        }

        let consumed = false;
        for (let i = 0; i < mines.length; i += 1) {
          const mine = mines[i]!;
          if (mine.triggered) continue;
          if (Math.hypot(nx - mine.x, ny - mine.y) <= mine.radius + 8) {
            if (mines === state.mines) mines = [...mines];
            mines[i] = { ...mine, triggered: true };
            destroyedMineIds = [...destroyedMineIds, mine.id];
            minesDestroyed += 1;
            explosions = [...explosions, {
              id: `exp-mine-${elapsedMs}-${mine.id}`,
              kind: 'MINE_BLAST',
              x: mine.x,
              y: mine.y,
              createdMs: elapsedMs,
              expiresMs: elapsedMs + EXPLOSION_DURATION_MS,
            }];
            lastExplosionMs = elapsedMs;
            consumed = true;
            break;
          }
        }
        if (consumed) continue;

        if (Math.hypot(nx - predator.x, ny - predator.y) <= PREDATOR_RADIUS + 14) {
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
          }, predator);
          explosions = [...explosions, {
            id: `exp-lev-${elapsedMs}-${leviathanHits}`,
            kind: 'LEVIATHAN_HIT',
            x: nx,
            y: ny,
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

    predator = clampPredator(stepPredator(predator, {
      dtMs: crossedBoundary ? 0 : dtMs,
      elapsedMs,
      sector,
      player,
      ringR,
      echo: freshEcho,
      stunMs: leviathanStunMs,
      flare: nearestFlare,
      deadSilent,
    }), predator);
    freshEcho = null;
    const bioRegen = !boosting && !deadSilent ? bio.oxygenRegenPerSec * dt : 0;
    const oxygenBurn = oxygenPerSecond * dt * (deadSilent ? DEAD_SILENT_O2_MULTIPLIER : 1);
    oxygen = Math.min(100, Math.max(0, oxygen - oxygenBurn + bioRegen));

    for (let i = 0; i < oxygenVents.length; i += 1) {
      const vent = oxygenVents[i]!;
      if (vent.collected || !touches(player, vent, PLAYER_RADIUS)) continue;
      if (oxygenVents === state.oxygenVents) oxygenVents = [...oxygenVents];
      oxygenVents[i] = { ...vent, collected: true };
      oxygen = Math.min(100, oxygen + 25);
      lastPickupMs = elapsedMs;
    }
    for (let i = 0; i < salvagePods.length; i += 1) {
      const pod = salvagePods[i]!;
      if (pod.collected || !touches(player, pod, PLAYER_RADIUS)) continue;
      if (salvagePods === state.salvagePods) salvagePods = [...salvagePods];
      salvagePods[i] = { ...pod, collected: true };
      hull = Math.min(state.maxHull, hull + 1);
      torpedoAmmo = Math.min(state.maxTorpedoes, torpedoAmmo + 1);
      salvageCollected += 1;
      lastSalvageMs = elapsedMs;
    }
    for (let i = 0; i < mines.length; i += 1) {
      const mine = mines[i]!;
      if (mine.triggered || !touches(player, mine, PLAYER_RADIUS)) continue;
      if (mines === state.mines) mines = [...mines];
      mines[i] = { ...mine, triggered: true };
      hull = Math.max(0, hull - 1);
      hullFlashUntilMs = elapsedMs + 1200;
    }

    const passingBy = deadSilent && predator.state === 'INVESTIGATE_ECHO';
    if (hull === 0 || !isInsideCanyon(player.x, player.y, PLAYER_RADIUS)
        || (!passingBy && Math.hypot(player.x - predator.x, player.y - predator.y) <= CONTACT_DISTANCE)) {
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
    headingRad,
    bankRad,
    boosting,
    inCurrent,
    sector,
    activeRoad: activeRoadAt(player.x, player.y),
    predator,
    oxygen,
    hull,
    maxHull: state.maxHull,
    hullFlashUntilMs,
    inThermalPlume,
    mines,
    oxygenVents,
    thermalPlumes: state.thermalPlumes,
    salvagePods,
    rockPillars: state.rockPillars,
    currents: state.currents,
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
    salvageCollected,
    lastPickupMs,
    lastSalvageMs,
    lastExplosionMs,
    lastTorpedoMs,
    lastFlareMs,
    ringR,
    breathStd,
    cabinNoise,
    respiratoryLockPaused: cabinNoise,
    echo,
    pingUntilMs: freshSample && (input.pingFired || input.eyeShutterFired) ? elapsedMs + PING_MS : state.pingUntilMs,
    calmSync: bio.calmSync,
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
    opticalHint,
    error: null,
  };
}
