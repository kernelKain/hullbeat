import { describe, expect, it } from 'vitest';
import { SensorNormalizer } from '../engine/sensorNormalizer';
import { adaptDecodedMetrics, createAdapterState } from '../main/metricsAdapter';
import type { BiometricFrame } from '../shared/contracts';
import { LiveDive } from './liveDive';

const EPOCH = 1_798_000_000_000;
const idle = { x: 0, y: 0 };
const forward = { x: 1, y: 0 };

function frame(t: number, overrides: Partial<BiometricFrame> = {}): BiometricFrame {
  return {
    seq: t, monoMs: EPOCH + t, pulseBpm: 70, pulseConf: 95, pulseStable: true, ppgTrace: [0, 1, 0],
    breathBpm: 14, breathConf: 95, breathStable: true, breathTrace: [0, 0.2, 0.1],
    isTalking: false, isBlinking: false, earScore: 0.29, opticalCode: 0, opticalHint: '',
    sensorMode: 'IDLE', ...overrides,
  };
}

describe('LiveDive', () => {
  it('keeps a readable confirmation after reopening instead of counting a second ordinary blink', () => {
    const run = new LiveDive();
    for (let t = 0; t <= 1000; t += 40) {
      run.pushFrame(frame(t, { earScore: t < 800 || t === 920 ? 0.12 : 0.30 }));
      run.tick(40, idle);
    }
    expect(run.tick(0, idle)).toMatchObject({ eyeState: 'OPEN', lastEyeHoldMs: 800 });
  });

  it('gives eye-only tracking loss the same grace as face loss rather than an immediate strike', () => {
    const run = new LiveDive();
    run.pushFrame(frame(0));
    const state = run.tick(0, idle).dive;
    state.dontLook = { ...state.dontLook, phase: 'PASS' };
    for (let t = 40; t <= 400; t += 40) {
      run.pushFrame(frame(t, { earScore: null, eyeMs: null, faceDetected: true }));
      run.tick(40, idle);
    }
    expect(run.tick(0, idle)).toMatchObject({ eyeState: 'LOST', dive: { dontLook: { phase: 'PASS', progress: 0 } } });
  });
  it('cannot use one cached pulse to complete a 2.5 second gate while face data continues', () => {
    const adapter = createAdapterState();
    const run = new LiveDive(1, new SensorNormalizer(70), null, 1);
    run.pushFrame(adaptDecodedMetrics(adapter, { cardio: { pulseRate: [{ value: 70, confidence: 90, stable: true }] } }, 0));
    const dive = run.tick(0, idle).dive;
    const gate = dive.listeningGates[0]!;
    dive.player = { x: gate.x - 25, y: gate.apertureY, z: 0 };
    const advance = (t: number, pulse: boolean) => {
      run.pushFrame(adaptDecodedMetrics(adapter, {
        face: { talking: [{ detected: t <= 600 }] },
        cardio: pulse ? { pulseRate: [{ value: 70, confidence: 90, stable: true }] } : undefined,
      }, t));
      return run.tick(50, idle).dive.listeningGates[0]!;
    };
    for (let t = 50; t < 3100; t += 50) advance(t, false);
    expect(advance(3100, false).unlocked).toBe(false);
    for (let t = 3150; t < 5800; t += 50) advance(t, true);
    expect(advance(5800, true).unlocked).toBe(true);
  });
  it('rejects a cached mouth movement even while other metrics keep arriving', () => {
    const dive = new LiveDive();
    dive.pushFrame(frame(400, { isTalking: true, talkingMs: EPOCH, faceDetected: true }));
    const state = dive.tick(25, idle).dive;
    expect(state.respiratoryLockPaused).toBe(false);
    expect(state.echo).toBeNull();
  });
  it('does not replay a single talking frame for an entire voice hold', () => {
    const dive = new LiveDive();
    dive.pushFrame(frame(0, { isTalking: true, faceDetected: true }));
    expect(dive.tick(50, idle).dive.respiratoryLockPaused).toBe(true);
    expect(dive.tick(500, idle).dive.respiratoryLockPaused).toBe(false);
    dive.pushFrame(frame(560, { isTalking: true, faceDetected: false }));
    expect(dive.tick(10, idle).dive.respiratoryLockPaused).toBe(false);
    dive.pushFrame(frame(580, { isTalking: true, faceDetected: true }));
    expect(dive.tick(10, idle).dive.respiratoryLockPaused).toBe(true);
  });
  it('uses the warmed clock and pulse delta immediately without replaying the last equalization whisper', () => {
    const sensor = new SensorNormalizer();
    sensor.update(frame(0));
    sensor.update(frame(12_000));
    const initialSample = sensor.update(frame(30_000, { isTalking: true, pulseBpm: 80 }));
    const dive = new LiveDive(1, sensor, initialSample);
    expect(dive.tick(0, idle)).toMatchObject({
      deltaBpm: 10, dive: { nowMs: EPOCH + 30_000, echo: null }, frame: { sensorMode: 'FULL_TELEMETRY' },
    });
    dive.pushFrame(frame(30_040, { isTalking: true, pulseBpm: 81 }));
    expect(dive.tick(16, idle)).toMatchObject({ deltaBpm: 11, dive: { echo: null } });
  });

  it('presents early and grace-period handoffs as degraded while normalizer warmup continues', () => {
    const sensor = new SensorNormalizer();
    sensor.update(frame(0));
    const sample = sensor.update(frame(12_000));
    const dive = new LiveDive(1, sensor, sample);
    dive.pushFrame(frame(12_040, { pulseBpm: 75 }));
    expect(dive.tick(0, idle)).toMatchObject({
      deltaBpm: 5, frame: { sensorMode: 'PULSE_ACOUSTIC_DEGRADED' }, dive: { breathStd: null },
    });
    dive.pushFrame(frame(30_000));
    expect(dive.tick(0, idle).frame.sensorMode).toBe('FULL_TELEMETRY');
  });

  it('aligns to the first producer timestamp and locks resting pulse at 12 seconds', () => {
    const dive = new LiveDive();
    dive.pushFrame(frame(0));
    expect(dive.tick(16, idle)).toMatchObject({ deltaBpm: null, dive: { nowMs: EPOCH + 16, sector: 1 } });
    dive.pushFrame(frame(11_999));
    expect(dive.tick(0, idle).deltaBpm).toBeNull();
    dive.pushFrame(frame(12_000));
    expect(dive.tick(0, idle).deltaBpm).toBe(0);
    dive.pushFrame(frame(12_050, { pulseBpm: 87 }));
    expect(dive.tick(0, idle).deltaBpm).toBe(17);
  });

  it('retains a short speech onset and a 500 ms eye hold in five frames arriving between ticks', () => {
    const dive = new LiveDive(2);
    dive.pushFrame(frame(0));
    const before = dive.tick(0, idle);
    for (let i = 0; i < 5; i += 1) {
      dive.pushFrame(frame(50 + i * 125, { isTalking: i === 1, earScore: 0.13 }));
    }
    const after = dive.tick(16, forward);
    expect(after.frame.isTalking).toBe(false);
    expect(after.dive.echo).toMatchObject(before.dive.player);
    expect(after.dive.predator.target).toEqual({ x: before.dive.player.x, y: before.dive.player.y });
    expect(after.dive.pingUntilMs - after.dive.elapsedMs).toBe(4000);
    const repeated = dive.tick(16, forward);
    expect(repeated.dive.echo).toEqual(after.dive.echo);
    expect(repeated.dive.pingUntilMs).toBe(after.dive.pingUntilMs);
  });

  it('accepts a keyboard ping with no new camera frame and honors the six-second cooldown', () => {
    const dive = new LiveDive();
    dive.pushFrame(frame(0));
    dive.tick(0, idle);
    dive.ping();
    const first = dive.tick(50, idle);
    expect(first.dive.pingUntilMs - first.dive.elapsedMs).toBe(4000);
    expect(first.cooldownMs).toBe(6000);
    dive.pushFrame(frame(3000));
    dive.ping();
    const blocked = dive.tick(50, idle);
    expect(blocked.dive.pingUntilMs).toBe(first.dive.pingUntilMs);
    expect(blocked.cooldownMs).toBe(3000);
    dive.pushFrame(frame(6000));
    dive.ping();
    const accepted = dive.tick(50, idle);
    expect(accepted.dive.pingUntilMs).toBeGreaterThan(blocked.dive.pingUntilMs);
    expect(accepted.cooldownMs).toBe(6000);
  });

  it('uses sustained arrival timestamps for breathing degradation and recovery', () => {
    const dive = new LiveDive();
    dive.pushFrame(frame(0));
    dive.pushFrame(frame(12_000));
    dive.pushFrame(frame(30_000));
    expect(dive.tick(0, idle).frame.sensorMode).toBe('FULL_TELEMETRY');
    dive.pushFrame(frame(30_050, { breathConf: 25 }));
    dive.pushFrame(frame(33_049, { breathConf: 25 }));
    expect(dive.tick(0, idle).frame.sensorMode).toBe('FULL_TELEMETRY');
    dive.pushFrame(frame(33_051, { breathConf: 25 }));
    expect(dive.tick(0, idle).frame.sensorMode).toBe('PULSE_ACOUSTIC_DEGRADED');
    dive.pushFrame(frame(33_100));
    dive.pushFrame(frame(36_099));
    expect(dive.tick(0, idle).frame.sensorMode).toBe('PULSE_ACOUSTIC_DEGRADED');
    dive.pushFrame(frame(36_101));
    expect(dive.tick(0, idle).frame.sensorMode).toBe('FULL_TELEMETRY');
  });

  it('uses fresh chest packets for Dead Silent and drops the mode when only cached traces arrive', () => {
    const sensor = new SensorNormalizer();
    sensor.update(frame(0));
    sensor.update(frame(12_000));
    const warmed = sensor.update(frame(30_000));
    const dive = new LiveDive(1, sensor, warmed);
    dive.pushFrame(frame(30_050, { breathTraceMs: EPOCH + 30_050, breathTrace: [0, .1, .3, .4, .5, .6] }));
    dive.tick(50, idle);
    const flat = [.5, .5, .5, .5, .5, .5];
    for (let t = 30_100; t < 32_600; t += 50) {
      dive.pushFrame(frame(t, { breathTraceMs: EPOCH + t, breathTrace: flat }));
      dive.tick(50, idle);
    }
    expect(dive.tick(0, idle).dive.deadSilentActive).toBe(true);
    for (let t = 32_600; t <= 33_100; t += 50) {
      dive.pushFrame(frame(t, { breathTraceMs: EPOCH + 32_550, breathTrace: flat }));
      dive.tick(50, idle);
    }
    expect(dive.tick(0, idle).dive).toMatchObject({ status: 'ACTIVE_DIVE', deadSilentActive: false, deadSilentUses: 1 });
  });

  it('accepts opticalCode 7 for under 1.5s when chest trace is fresh, then drops breathFresh (B6)', () => {
    const sensor = new SensorNormalizer();
    sensor.update(frame(0));
    sensor.update(frame(12_000));
    const warmed = sensor.update(frame(30_000));
    const dive = new LiveDive(1, sensor, warmed);
    dive.pushFrame(frame(30_050, { breathTraceMs: EPOCH + 30_050, breathTrace: [0, 0.1, 0.3, 0.4, 0.5, 0.6], opticalCode: 7 }));
    dive.tick(50, idle);
    expect(dive.tick(0, idle).dive.breathHoldArmed).toBe(true);
    dive.pushFrame(frame(31_400, { breathTraceMs: EPOCH + 31_400, breathTrace: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5], opticalCode: 7 }));
    expect(dive.tick(50, idle).dive.breathHoldArmed).toBe(true);
    dive.pushFrame(frame(31_600, { breathTraceMs: EPOCH + 31_600, breathTrace: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5], opticalCode: 7 }));
    expect(dive.tick(50, idle).dive.breathHoldArmed).toBe(false);
  });

  it('pauses on a stale gap and resumes on a new frame without catching up time or oxygen', () => {
    const dive = new LiveDive();
    dive.pushFrame(frame(0));
    const before = dive.tick(50, forward).dive;
    const stale = dive.tick(3001, forward).dive;
    expect(stale).toMatchObject({
      status: 'SENSOR_STALE', oxygen: before.oxygen, elapsedMs: before.elapsedMs, player: before.player,
    });
    dive.pushFrame(frame(3200));
    const resumed = dive.tick(100, forward).dive;
    expect(resumed).toMatchObject({
      status: 'ACTIVE_DIVE', oxygen: before.oxygen, elapsedMs: before.elapsedMs, player: before.player,
    });
    expect(dive.tick(50, forward).dive.player.x).toBeGreaterThan(before.player.x);
  });

  it('keeps movement, oxygen, clock and queued controls frozen while paused', () => {
    const dive = new LiveDive();
    dive.pushFrame(frame(0));
    const before = dive.tick(50, forward);
    dive.ping();
    dive.paused = true;
    dive.pushFrame(frame(200, { isTalking: true }));
    expect(dive.tick(5000, forward)).toBe(before);
    dive.paused = false;
    const next = dive.tick(50, forward).dive;
    expect(next.elapsedMs - before.dive.elapsedMs).toBe(50);
    expect(next.echo).toBeNull();
    expect(next.pingUntilMs).toBe(0);
  });

  it('holds the boat before the first frame and does not invent a live whisper', () => {
    const dive = new LiveDive();
    const waiting = dive.tick(3100, forward);
    expect(waiting.dive).toMatchObject({ status: 'SENSOR_STALE', elapsedMs: 0, oxygen: 100 });
    dive.pushFrame(frame(0));
    dive.whisper();
    expect(dive.tick(16, idle).dive).toMatchObject({ status: 'ACTIVE_DIVE', echo: null });
  });

  it('ignores keyboard F in live mode and restores keyboard substitutes only in Assist mode (AC-27)', () => {
    const dive = new LiveDive();
    dive.pushFrame(frame(0));
    dive.tick(16, { x: 0, y: 0 });
    dive.whisper();
    const ignored = dive.tick(16, { x: 0, y: 0 }).dive;
    expect(ignored.echo).toBeNull();
    expect(ignored.assisted).toBe(false);

    // Live SPACE fires a 160m noisy ping and never fires eyeShutter
    dive.ping();
    const noisy = dive.tick(50, { x: 0, y: 0 }).dive;
    expect(noisy.pingUntilMs).toBeGreaterThan(noisy.elapsedMs);
    expect(noisy.ringR).toBeGreaterThanOrEqual(160);
    expect(noisy.signalImpacts.SHUTTER).toBeUndefined();

    // Assist mode restores F decoy and marks run ASSISTED
    const assisted = new LiveDive(1, undefined, null, undefined, 'tryhard', null, true);
    assisted.pushFrame(frame(0));
    assisted.tick(16, { x: 0, y: 0 });
    assisted.whisper();
    const after = assisted.tick(16, { x: 0, y: 0 }).dive;
    expect(after.echo).not.toBeNull();
    expect(after.assisted).toBe(true);
    expect(after.signalImpacts.SPEECH).toBeUndefined();
    expect(after.respiratoryLockPaused).toBe(false);
  });

  it('does not move the clock backward or refresh stale age with a duplicate', () => {
    const dive = new LiveDive();
    dive.pushFrame(frame(100));
    const before = dive.tick(100, idle);
    dive.pushFrame(frame(150));
    expect(dive.tick(0, idle).dive.nowMs).toBe(before.dive.nowMs);
    dive.tick(2900, idle);
    dive.pushFrame(frame(150));
    expect(dive.tick(100, idle).dive.status).toBe('SENSOR_STALE');
  });

  it('forwards single-edge torpedo fire and flare deploy on live sessions and clears on pause', () => {
    const dive = new LiveDive(1);
    dive.pushFrame(frame(0));
    dive.tick(50, idle);
    dive.fireTorpedo();
    dive.deployFlare();
    const fired = dive.tick(50, forward);
    expect(fired.dive.torpedoAmmo).toBe(2);
    expect(fired.dive.torpedoes).toHaveLength(1);
    expect(fired.dive.flareCharges).toBe(1);
    expect(fired.dive.flares).toHaveLength(1);

    dive.fireTorpedo();
    dive.deployFlare();
    dive.paused = true;
    dive.paused = false;
    const next = dive.tick(50, forward);
    expect(next.dive.torpedoAmmo).toBe(2);
    expect(next.dive.flareCharges).toBe(1);
  });
});
