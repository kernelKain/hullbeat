import { CAMPAIGN_LEVELS, type LevelId } from './campaign';
import type { ComposureGrade, SensorMode } from '../shared/contracts';
import { roadFeatureY } from './canyonNetwork';
import { centerY, PULSE_AGGRO_THRESHOLD, type Point } from './predatorAi';

export type BreathPhase = 'INHALE' | 'EXHALE' | 'STEADY';

type PulseImpact = { kind: 'PULSE'; effect: 'AGGRO_INCREASED'; deltaBpm: number; atMs: number };
type BreathImpact = { kind: 'BREATH'; effect: 'IRIS_SYNC' | 'SILENT_BALLAST' | 'DEAD_SILENT' | 'SEARCHLIGHT_EVADED'; atMs: number };
type SpeechImpact = { kind: 'SPEECH'; effect: 'DECOY_DEPLOYED' | 'VAULT_UNLOCKED'; atMs: number };
type ShutterImpact = { kind: 'SHUTTER'; effect: 'DEEP_ECHO' | 'BLACKOUT_REVEALED'; atMs: number };
export type SignalImpactEvent = PulseImpact | BreathImpact | SpeechImpact | ShutterImpact;
export type SignalImpacts = { readonly [K in SignalImpactEvent['kind']]?: Extract<SignalImpactEvent, { kind: K }> };

export interface ListeningGate {
  id: string;
  x: number;
  apertureY: number;
  apertureZ: number;
  apertureRadius: number;
  syncProgress: number; // 0..1
  bypassProgress: number; // 0..1
  unlocked: boolean;
  alarmTriggered: boolean;
}

export interface ResonanceCache {
  id: string;
  x: number;
  y: number;
  radius: number;
  unlocked: boolean;
}

export interface BiometricWorldState {
  signalImpacts: SignalImpacts;
  pulseAggroActive: boolean;
  breathHoldArmed: boolean;
  flatBreathMs: number;
  deadSilentActive: boolean;
  deadSilentUses: number;
  calmMs: number;
  deepEchoPings: number;
  calmSync: number; // 0..1
  silentBallastActive: boolean;
  breathPhase: BreathPhase;
  depthTrim: number; // -1..+1 (exhale sink .. inhale rise)
  oxygenRegenPerSec: number;
  ringMultiplier: number;
  listeningGates: ListeningGate[];
  activeGateId: string | null;
  resonanceCaches: ResonanceCache[];
  cacheRewardGranted: boolean;
  deepEchoUntilMs: number;
  gateAlarmUntilMs: number;
  lastGateUnlockMs: number;
  lastCacheUnlockMs: number;
}

export interface BiometricStepInput {
  dtMs: number;
  nowMs: number;
  player: Point & { z?: number };
  pushingForward?: boolean;
  boosting?: boolean;
  breathFresh?: boolean;
  noisy?: boolean;
  deltaBpm: number | null;
  breathBpm: number | null;
  breathStd: number | null;
  breathTrace: readonly number[];
  sensorMode: SensorMode;
  talking: boolean;
  speechDecoyFired?: boolean;
  manualDecoyFired?: boolean;
  inBlackout?: boolean;
  eyeShutterFired: boolean;
}

export const GATE_DETECT_RANGE = 115;
export const GATE_BLOCK_OFFSET = 14;
export const GATE_ALARM_NOISE_BONUS = 180;
export const GATE_ALARM_MS = 4500;
export const DEEP_ECHO_MS = 6500;
export const VOICE_CACHE_RANGE = 110;
export const DEAD_SILENT_CHARGE_MS = 2200;
export const DEAD_SILENT_WINDOW_MS = 6500;
export const DEAD_SILENT_RING_M = 10;
export const DEAD_SILENT_O2_MULTIPLIER = 2.4;
const GATE_SYNC_RATE = 0.4; // 2.5s calm hold -> unlock
const GATE_BYPASS_RATE = 0.85; // ~1.2s forced push -> emergency alarm bypass
const CALM_CHARGE_RATE = 0.28;
const CALM_DRAIN_RATE = 0.22;
const SILENT_BALLAST_THRESHOLD = 0.65;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function computeComposureGrade({ calmSeconds, totalSeconds, gateSilentUnlocks, breached }: {
  calmSeconds: number; totalSeconds: number; gateSilentUnlocks: number; breached: boolean;
}): ComposureGrade {
  const uptime = totalSeconds > 0 ? calmSeconds / totalSeconds : 0;
  if (!breached && uptime >= 0.75 && gateSilentUnlocks >= 3) return 'S';
  if (!breached && uptime >= 0.55 && gateSilentUnlocks >= 2) return 'A';
  if (!breached && uptime >= 0.35) return 'B';
  return 'C';
}

export function computeBreathPhase(trace: readonly number[]): BreathPhase {
  if (trace.length < 4) return 'STEADY';
  const tail = trace.slice(-6);
  const first = tail[0]!;
  const last = tail[tail.length - 1]!;
  const slope = last - first;
  if (slope > 0.08) return 'INHALE';
  if (slope < -0.08) return 'EXHALE';
  return 'STEADY';
}

export function createBiometricWorld(levelId?: LevelId): BiometricWorldState {
  const level = levelId ? CAMPAIGN_LEVELS[levelId] : null;
  return {
    signalImpacts: {},
    pulseAggroActive: false,
    breathHoldArmed: false,
    flatBreathMs: 0,
    deadSilentActive: false,
    deadSilentUses: 0,
    calmMs: 0,
    deepEchoPings: 0,
    calmSync: 0,
    silentBallastActive: false,
    breathPhase: 'STEADY',
    depthTrim: 0,
    oxygenRegenPerSec: 0,
    ringMultiplier: 1,
    listeningGates: (level?.gateXs ?? [760, 1740, 2680]).map((x, idx) => ({
      id: `gate-${idx + 1}`,
      x,
      apertureY: centerY(x),
      apertureZ: 0,
      apertureRadius: 20,
      syncProgress: 0,
      bypassProgress: 0,
      unlocked: false,
      alarmTriggered: false,
    })),
    activeGateId: null,
    resonanceCaches: ([
      [580, 94],
      [1490, 52],
      [2320, -42],
    ] as const).map(([baseX, offset], idx) => {
      const x = level ? Math.round(baseX * level.lengthM / 3000) : baseX;
      return {
        id: `cache-${idx + 1}`,
        x,
        y: roadFeatureY(x, offset, 20, levelId),
        radius: 20,
        unlocked: false,
      };
    }),
    cacheRewardGranted: false,
    deepEchoUntilMs: 0,
    gateAlarmUntilMs: 0,
    lastGateUnlockMs: 0,
    lastCacheUnlockMs: 0,
  };
}

export function stepBiometricGameplay(
  state: BiometricWorldState,
  input: BiometricStepInput,
): BiometricWorldState {
  const dt = Math.max(0, input.dtMs) / 1000;
  const breathPhase = computeBreathPhase(input.breathTrace);
  const targetTrim = breathPhase === 'INHALE' ? 0.75 : breathPhase === 'EXHALE' ? -0.75 : 0;
  const trimBlend = dt > 0 ? 1 - Math.exp(-4.5 * dt) : 0;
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
  const pulseRelaxed = input.deltaBpm === null || input.deltaBpm <= 8;
  const breathCalm = hasBreathSignal && (
    (input.breathBpm !== null ? input.breathBpm <= 16 : true)
    && (input.breathStd !== null ? input.breathStd <= 0.65 : true)
  );
  const breathErratic = hasBreathSignal && (
    (input.breathBpm !== null && input.breathBpm > 20)
    || (input.breathStd !== null && input.breathStd > 1.0)
  );
  const liveBreath = input.breathFresh && input.sensorMode === 'FULL_TELEMETRY';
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
    } else if (breathCalm && pulseRelaxed && !input.talking) {
      calmSync = clamp(calmSync + CALM_CHARGE_RATE * dt, 0, 1);
    } else if (breathErratic || !pulseRelaxed || input.talking) {
      calmSync = clamp(calmSync - CALM_DRAIN_RATE * dt, 0, 1);
    } else if (hasBreathSignal) {
      calmSync = clamp(calmSync - CALM_DRAIN_RATE * 0.35 * dt, 0, 1);
    }
  }

  const silentBallastActive = calmSync >= SILENT_BALLAST_THRESHOLD;
  const oxygenRegenPerSec = silentBallastActive ? 2.2 : 0;
  const ringMultiplier = silentBallastActive ? 0.65 : 1;
  let listeningGates = state.listeningGates;
  let activeGateId: string | null = null;
  let liveIrisSync = false;
  let gateAlarmUntilMs = state.gateAlarmUntilMs;
  let lastGateUnlockMs = state.lastGateUnlockMs;
  const calmEnoughForGate = !input.talking && !input.boosting && !input.noisy
    && (pulseCalm || breathCalm || calmSync >= 0.55);

  for (let i = 0; i < listeningGates.length; i += 1) {
    const gate = listeningGates[i]!;
    if (gate.unlocked) continue;
    const distAhead = gate.x - input.player.x;
    if (distAhead >= -GATE_BLOCK_OFFSET && distAhead <= GATE_DETECT_RANGE) {
      activeGateId = gate.id;
      let syncProgress = gate.syncProgress;
      let bypassProgress = gate.bypassProgress;
      let unlocked: boolean = gate.unlocked;
      let alarmTriggered: boolean = gate.alarmTriggered;

      if (deadSilentActive || calmEnoughForGate) {
        syncProgress = deadSilentActive ? 1 : clamp(syncProgress + GATE_SYNC_RATE * dt, 0, 1);
        liveIrisSync = Boolean(liveBreath && breathCalm && (gate.syncProgress === 0 || state.activeGateId !== gate.id)
          && syncProgress > gate.syncProgress);
        bypassProgress = clamp(bypassProgress - 0.5 * dt, 0, 1);
        if (syncProgress >= 1) {
          unlocked = true;
          lastGateUnlockMs = input.nowMs;
        }
      } else {
        syncProgress = clamp(syncProgress - 0.14 * dt, 0, 1);
        const aligned = Math.hypot(input.player.y - gate.apertureY, (input.player.z ?? 0) - gate.apertureZ) < gate.apertureRadius;
        if (aligned && input.pushingForward && distAhead <= GATE_BLOCK_OFFSET + 8) {
          bypassProgress = clamp(bypassProgress + GATE_BYPASS_RATE * dt, 0, 1);
          if (bypassProgress >= 1) {
            unlocked = true;
            alarmTriggered = true;
            gateAlarmUntilMs = Math.max(gateAlarmUntilMs, input.nowMs + GATE_ALARM_MS);
            lastGateUnlockMs = input.nowMs;
          }
        } else {
          bypassProgress = clamp(bypassProgress - 0.5 * dt, 0, 1);
        }
      }

      if (syncProgress !== gate.syncProgress || bypassProgress !== gate.bypassProgress || unlocked !== gate.unlocked) {
        if (listeningGates === state.listeningGates) listeningGates = [...listeningGates];
        listeningGates[i] = { ...gate, syncProgress, bypassProgress, unlocked, alarmTriggered };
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
    lastGateUnlockMs,
    lastCacheUnlockMs,
  };
}
