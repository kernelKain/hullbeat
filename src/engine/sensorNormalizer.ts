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
export const RESTING_PULSE_WINDOW_MS = 5_000;
export const MIN_RESTING_PULSE_CONF = 40;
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

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export class SensorNormalizer {
  private mode: SensorMode = 'IDLE';
  private startedAt: number | null = null;
  private lastMs = -Infinity;
  private restingBpm: number | null;
  private restingSamples: Array<{ monoMs: number; bpm: number }> = [];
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

    const pulseConf = clampConfidence(frame.pulseConf);
    const pulse = pulseConf >= MIN_RESTING_PULSE_CONF
      ? sanitizeFiniteNumber(frame.pulseBpm, PULSE_BPM_RANGE.min, PULSE_BPM_RANGE.max)
      : null;

    const pulseMs = frame.pulseMs === undefined ? now : frame.pulseMs;
    if (this.restingBpm === null && frame.opticalCode === 0 && !frame.isTalking && pulseConf >= MIN_RESTING_PULSE_CONF
        && pulseMs !== null && pulseMs <= now && pulseMs > (this.restingSamples.at(-1)?.monoMs ?? -1)) {
      const candidate = sanitizeFiniteNumber(pulse, RESTING_PULSE_RANGE.min, RESTING_PULSE_RANGE.max);
      if (candidate !== null) {
        this.restingSamples.push({ monoMs: pulseMs, bpm: candidate });
        if (this.restingSamples.length > 600) this.restingSamples.shift();
        const spanMs = pulseMs - this.restingSamples[0]!.monoMs;
        if (elapsed >= RESTING_PULSE_AFTER_MS && spanMs >= RESTING_PULSE_WINDOW_MS) {
          this.restingBpm = Number(median(this.restingSamples.map((s) => s.bpm)).toFixed(2));
        }
      }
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
