import { SensorNormalizer, type NormalizedSample } from '../engine/sensorNormalizer';
import { clampConfidence, type BiometricFrame, type SensorMode } from '../shared/contracts';

export const EQUALIZATION_TARGET_MS = 30_000;
export const PULSE_LOCK_TARGET_MS = 12_000;
export const EQUALIZATION_MAX_GRACE_MS = 35_000;

export interface EqualizationSnapshot {
  elapsedMs: number;
  progress: number;
  phase: 'OPTICAL' | 'PULSE_LOCK' | 'CHEST_BALLAST' | 'READY';
  framingOk: boolean;
  lightOk: boolean;
  eyeSignalSeen: boolean;
  silentOk: boolean;
  opticalCode: number;
  opticalHint: string;
  pulseBpm: number | null;
  pulseConf: number;
  restingBpm: number | null;
  breathBpm: number | null;
  breathConf: number;
  sensorMode: SensorMode;
  canLaunchEarly: boolean;
  readyToDive: boolean;
  entryMode: 'FULL_TELEMETRY' | 'PULSE_ACOUSTIC_DEGRADED';
  latestSample: NormalizedSample | null;
  latestFrame: BiometricFrame | null;
}

export const INITIAL_EQUALIZATION: EqualizationSnapshot = {
  elapsedMs: 0, progress: 0, phase: 'OPTICAL', framingOk: false, lightOk: false, eyeSignalSeen: false,
  silentOk: false, opticalCode: -1, opticalHint: '', pulseBpm: null, pulseConf: 0, restingBpm: null,
  breathBpm: null, breathConf: 0, sensorMode: 'IDLE', canLaunchEarly: false, readyToDive: false,
  entryMode: 'PULSE_ACOUSTIC_DEGRADED', latestSample: null, latestFrame: null,
};

export class EqualizationTracker {
  private readonly sensor: SensorNormalizer;
  private startedAtMs: number | null = null;
  private current = INITIAL_EQUALIZATION;

  constructor(seedRestingBpm?: number) {
    this.sensor = new SensorNormalizer(seedRestingBpm);
  }

  update(frame: BiometricFrame, lowLight: boolean): EqualizationSnapshot {
    const sample = this.sensor.update(frame);
    if (!sample) return this.current;
    this.startedAtMs ??= frame.monoMs;
    const elapsedMs = Math.max(0, frame.monoMs - this.startedAtMs);
    const { restingBpm, sensorMode } = sample;
    const graceExpired = elapsedMs >= EQUALIZATION_MAX_GRACE_MS;
    const canLaunchEarly = restingBpm !== null || graceExpired;
    const readyToDive = (elapsedMs >= EQUALIZATION_TARGET_MS && restingBpm !== null) || graceExpired;
    const phase = readyToDive ? 'READY' : restingBpm !== null ? 'CHEST_BALLAST'
      : elapsedMs >= PULSE_LOCK_TARGET_MS ? 'PULSE_LOCK' : 'OPTICAL';
    this.current = {
      elapsedMs,
      progress: Math.min(1, elapsedMs / EQUALIZATION_TARGET_MS),
      phase,
      framingOk: frame.opticalCode === 0,
      lightOk: !lowLight && frame.opticalCode !== 5,
      eyeSignalSeen: this.current.eyeSignalSeen || frame.earScore !== null || frame.isBlinking,
      silentOk: !frame.isTalking,
      opticalCode: frame.opticalCode,
      opticalHint: frame.opticalHint,
      pulseBpm: frame.pulseBpm,
      pulseConf: clampConfidence(frame.pulseConf),
      restingBpm,
      breathBpm: frame.breathBpm,
      breathConf: clampConfidence(frame.breathConf),
      sensorMode,
      canLaunchEarly,
      readyToDive,
      entryMode: sensorMode === 'FULL_TELEMETRY' ? sensorMode : 'PULSE_ACOUSTIC_DEGRADED',
      latestSample: sample,
      latestFrame: frame,
    };
    return this.current;
  }

  handOff(): { sensor: SensorNormalizer; sample: NormalizedSample | null; frame: BiometricFrame | null } {
    return { sensor: this.sensor, sample: this.current.latestSample, frame: this.current.latestFrame };
  }
}
