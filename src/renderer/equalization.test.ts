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
  it('learns a shallow closure and carries it into Deep Echo and the eye gate despite one noisy frame', () => {
    const tracker = new EqualizationTracker();
    for (let t = 0; t < 2400; t += 40) {
      tracker.update(frame(t, { earScore: t >= 1400 && t < 2120 ? 0.217 : 0.28 }), false);
    }
    const handoff = tracker.handOff();
    const run = new LiveDive(1, handoff.sensor, handoff.sample, 1, 'tryhard', handoff.earThresholds);
    const dive = run.tick(0, idle).dive;
    const gate = dive.listeningGates[1]!;
    dive.player = { x: gate.x - 25, y: gate.apertureY, z: 0 };
    for (let t = 2400; t < 3200; t += 40) {
      run.pushFrame(frame(t, { earScore: t === 2680 ? 0.285 : 0.219 }));
      run.tick(40, idle);
    }
    const result = run.tick(0, idle);
    expect(result.dive.deepEchoPings).toBe(1);
    expect(result.dive.listeningGates[1]!.bioLock.index).toBe(1);
    expect(result.eyeState).toBe('CLOSED');
    expect(tracker.update(frame(3300, { earScore: 0.28 }), false).eyeCalibration).toBe('READY');
  });

  it('does not learn from natural blinks, repeated cached samples or face loss', () => {
    const tracker = new EqualizationTracker();
    for (let t = 0; t < 3000; t += 40) {
      const snap = tracker.update(frame(t, {
        earScore: t < 1200 || (t >= 1360 && t < 1600) ? 0.28 : 0.20,
        eyeMs: EPOCH + Math.min(t, 1760), faceDetected: t < 2600,
      }), false);
      expect(snap.eyeCalibration).not.toBe('READY');
    }
    expect(tracker.update(frame(3100, { faceDetected: false }), false).eyeCalibration).toBe('MISSING');
  });
  it('waits for the face to return instead of launching a gesture game on status packets alone', () => {
    const tracker = new EqualizationTracker();
    tracker.update(frame(0, { faceDetected: false, pulseBpm: null }), false);
    expect(tracker.update(frame(36000, { faceDetected: false, pulseBpm: null }), false))
      .toMatchObject({ canLaunchEarly: false, readyToDive: false, framingOk: false });
    expect(tracker.update(frame(36100, { faceDetected: true, pulseBpm: null }), false).readyToDive).toBe(true);
  });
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
      phase: 'READY', readyToDive: true, canLaunchEarly: true, restingBpm: null, noPulseLockNotice: 'No pulse lock: calm bonus off', entryMode: 'PULSE_ACOUSTIC_DEGRADED',
    });
  });
});
