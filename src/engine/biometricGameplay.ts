import {
  createBioLock,
  HOLD_MS,
  pickSignals,
  stepBioLock,
  type BioLock,
  type SignalFlags,
} from './bioLock';
import { CAMPAIGN_LEVELS, type LevelId } from './campaign';
import { canyonBoundsAt, roadFeatureY, sectorStart } from './canyonNetwork';
import { DEFAULT_DIFFICULTY, DIFFICULTIES, type DifficultyId } from './difficulty';
import type { SensorMode } from '../shared/contracts';
import { centerY, PULSE_AGGRO_THRESHOLD } from './predatorAi';

export type BreathPhase = 'INHALE' | 'EXHALE' | 'HOLD';
export type ComposureGrade = 'S' | 'A' | 'B' | 'C';
export type SignalImpactEvent =
  | { kind: 'PULSE'; effect: 'AGGRO_INCREASED'; atMs: number; deltaBpm: number }
  | { kind: 'BREATH'; effect: 'SILENT_BALLAST' | 'IRIS_SYNC' | 'DEAD_SILENT' | 'SEARCHLIGHT_EVADED'; atMs: number }
  | { kind: 'SPEECH'; effect: 'DECOY_DEPLOYED' | 'VAULT_UNLOCKED'; atMs: number }
  | { kind: 'SHUTTER'; effect: 'DEEP_ECHO' | 'BLACKOUT_REVEALED'; atMs: number };

export type SignalImpacts = Partial<{ [K in SignalImpactEvent['kind']]: Extract<SignalImpactEvent, { kind: K }> }>;

export interface ListeningGate {
  readonly id: string;
  readonly x: number;
  readonly apertureY: number;
  readonly apertureZ: number;
  readonly apertureRadius: number;
  readonly unlocked: boolean;
  readonly syncProgress: number;
  readonly bypassProgress: number;
  readonly alarmTriggered: boolean;
  readonly engaged: boolean;
  readonly bioLock: BioLock;
}

export interface ResonanceCache {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly radius: number;
  readonly unlocked: boolean;
  readonly label: string;
}

export interface BiometricWorldState {
  readonly calmSync: number;
  readonly silentBallastActive: boolean;
  readonly breathPhase: BreathPhase;
  readonly depthTrim: number;
  readonly oxygenRegenPerSec: number;
  readonly ringMultiplier: number;
  listeningGates: ListeningGate[];
  readonly activeGateId: string | null;
  resonanceCaches: ResonanceCache[];
  readonly cacheRewardGranted: boolean;
  readonly deepEchoUntilMs: number;
  readonly gateAlarmUntilMs: number;
  gateRamDamage?: boolean;
  readonly lastGateUnlockMs: number;
  readonly lastCacheUnlockMs: number;
  readonly breathHoldArmed: boolean;
  readonly flatBreathMs: number;
  readonly deadSilentActive: boolean;
  readonly deadSilentUses: number;
  readonly calmMs: number;
  readonly deepEchoPings: number;
  readonly pulseAggroActive: boolean;
  signalImpacts: SignalImpacts;
}

export interface BiometricStepInput {
  readonly dtMs: number;
  readonly nowMs: number;
  readonly player: { readonly x: number; readonly y: number; readonly z?: number };
  readonly deltaBpm: number | null;
  readonly breathBpm: number | null;
  readonly breathStd: number | null;
  readonly breathTrace: readonly number[];
  readonly breathFresh?: boolean;
  readonly sensorMode: SensorMode;
  readonly talking: boolean;
  readonly eyesClosed?: boolean;
  readonly assistEyes?: boolean;
  readonly assistVoice?: boolean;
  readonly speechDecoyFired?: boolean;
  readonly manualDecoyFired?: boolean;
  readonly inBlackout?: boolean;
  readonly boosting?: boolean;
  readonly noisy?: boolean;
  readonly pushingForward?: boolean;
  readonly eyeShutterFired: boolean;
  readonly allowRam?: boolean;
  readonly pulseAlertBpm?: number;
  readonly levelId?: LevelId;
}

export const GATE_DETECT_RANGE = 115;
export const GATE_BLOCK_OFFSET = 20;
export const GATE_APERTURE_RADIUS = 20;
export const VOICE_CACHE_RANGE = 135;
export const DEEP_ECHO_MS = 6_500;
export const GATE_ALARM_MS = 5_000;
export const DEAD_SILENT_CHARGE_MS = 2_200;
export const DEAD_SILENT_WINDOW_MS = 6_500;
export const DEAD_SILENT_RING_M = 10;
export const DEAD_SILENT_O2_MULTIPLIER = 2.4;
export const GATE_ALARM_NOISE_BONUS = 180;
const CALM_CHARGE_RATE = 0.28;
const CALM_DRAIN_RATE = 0.34;
const SILENT_BALLAST_THRESHOLD = 0.65;
const GATE_BYPASS_RATE = 0.85;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function computeComposureGrade(stats: {
  calmSeconds: number;
  totalSeconds: number;
  gateSilentUnlocks: number;
  breached: boolean;
}): ComposureGrade {
  if (stats.breached) return 'C';
  const ratio = stats.totalSeconds > 0 ? stats.calmSeconds / stats.totalSeconds : 0;
  if (ratio >= 0.7 && stats.gateSilentUnlocks >= 3) return 'S';
  if (ratio >= 0.5 && stats.gateSilentUnlocks >= 2) return 'A';
  return 'B';
}

export function computeBreathPhase(trace: readonly number[]): BreathPhase {
  if (trace.length < 4) return 'HOLD';
  const n = trace.length;
  const recent = (trace[n - 1]! + trace[n - 2]!) * 0.5;
  const earlier = (trace[n - 3]! + trace[n - 4]!) * 0.5;
  const slope = recent - earlier;
  if (slope > 0.035) return 'INHALE';
  if (slope < -0.035) return 'EXHALE';
  return 'HOLD';
}

function gateSeedFor(levelId: LevelId | undefined, index: number): number {
  return ((levelId ?? 1) * 131 + (index + 1) * 977) >>> 0;
}

function gateAt(id: string, x: number, levelId: LevelId | undefined, index: number, difficulty: DifficultyId): ListeningGate {
  const { minY, maxY } = canyonBoundsAt(x, levelId);
  const diff = DIFFICULTIES[difficulty];
  const steps = pickSignals(diff.signalsPerGate, { EYES: true, VOICE: true, BREATH: true, PULSE: true }, gateSeedFor(levelId, index));
  return {
    id, x, apertureY: levelId ? (minY + maxY) / 2 : centerY(x), apertureZ: 0, apertureRadius: GATE_APERTURE_RADIUS,
    unlocked: false, syncProgress: 0, bypassProgress: 0, alarmTriggered: false, engaged: false,
    bioLock: createBioLock(steps, diff.signalWindowMs),
  };
}

export function createBiometricWorld(levelId?: LevelId, difficulty: DifficultyId = DEFAULT_DIFFICULTY): BiometricWorldState {
  const level = levelId ? CAMPAIGN_LEVELS[levelId] : null;
  const gateXs = level?.gateXs ?? [760, 1740, 2680];
  const listeningGates: ListeningGate[] = gateXs.map((x, i) => gateAt(`gate-${i + 1}`, x, levelId, i, difficulty));
  const resonanceCaches: ResonanceCache[] = ([
    [580, 94],
    [1490, 52],
    [2320, -42],
  ] as const).map(([baseX, offset], idx) => {
    const x = level ? Math.round(baseX * level.lengthM / 3000) : baseX;
    return {
      id: `cache-${idx + 1}`,
      x,
      y: roadFeatureY(x, offset, 20, levelId),
      z: 0,
      radius: 20,
      unlocked: false,
      label: `VAULT ${idx + 1}`,
    };
  });

  return {
    calmSync: 0,
    silentBallastActive: false,
    breathPhase: 'HOLD',
    depthTrim: 0,
    oxygenRegenPerSec: 0,
    ringMultiplier: 1,
    listeningGates,
    activeGateId: null,
    resonanceCaches,
    cacheRewardGranted: false,
    deepEchoUntilMs: 0,
    gateAlarmUntilMs: 0,
    gateRamDamage: false,
    lastGateUnlockMs: -1,
    lastCacheUnlockMs: -1,
    breathHoldArmed: false,
    flatBreathMs: 0,
    deadSilentActive: false,
    deadSilentUses: 0,
    calmMs: 0,
    deepEchoPings: 0,
    pulseAggroActive: false,
    signalImpacts: {},
  };
}

export function stepBiometricGameplay(
  state: BiometricWorldState,
  input: BiometricStepInput,
): BiometricWorldState {
  const dt = Math.max(0, input.dtMs) / 1000;
  const breathPhase = computeBreathPhase(input.breathTrace);
  const targetTrim = breathPhase === 'INHALE' ? 1 : breathPhase === 'EXHALE' ? -1 : 0;
  const trimBlend = 1 - Math.exp(-5.5 * dt);
  const depthTrim = state.depthTrim + (targetTrim - state.depthTrim) * trimBlend;

  let traceAmp = 0;
  if (input.breathTrace.length >= 4) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const v of input.breathTrace) {
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    traceAmp = hi - lo;
  }
  const hasBreathSignal = traceAmp >= 0.04 || (input.breathBpm !== null && input.breathBpm > 0);
  const pulseCalm = input.deltaBpm !== null && input.deltaBpm <= 6;
  const pulseRelaxed = input.deltaBpm !== null && input.deltaBpm <= 8;
  const pulseHigh = input.deltaBpm !== null && input.deltaBpm > 8;
  const breathCalm = hasBreathSignal && (
    (input.breathBpm !== null ? input.breathBpm <= 16 : true)
    && (input.breathStd !== null ? input.breathStd <= 0.65 : true)
  );
  const breathErratic = hasBreathSignal && (
    (input.breathBpm !== null && input.breathBpm > 20)
    || (input.breathStd !== null && input.breathStd > 1.0)
  );
  const liveBreath = Boolean(input.breathFresh && input.sensorMode === 'FULL_TELEMETRY');
  const tail = input.breathTrace.slice(-6);
  const holdSignal = input.breathFresh && input.sensorMode === 'FULL_TELEMETRY' && tail.length === 6
    && tail.every(Number.isFinite) && input.breathBpm !== null && input.breathBpm > 0
    && input.deltaBpm !== null && input.deltaBpm <= 6
    && !input.talking && !input.boosting && !input.noisy;
  const tailRange = holdSignal ? Math.max(...tail) - Math.min(...tail) : Infinity;
  const movingChest = holdSignal && tailRange >= 0.055;
  const breathHoldArmed = Boolean(holdSignal && (movingChest || (state.breathHoldArmed && tailRange <= 0.025)));
  const endOfHold = DEAD_SILENT_CHARGE_MS + DEAD_SILENT_WINDOW_MS;
  const flatBreathMs = breathHoldArmed && tailRange <= 0.025
    ? Math.min(endOfHold, state.flatBreathMs + Math.max(0, input.dtMs)) : 0;
  const deadSilentActive = flatBreathMs >= DEAD_SILENT_CHARGE_MS && flatBreathMs < endOfHold;

  let calmSync = state.calmSync;
  if (dt > 0) {
    if (input.sensorMode === 'PULSE_ACOUSTIC_DEGRADED') {
      calmSync = clamp(calmSync + (pulseCalm ? CALM_CHARGE_RATE * 0.8 : -CALM_DRAIN_RATE) * dt, 0, 1);
    } else if (input.breathFresh === false) {
      calmSync = clamp(calmSync - CALM_DRAIN_RATE * dt, 0, 1);
    } else if (breathCalm && (pulseRelaxed || input.deltaBpm === null) && !input.talking) {
      calmSync = clamp(calmSync + CALM_CHARGE_RATE * dt, 0, 1);
    } else if (breathErratic || pulseHigh || input.talking) {
      calmSync = clamp(calmSync - CALM_DRAIN_RATE * dt, 0, 1);
    } else if (hasBreathSignal) {
      calmSync = clamp(calmSync - CALM_DRAIN_RATE * 0.35 * dt, 0, 1);
    }
  }

  const silentBallastActive = calmSync >= SILENT_BALLAST_THRESHOLD;
  const oxygenRegenPerSec = silentBallastActive && pulseRelaxed ? 2.2 : 0;
  const ringMultiplier = silentBallastActive ? 0.65 : 1;

  const working: SignalFlags = {
    EYES: true,
    VOICE: true,
    BREATH: liveBreath && hasBreathSignal,
    PULSE: input.deltaBpm !== null,
  };
  const pulseLimit = input.pulseAlertBpm ?? PULSE_AGGRO_THRESHOLD;
  const held: SignalFlags = {
    EYES: Boolean(input.eyesClosed || input.eyeShutterFired || input.assistEyes),
    VOICE: Boolean(input.talking || input.assistVoice),
    BREATH: Boolean(liveBreath && breathCalm && !input.talking),
    PULSE: Boolean(input.deltaBpm !== null && input.deltaBpm <= pulseLimit),
  };

  let listeningGates = state.listeningGates;
  let activeGateId: string | null = null;
  let liveIrisSync = false;
  let gateAlarmUntilMs = state.gateAlarmUntilMs;
  let gateRamDamage = false;
  let lastGateUnlockMs = state.lastGateUnlockMs;

  for (let i = 0; i < listeningGates.length; i += 1) {
    const gate = listeningGates[i]!;
    if (gate.unlocked) continue;
    const distAhead = gate.x - input.player.x;
    if (gate.engaged && (distAhead < -GATE_BLOCK_OFFSET || distAhead > GATE_DETECT_RANGE)) {
      if (listeningGates === state.listeningGates) listeningGates = [...listeningGates];
      listeningGates[i] = {
        ...gate, engaged: false, bypassProgress: 0,
        syncProgress: gate.bioLock.index / gate.bioLock.steps.length,
        bioLock: { ...gate.bioLock, heldMs: 0, missingSignalMs: 0 },
      };
      continue;
    }
    if (distAhead >= -GATE_BLOCK_OFFSET && distAhead <= GATE_DETECT_RANGE) {
      activeGateId = gate.id;
      // Keep the preview stable; stepBioLock handles sustained signal loss.
      const bioLock = gate.bioLock;
      const engaged = true;

      const nextLock = stepBioLock(bioLock, { dtMs: input.dtMs, held, working });
      const wanted = nextLock.steps[nextLock.index];
      const stepProgress = nextLock.open ? 1
        : (nextLock.index + (wanted ? nextLock.heldMs / HOLD_MS[wanted] : 0)) / Math.max(1, nextLock.steps.length);
      let syncProgress = clamp(stepProgress, 0, 1);
      let bypassProgress = gate.bypassProgress;
      let unlocked: boolean = nextLock.open;
      let alarmTriggered: boolean = gate.alarmTriggered;

      if (nextLock.failures > bioLock.failures) {
        alarmTriggered = true;
        gateAlarmUntilMs = Math.max(gateAlarmUntilMs, input.nowMs + GATE_ALARM_MS);
      }

      if (unlocked) {
        lastGateUnlockMs = input.nowMs;
        if (liveBreath && bioLock.steps.includes('BREATH')) liveIrisSync = true;
      } else {
        if (liveBreath && wanted === 'BREATH' && held.BREATH && syncProgress > gate.syncProgress && (gate.syncProgress === 0 || state.activeGateId !== gate.id)) {
          liveIrisSync = true;
        }
        // On Casual ONLY, ramming works but costs one hull plate and triggers alarm.
        const aligned = Math.hypot(input.player.y - gate.apertureY, (input.player.z ?? 0) - gate.apertureZ) < gate.apertureRadius;
        if (input.allowRam && aligned && input.pushingForward && distAhead <= GATE_BLOCK_OFFSET + 8) {
          bypassProgress = clamp(bypassProgress + GATE_BYPASS_RATE * dt, 0, 1);
          if (bypassProgress >= 1) {
            unlocked = true;
            alarmTriggered = true;
            gateRamDamage = true;
            gateAlarmUntilMs = Math.max(gateAlarmUntilMs, input.nowMs + GATE_ALARM_MS);
            lastGateUnlockMs = input.nowMs;
          }
        } else {
          bypassProgress = clamp(bypassProgress - 0.5 * dt, 0, 1);
        }
      }

      if (
        syncProgress !== gate.syncProgress
        || bypassProgress !== gate.bypassProgress
        || unlocked !== gate.unlocked
        || alarmTriggered !== gate.alarmTriggered
        || engaged !== gate.engaged
        || nextLock !== gate.bioLock
      ) {
        if (listeningGates === state.listeningGates) listeningGates = [...listeningGates];
        listeningGates[i] = {
          ...gate,
          syncProgress,
          bypassProgress,
          unlocked,
          alarmTriggered,
          engaged,
          bioLock: nextLock,
        };
      }
      break;
    }
  }

  let resonanceCaches = state.resonanceCaches;
  let cacheRewardGranted = false;
  let lastCacheUnlockMs = state.lastCacheUnlockMs;
  if (input.talking || input.manualDecoyFired) {
    for (let i = 0; i < resonanceCaches.length; i += 1) {
      const cache = resonanceCaches[i]!;
      if (cache.unlocked) continue;
      if (Math.hypot(input.player.x - cache.x, input.player.y - cache.y) <= VOICE_CACHE_RANGE) {
        if (resonanceCaches === state.resonanceCaches) resonanceCaches = [...resonanceCaches];
        resonanceCaches[i] = { ...cache, unlocked: true };
        cacheRewardGranted = true;
        lastCacheUnlockMs = input.nowMs;
      }
    }
  }

  const deepEchoUntilMs = input.eyeShutterFired
    ? Math.max(state.deepEchoUntilMs, input.nowMs + DEEP_ECHO_MS)
    : state.deepEchoUntilMs;

  const atMs = input.nowMs;
  const pulseAggroActive = input.deltaBpm !== null && input.deltaBpm >= (state.pulseAggroActive ? 9 : PULSE_AGGRO_THRESHOLD);
  let signalImpacts = state.signalImpacts;
  if (pulseAggroActive && !state.pulseAggroActive && input.deltaBpm !== null) {
    signalImpacts = { ...signalImpacts, PULSE: { kind: 'PULSE', effect: 'AGGRO_INCREASED', atMs, deltaBpm: input.deltaBpm } };
  }
  const breathEffect = deadSilentActive && !state.deadSilentActive ? 'DEAD_SILENT' : liveIrisSync ? 'IRIS_SYNC'
    : liveBreath && silentBallastActive && !state.silentBallastActive ? 'SILENT_BALLAST' : null;
  if (breathEffect) signalImpacts = { ...signalImpacts, BREATH: { kind: 'BREATH', effect: breathEffect, atMs } };
  const speechEffect = cacheRewardGranted && input.talking ? 'VAULT_UNLOCKED' : input.speechDecoyFired ? 'DECOY_DEPLOYED' : null;
  if (speechEffect) signalImpacts = { ...signalImpacts, SPEECH: { kind: 'SPEECH', effect: speechEffect, atMs } };
  if (input.eyeShutterFired) {
    signalImpacts = { ...signalImpacts, SHUTTER: { kind: 'SHUTTER', atMs, effect: input.inBlackout ? 'BLACKOUT_REVEALED' : 'DEEP_ECHO' } };
  }
  return {
    signalImpacts,
    pulseAggroActive,
    breathHoldArmed,
    flatBreathMs,
    deadSilentActive,
    deadSilentUses: state.deadSilentUses + Number(deadSilentActive && !state.deadSilentActive),
    calmMs: state.calmMs + (silentBallastActive && pulseRelaxed && !input.talking ? Math.max(0, input.dtMs) : 0),
    deepEchoPings: state.deepEchoPings + Number(input.eyeShutterFired),
    calmSync,
    silentBallastActive,
    breathPhase,
    depthTrim,
    oxygenRegenPerSec,
    ringMultiplier,
    listeningGates,
    activeGateId,
    resonanceCaches,
    cacheRewardGranted,
    deepEchoUntilMs,
    gateAlarmUntilMs,
    gateRamDamage,
    lastGateUnlockMs,
    lastCacheUnlockMs,
  };
}
