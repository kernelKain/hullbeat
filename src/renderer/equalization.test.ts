import { describe, expect, it } from 'vitest';
import type { BiometricFrame } from '../shared/contracts';
import { EqualizationTracker } from './equalization';
import { LiveDive } from './liveDive';

const EPOCH = 1_798_000_000_000;
const idle = { x: 0, y: 0 };

function frame(t: number, overrides: Partial<BiometricFrame> = {}): BiometricFrame {
  return {
    seq: t, monoMs: EPOCH + t, pulseBpm: 68, pulseConf: 96, pulseStable: true, ppgTrace: [],
    breathBpm: 14, breathConf: 92, breathStable: true, breathTrace: [0, 0.2, 0.1],
    isTalking: false, isBlinking: false, earScore: null, opticalCode: 0, opticalHint: '',
    sensorMode: 'IDLE', ...overrides,
  };
}

describe('EqualizationTracker', () => {
  it('shows the first accepted frame at zero and tracks the four optical checks independently', () => {
    const tracker = new EqualizationTracker();
    expect(tracker.update(frame(800, { opticalCode: 5, opticalHint: 'Too dark', isTalking: true }), false)).toMatchObject({
      elapsedMs: 0, progress: 0, phase: 'OPTICAL', framingOk: false, lightOk: false,
      eyeSignalSeen: false, silentOk: false, opticalHint: 'Too dark', canLaunchEarly: false,
    });
    expect(tracker.update(frame(6800, { isBlinking: true }), true)).toMatchObject({
      elapsedMs: 6000, progress: 0.2, framingOk: true, lightOk: false, eyeSignalSeen: true, silentOk: true,
    });
    expect(tracker.update(frame(7000), false)).toMatchObject({ eyeSignalSeen: true, lightOk: true });
  });

  it('latches EAR evidence and ignores invalid or out-of-order frames', () => {
    const tracker = new EqualizationTracker();
    tracker.update(frame(0), false);
    const observed = tracker.update(frame(100, { earScore: 0.25 }), false);
    expect(observed.eyeSignalSeen).toBe(true);
    expect(tracker.update(frame(100, { opticalCode: 5 }), true)).toBe(observed);
    expect(tracker.update(frame(99), true)).toBe(observed);
    expect(tracker.update(frame(102, { monoMs: NaN }), true)).toBe(observed);
  });

  it('allows early entry after resting pulse locks at or after 12 seconds in clear quiet frames', () => {
    const tracker = new EqualizationTracker();
    tracker.update(frame(0), false);
    expect(tracker.update(frame(11_999), false).phase).toBe('OPTICAL');
    expect(tracker.update(frame(12_000, { opticalCode: 4 }), false)).toMatchObject({
      phase: 'PULSE_LOCK', canLaunchEarly: false, restingBpm: null,
    });
    expect(tracker.update(frame(12_050, { isTalking: true }), false).restingBpm).toBeNull();
    expect(tracker.update(frame(12_100, { pulseBpm: 111 }), false).restingBpm).toBeNull();
    expect(tracker.update(frame(12_150), false)).toMatchObject({
      phase: 'CHEST_BALLAST', restingBpm: 68, canLaunchEarly: true, readyToDive: false,
      entryMode: 'PULSE_ACOUSTIC_DEGRADED',
    });
  });

  it.each([
    [45, 'FULL_TELEMETRY'],
    [44, 'PULSE_ACOUSTIC_DEGRADED'],
  ] as const)('continues directly into a dive with confidence %i and mode %s at 30 seconds', (breathConf, mode) => {
    const tracker = new EqualizationTracker();
    expect(tracker.handOff()).toMatchObject({ sample: null, frame: null });
    tracker.update(frame(0), false);
    tracker.update(frame(12_000), false);
    expect(tracker.update(frame(29_999, { breathConf }), false).readyToDive).toBe(false);
    const latest = frame(30_000, { breathConf });
    const snapshot = tracker.update(latest, false);
    expect(snapshot).toMatchObject({ phase: 'READY', progress: 1, readyToDive: true, entryMode: mode, restingBpm: 68 });
    const handoff = tracker.handOff();
    expect(handoff.sample).toBe(snapshot.latestSample);
    expect(handoff.frame).toBe(latest);
    const dive = new LiveDive(1, handoff.sensor, handoff.sample);
    dive.pushFrame(frame(30_040, { breathConf, pulseBpm: 77 }));
    expect(dive.tick(0, idle)).toMatchObject({ deltaBpm: 9, frame: { sensorMode: mode } });
  });

  it('allows degraded entry exactly at the 35-second grace limit without inventing a resting pulse', () => {
    const tracker = new EqualizationTracker();
    tracker.update(frame(0, { pulseBpm: null }), false);
    expect(tracker.update(frame(34_999, { pulseBpm: null }), false)).toMatchObject({
      readyToDive: false, canLaunchEarly: false, phase: 'PULSE_LOCK', progress: 1,
    });
    expect(tracker.update(frame(35_000, { pulseBpm: null }), false)).toMatchObject({
      phase: 'READY', readyToDive: true, canLaunchEarly: true, restingBpm: null, entryMode: 'PULSE_ACOUSTIC_DEGRADED',
    });
  });
});
