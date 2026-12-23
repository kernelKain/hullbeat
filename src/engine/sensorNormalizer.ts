import {
  BREATH_BPM_RANGE,
  DEGRADED_HYSTERESIS_MS,
  PULSE_BPM_RANGE,
  SENSOR_STALE_MS,
  clampConfidence,
  sanitizeFiniteNumber,
  type BiometricFrame,
  type SensorMode,
} from '../shared/contracts';

const RESTING_PULSE_AFTER_MS = 12_000;
const WARMUP_MS = 30_000;
export const RESTING_PULSE_RANGE = { min: 40, max: 110 } as const;
export const MIN_BREATH_CONFIDENCE = 45;

export interface NormalizedSample {
  monoMs: number;
  sensorMode: SensorMode;
  restingBpm: number | null;
  deltaBpm: number | null;
  respiratoryLockPaused: boolean;
  breathPenaltyEnabled: boolean;
  whisperStarted: boolean;
}

export class SensorNormalizer {
  private mode: SensorMode = 'IDLE';
  private startedAt: number | null = null;
  private lastMs = -Infinity;
  private restingBpm: number | null;
  private pendingSince: number | null = null;
  private talking = false;

  constructor(seedRestingBpm?: number) {
    this.restingBpm = sanitizeFiniteNumber(seedRestingBpm, RESTING_PULSE_RANGE.min, RESTING_PULSE_RANGE.max);
    if (this.restingBpm !== null) this.mode = 'PULSE_ACOUSTIC_DEGRADED';
  }

  update(frame: BiometricFrame): NormalizedSample | null {
    const now = frame.monoMs;
    if (!Number.isFinite(now) || now < 0 || now <= this.lastMs) return null;
    if (now - this.lastMs > SENSOR_STALE_MS) this.pendingSince = null;
    this.lastMs = now;
    this.startedAt ??= now;
    if (this.mode === 'IDLE') this.mode = 'WARMING_UP';
    const elapsed = now - this.startedAt;

    const pulse = clampConfidence(frame.pulseConf) > 0
      ? sanitizeFiniteNumber(frame.pulseBpm, PULSE_BPM_RANGE.min, PULSE_BPM_RANGE.max)
      : null;
    if (this.restingBpm === null && elapsed >= RESTING_PULSE_AFTER_MS
        && frame.opticalCode === 0 && !frame.isTalking) {
      this.restingBpm = sanitizeFiniteNumber(pulse, RESTING_PULSE_RANGE.min, RESTING_PULSE_RANGE.max);
    }

    const breath = sanitizeFiniteNumber(frame.breathBpm, BREATH_BPM_RANGE.min, BREATH_BPM_RANGE.max);
    const good = breath !== null && clampConfidence(frame.breathConf) >= MIN_BREATH_CONFIDENCE;
    const target = good ? 'FULL_TELEMETRY' : 'PULSE_ACOUSTIC_DEGRADED';
    if (this.mode === 'WARMING_UP' && this.restingBpm !== null && elapsed >= WARMUP_MS) {
      this.mode = target;
    } else if (this.mode === target || frame.isTalking) {
      this.pendingSince = null;
    } else if (this.mode !== 'WARMING_UP') {
      this.pendingSince ??= now;
      if (now - this.pendingSince >= DEGRADED_HYSTERESIS_MS) {
        this.mode = target;
        this.pendingSince = null;
      }
    }

    const whisperStarted = frame.isTalking && !this.talking;
    this.talking = frame.isTalking;
    return {
      monoMs: now,
      sensorMode: this.mode,
      restingBpm: this.restingBpm,
      deltaBpm: pulse === null || this.restingBpm === null ? null : pulse - this.restingBpm,
      respiratoryLockPaused: frame.isTalking,
      breathPenaltyEnabled: this.mode === 'FULL_TELEMETRY' && good && !frame.isTalking,
      whisperStarted,
    };
  }
}
