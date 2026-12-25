import { describe, expect, it } from 'vitest';
import type { BiometricFrame } from '../shared/contracts';
import { SensorNormalizer } from './sensorNormalizer';

function frame(monoMs: number, overrides: Partial<BiometricFrame> = {}): BiometricFrame {
  return {
    seq: monoMs,
    monoMs,
    pulseBpm: 70,
    pulseConf: 80,
    pulseStable: true,
    ppgTrace: [],
    breathBpm: 12,
    breathConf: 45,
    breathStable: true,
    breathTrace: [],
    isTalking: false,
    isBlinking: false,
    earScore: null,
    opticalCode: 0,
    opticalHint: '',
    sensorMode: 'IDLE',
    ...overrides,
  };
}

describe('SensorNormalizer', () => {
  it('requires new pulse measurements rather than repeated copies for calibration', () => {
    const sensor = new SensorNormalizer();
    sensor.update(frame(0, { pulseBpm: null }));
    for (let ms = 7000; ms <= 12000; ms += 100) {
      expect(sensor.update(frame(ms, { pulseMs: 7000 }))?.restingBpm).toBeNull();
    }
    expect(sensor.update(frame(12100, { pulseMs: 12100 }))?.restingBpm).toBe(70);
  });
  it('withholds pulse benefits below 40% even after calibration', () => {
    const sensor = new SensorNormalizer(70);
    expect(sensor.update(frame(0, { pulseConf: 39 }))?.deltaBpm).toBeNull();
    expect(sensor.update(frame(50, { pulseConf: 40 }))?.deltaBpm).toBe(0);
  });
  it('reuses resting pulse on a new dive but waits for fresh breathing confidence', () => {
    const sensor = new SensorNormalizer(68);
    expect(sensor.update(frame(100, { pulseBpm: null, breathBpm: null, breathConf: 0 }))).toMatchObject({
      restingBpm: 68, deltaBpm: null, sensorMode: 'PULSE_ACOUSTIC_DEGRADED', breathPenaltyEnabled: false,
    });
    expect(sensor.update(frame(200))).toMatchObject({
      deltaBpm: 2, sensorMode: 'PULSE_ACOUSTIC_DEGRADED', breathPenaltyEnabled: false,
    });
    expect(sensor.update(frame(1700))?.sensorMode).toBe('PULSE_ACOUSTIC_DEGRADED');
    expect(sensor.update(frame(3200))).toMatchObject({
      deltaBpm: 2, sensorMode: 'FULL_TELEMETRY', breathPenaltyEnabled: true,
    });
  });

  it('locks resting pulse at 12 seconds and preserves signed deltas without rebasing', () => {
    const sensor = new SensorNormalizer();
    expect(sensor.update(frame(0))?.sensorMode).toBe('WARMING_UP');
    expect(sensor.update(frame(11_999))?.restingBpm).toBeNull();
    expect(sensor.update(frame(12_000))?.restingBpm).toBe(70);
    expect(sensor.update(frame(30_000, { pulseBpm: 88 }))?.deltaBpm).toBe(18);
    expect(sensor.update(frame(30_100, { isTalking: true }))?.whisperStarted).toBe(true);
    expect(sensor.update(frame(30_200, { isTalking: true }))?.whisperStarted).toBe(false);
    expect(sensor.update(frame(30_300, { pulseBpm: 62 }))).toMatchObject({
      restingBpm: 70,
      deltaBpm: -8,
    });
  });

  const unsuitableBaseline: [string, Partial<BiometricFrame>][] = [
    ['111 BPM', { pulseBpm: 111 }],
    ['39 BPM', { pulseBpm: 39 }],
    ['nonfinite pulse', { pulseBpm: Number.NaN }],
    ['missing pulse', { pulseBpm: null }],
    ['zero pulse confidence', { pulseConf: 0 }],
    ['low pulse confidence (39)', { pulseConf: 39 }],
    ['unclear optics', { opticalCode: 1 }],
    ['speech', { isTalking: true }],
  ];

  it.each(unsuitableBaseline)('does not lock a baseline using %s', (_label, overrides) => {
    const sensor = new SensorNormalizer();
    sensor.update(frame(0, overrides));
    expect(sensor.update(frame(12_000, overrides))?.restingBpm).toBeNull();
    expect(sensor.update(frame(30_000, overrides))).toMatchObject({
      sensorMode: 'WARMING_UP',
      restingBpm: null,
      deltaBpm: null,
      breathPenaltyEnabled: false,
    });
    expect(sensor.update(frame(30_001, { pulseBpm: 110, pulseConf: 39 }))?.restingBpm).toBeNull();
    sensor.update(frame(31_000, { pulseBpm: 72, pulseConf: 40 }));
    sensor.update(frame(33_500, { pulseBpm: 76, pulseConf: 50 }));
    expect(sensor.update(frame(36_000, { pulseBpm: 110, pulseConf: 45 }))).toMatchObject({
      restingBpm: 76,
      deltaBpm: 34,
      sensorMode: 'FULL_TELEMETRY',
    });
  });

  const unusablePulse: [string, Partial<BiometricFrame>][] = [
    ['missing pulse', { pulseBpm: null }],
    ['out-of-range pulse', { pulseBpm: 181 }],
    ['nonfinite pulse', { pulseBpm: Number.NaN }],
    ['zero confidence', { pulseConf: 0 }],
  ];

  it.each(unusablePulse)('omits delta but preserves the baseline for %s', (_label, overrides) => {
    const sensor = new SensorNormalizer();
    sensor.update(frame(0));
    sensor.update(frame(12_000));
    expect(sensor.update(frame(30_000, overrides))).toMatchObject({
      restingBpm: 70,
      deltaBpm: null,
    });
  });

  it('ignores negative, nonfinite, duplicate and out-of-order timestamps', () => {
    const sensor = new SensorNormalizer();
    expect(sensor.update(frame(-1))).toBeNull();
    expect(sensor.update(frame(Number.NaN))).toBeNull();
    expect(sensor.update(frame(Number.POSITIVE_INFINITY))).toBeNull();
    expect(sensor.update(frame(10))?.monoMs).toBe(10);
    expect(sensor.update(frame(10, { isTalking: true }))).toBeNull();
    expect(sensor.update(frame(9, { isTalking: true }))).toBeNull();
    expect(sensor.update(frame(12_009, { isTalking: true }))).toMatchObject({
      restingBpm: null,
      whisperStarted: true,
    });
    expect(sensor.update(frame(12_010))?.restingBpm).toBe(70);
  });

  it('starts degraded without breath at 30 seconds and recovers only after 3 continuous seconds', () => {
    const sensor = new SensorNormalizer();
    sensor.update(frame(0));
    sensor.update(frame(12_000));
    expect(sensor.update(frame(29_999, { breathBpm: null }))?.sensorMode).toBe('WARMING_UP');
    expect(sensor.update(frame(30_000, { breathBpm: null }))).toMatchObject({
      sensorMode: 'PULSE_ACOUSTIC_DEGRADED',
      breathPenaltyEnabled: false,
    });
    sensor.update(frame(30_100));
    expect(sensor.update(frame(33_099))?.sensorMode).toBe('PULSE_ACOUSTIC_DEGRADED');
    expect(sensor.update(frame(33_100))).toMatchObject({
      sensorMode: 'FULL_TELEMETRY',
      breathPenaltyEnabled: true,
    });
  });

  it('disables the penalty on a brief dip and degrades after 3 continuous seconds below confidence 45', () => {
    const sensor = new SensorNormalizer();
    sensor.update(frame(0));
    expect(sensor.update(frame(30_000))?.breathPenaltyEnabled).toBe(true);
    expect(sensor.update(frame(30_100, { breathConf: 44 }))).toMatchObject({
      sensorMode: 'FULL_TELEMETRY',
      breathPenaltyEnabled: false,
    });
    expect(sensor.update(frame(30_200, { breathConf: 45 }))?.breathPenaltyEnabled).toBe(true);
    sensor.update(frame(30_300, { breathConf: 44 }));
    expect(sensor.update(frame(33_299, { breathConf: 44 }))?.sensorMode).toBe('FULL_TELEMETRY');
    expect(sensor.update(frame(33_300, { breathConf: 44 }))?.sensorMode).toBe('PULSE_ACOUSTIC_DEGRADED');
  });

  it('resets recovery if another invalid breath sample interrupts it', () => {
    const sensor = new SensorNormalizer();
    sensor.update(frame(0));
    sensor.update(frame(30_000, { breathBpm: null }));
    sensor.update(frame(30_100));
    expect(sensor.update(frame(33_099, { breathBpm: Number.NaN }))?.sensorMode)
      .toBe('PULSE_ACOUSTIC_DEGRADED');
    sensor.update(frame(33_100));
    expect(sensor.update(frame(36_099))?.sensorMode).toBe('PULSE_ACOUSTIC_DEGRADED');
    expect(sensor.update(frame(36_100))?.sensorMode).toBe('FULL_TELEMETRY');
  });

  it('restarts a pending transition after a stale gap but not at the exact stale limit', () => {
    const sensor = new SensorNormalizer();
    sensor.update(frame(0));
    sensor.update(frame(30_000, { breathConf: 44 }));
    sensor.update(frame(30_100));
    expect(sensor.update(frame(33_101))?.sensorMode).toBe('PULSE_ACOUSTIC_DEGRADED');
    expect(sensor.update(frame(36_101))?.sensorMode).toBe('FULL_TELEMETRY');
  });

  it('locks resting pulse as median of conf 40+ samples spanning at least 5 seconds (B4)', () => {
    const sensor = new SensorNormalizer();
    sensor.update(frame(0, { pulseBpm: null, pulseConf: 0 }));
    sensor.update(frame(12_000, { pulseBpm: 62, pulseConf: 40 }));
    sensor.update(frame(14_000, { pulseBpm: 80, pulseConf: 45 }));
    expect(sensor.update(frame(16_999, { pulseBpm: 70, pulseConf: 50 }))?.restingBpm).toBeNull();
    expect(sensor.update(frame(17_000, { pulseBpm: 74, pulseConf: 40 }))?.restingBpm).toBe(72);
  });

  it('pauses respiratory lock throughout 20 seconds of speech without retriggering across a gap', () => {
    const sensor = new SensorNormalizer();
    sensor.update(frame(0));
    sensor.update(frame(30_000));
    for (let monoMs = 31_000; monoMs <= 51_000; monoMs += 1_000) {
      if (monoMs > 36_000 && monoMs < 40_000) continue;
      expect(sensor.update(frame(monoMs, { isTalking: true, breathConf: 44 }))).toMatchObject({
        sensorMode: 'FULL_TELEMETRY',
        respiratoryLockPaused: true,
        breathPenaltyEnabled: false,
        whisperStarted: monoMs === 31_000,
      });
    }
    expect(sensor.update(frame(51_001))).toMatchObject({
      respiratoryLockPaused: false,
      breathPenaltyEnabled: true,
      whisperStarted: false,
    });
    expect(sensor.update(frame(51_002, { isTalking: true }))?.whisperStarted).toBe(true);
  });
});
