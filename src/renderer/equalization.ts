import { SensorNormalizer, type NormalizedSample } from '../engine/sensorNormalizer';
import { EyeCalibration, type EyeCalibrationPhase } from '../engine/eyeCalibration';
import type { EarThresholds } from '../engine/shutterDetector';
import { clampConfidence, type BiometricFrame, type SensorMode } from '../shared/contracts';

export const EQUALIZATION_TARGET_MS = 30_000;
export const PULSE_LOCK_TARGET_MS = 12_000;
export const EQUALIZATION_MAX_GRACE_MS = 35_000;
export const NO_PULSE_LOCK_NOTICE = 'No pulse lock: calm bonus off';

export interface EqualizationSnapshot {
  elapsedMs: number;
  progress: number;
  phase: 'OPTICAL' | 'PULSE_LOCK' | 'CHEST_BALLAST' | 'READY';
  framingOk: boolean;
  lightOk: boolean;
  eyeSignalSeen: boolean;
  eyeCalibration: EyeCalibrationPhase;
  silentOk: boolean;
  opticalCode: number;
  opticalHint: string;
  pulseBpm: number | null;
  pulseConf: number;
  restingBpm: number | null;
  noPulseLockNotice: string | null;
  earThresholds: EarThresholds | null;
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
  eyeCalibration: 'MISSING', silentOk: false, opticalCode: -1, opticalHint: '', pulseBpm: null, pulseConf: 0, restingBpm: null,
  noPulseLockNotice: null, earThresholds: null,
  breathBpm: null, breathConf: 0, sensorMode: 'IDLE', canLaunchEarly: false, readyToDive: false,
  entryMode: 'PULSE_ACOUSTIC_DEGRADED', latestSample: null, latestFrame: null,
};

export class EqualizationTracker {
  private readonly sensor: SensorNormalizer;
  private readonly eyes = new EyeCalibration();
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
    this.eyes.update(frame);
    const { restingBpm, sensorMode } = sample;
    const graceExpired = elapsedMs >= EQUALIZATION_MAX_GRACE_MS;
    const faceReady = frame.faceDetected !== false && frame.opticalCode !== 2;
    const canLaunchEarly = faceReady && (restingBpm !== null || graceExpired);
    const readyToDive = canLaunchEarly && elapsedMs >= EQUALIZATION_TARGET_MS;
    const phase = readyToDive ? 'READY' : restingBpm !== null ? 'CHEST_BALLAST'
      : elapsedMs >= PULSE_LOCK_TARGET_MS ? 'PULSE_LOCK' : 'OPTICAL';
    this.current = {
      elapsedMs,
      progress: Math.min(1, elapsedMs / EQUALIZATION_TARGET_MS),
      phase,
      framingOk: faceReady && frame.opticalCode === 0,
      lightOk: !lowLight && frame.opticalCode !== 5,
      eyeSignalSeen: this.current.eyeSignalSeen || frame.earScore !== null || frame.isBlinking,
      silentOk: !frame.isTalking,
      opticalCode: frame.opticalCode,
      opticalHint: faceReady ? frame.opticalHint : 'Center one face in view to start gesture tracking.',
      pulseBpm: frame.pulseBpm,
      pulseConf: clampConfidence(frame.pulseConf),
      restingBpm,
      noPulseLockNotice: graceExpired && restingBpm === null ? NO_PULSE_LOCK_NOTICE : null,
      eyeCalibration: this.eyes.phase,
      earThresholds: this.eyes.thresholds,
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

  handOff(): {
    sensor: SensorNormalizer;
    sample: NormalizedSample | null;
    frame: BiometricFrame | null;
    earThresholds: EarThresholds | null;
  } {
    return {
      sensor: this.sensor,
      sample: this.current.latestSample,
      frame: this.current.latestFrame,
      earThresholds: this.current.earThresholds,
    };
  }
}
