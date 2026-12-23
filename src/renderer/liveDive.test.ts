import { describe, expect, it } from 'vitest';
import { SensorNormalizer } from '../engine/sensorNormalizer';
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

  it('deploys a keyboard decoy without reporting visual speech', () => {
    const dive = new LiveDive();
    dive.pushFrame(frame(0));
    dive.tick(16, { x: 0, y: 0 });
    dive.whisper();
    const after = dive.tick(16, { x: 0, y: 0 }).dive;
    expect(after.echo).not.toBeNull();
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
