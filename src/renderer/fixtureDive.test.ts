import { describe, expect, it } from 'vitest';
import { FixtureDive } from './fixtureDive';

const idle = { x: 0, y: 0 };
const forward = { x: 1, y: 0 };

describe('FixtureDive', () => {
  it('supports a held Space through an encounter and releases it on pause', () => {
    const run = new FixtureDive(1, 1);
    const view = run.tick(50, forward);
    view.dive.dontLook = { ...view.dive.dontLook, phase: 'PASS', passDurationMs: 3000 };
    run.setEyesHeld(true);
    expect(run.tick(950, idle).dive.dontLook.progress).toBeGreaterThan(0.3);
    run.paused = true;
    run.paused = false;
    expect(run.tick(250, idle).dive.dontLook.phase).toBe('STRIKE');
  });
  it('animates an equalized preview without spending oxygen or advancing the dive until input', () => {
    const run = new FixtureDive();
    const before = run.tick(16, idle);
    const after = run.tick(400, idle);
    expect(after.dive).toMatchObject({ sector: 2, player: { x: 1230, y: 90 }, oxygen: 76, elapsedMs: 52_000 });
    expect(after.frame).toMatchObject({ sensorMode: 'FULL_TELEMETRY', pulseConf: 96, breathBpm: 14 });
    expect(after.frame.ppgTrace).toHaveLength(64);
    expect(after.frame.ppgTrace).not.toEqual(before.frame.ppgTrace);
    expect(after.timeMs).toBeGreaterThan(before.timeMs);
  });

  it('starts the fixture when the only control pressed is ascend', () => {
    const run = new FixtureDive();
    const raised = run.tick(150, { ...idle, ascend: true });
    expect(raised.dive.player.z).toBeGreaterThan(0);
    expect(raised.dive.player.x).toBe(1230);
  });

  it('starts a whisper at the pre-move position and holds the predator target while moving', () => {
    const run = new FixtureDive(2);
    const initial = run.tick(16, idle);
    run.whisper();
    const lure = run.tick(16, forward);
    expect(lure.dive.echo).toMatchObject(initial.dive.player);
    expect(lure.dive.player.x).toBeGreaterThan(initial.dive.player.x);
    expect(lure.dive.predator.state).toBe('INVESTIGATE_ECHO');
    const moving = run.tick(300, forward);
    expect(moving.dive.echo).toEqual(lure.dive.echo);
    expect(moving.dive.predator.target).toEqual({ x: initial.dive.player.x, y: initial.dive.player.y });
  });

  it('ends speech after one second without removing the echo', () => {
    const run = new FixtureDive();
    run.whisper();
    const talking = run.tick(999, idle);
    expect(talking.frame.isTalking).toBe(true);
    expect(talking.dive.respiratoryLockPaused).toBe(true);
    const stopped = run.tick(1, idle);
    expect(stopped.frame.isTalking).toBe(false);
    expect(stopped.dive.respiratoryLockPaused).toBe(false);
    expect(stopped.dive.echo).toEqual(talking.dive.echo);
  });

  it('keeps a second ping inside cooldown from extending the sweep', () => {
    const run = new FixtureDive();
    run.ping();
    const fired = run.tick(16, idle);
    expect(fired.dive.pingUntilMs - fired.dive.elapsedMs).toBe(4000);
    expect(fired.cooldownMs).toBe(6000);
    run.ping();
    const blocked = run.tick(50, idle);
    expect(blocked.dive.pingUntilMs).toBe(fired.dive.pingUntilMs);
    expect(blocked.cooldownMs).toBe(5950);
  });

  it('degrades and recovers only after sustained confidence changes', () => {
    const run = new FixtureDive();
    run.profile = 'degraded';
    expect(run.tick(2900, idle).frame.sensorMode).toBe('FULL_TELEMETRY');
    const degraded = run.tick(200, idle);
    expect(degraded.frame.sensorMode).toBe('PULSE_ACOUSTIC_DEGRADED');
    expect(degraded.dive.breathStd).toBeNull();
    run.profile = 'steady';
    expect(run.tick(2900, idle).frame.sensorMode).toBe('PULSE_ACOUSTIC_DEGRADED');
    expect(run.tick(200, idle).frame.sensorMode).toBe('FULL_TELEMETRY');
  });

  it('withholds stale samples and resumes without catching up movement or oxygen', () => {
    const run = new FixtureDive();
    const before = run.tick(50, forward);
    expect(before.dive.elapsedMs).toBe(52_050);
    run.profile = 'stale';
    const silent = run.tick(3050, idle);
    expect(silent.frame.monoMs).toBe(before.frame.monoMs);
    expect(silent.dive.status).toBe('SENSOR_STALE');
    const frozen = run.tick(1000, forward);
    expect(frozen.dive).toMatchObject({
      status: 'SENSOR_STALE', elapsedMs: silent.dive.elapsedMs, player: silent.dive.player, oxygen: silent.dive.oxygen,
    });
    run.profile = 'steady';
    const resumed = run.tick(50, forward);
    expect(resumed.dive).toMatchObject({
      status: 'ACTIVE_DIVE', elapsedMs: frozen.dive.elapsedMs, player: frozen.dive.player, oxygen: frozen.dive.oxygen,
    });
    expect(run.tick(50, forward).dive.player.x).toBeGreaterThan(resumed.dive.player.x);
  });

  it('freezes the clock, movement and oxygen while paused', () => {
    const run = new FixtureDive();
    const moving = run.tick(16, forward);
    expect(moving.dive.player.x).toBeGreaterThan(1230);
    run.paused = true;
    run.whisper();
    run.ping();
    expect(run.tick(5000, forward)).toBe(moving);
    run.paused = false;
    const resumed = run.tick(16, forward);
    expect(resumed.dive.echo).toBeNull();
    expect(resumed.dive.pingUntilMs).toBe(0);
    expect(resumed.dive.elapsedMs - moving.dive.elapsedMs).toBe(16);
  });

  it('starts a separate full dive at sector one with a reset tank and gesture state', () => {
    const preview = new FixtureDive(2);
    preview.profile = 'stress';
    preview.whisper();
    preview.ping();
    expect(preview.tick(16, forward).dive.echo).not.toBeNull();
    const full = new FixtureDive(1);
    expect(full.profile).toBe('steady');
    expect(full.tick(16, idle).dive).toMatchObject({
      sector: 1, player: { x: 0, y: 0 }, oxygen: 100, elapsedMs: 0, echo: null, pingUntilMs: 0,
    });
  });

  it('queues single-edge torpedo fire and flare deployment while ignoring inputs while paused', () => {
    const run = new FixtureDive(1);
    run.fireTorpedo();
    run.deployFlare();
    const first = run.tick(50, forward);
    expect(first.dive.torpedoAmmo).toBe(2);
    expect(first.dive.torpedoes).toHaveLength(1);
    expect(first.dive.flareCharges).toBe(1);
    expect(first.dive.flares).toHaveLength(1);

    run.paused = true;
    run.fireTorpedo();
    run.deployFlare();
    run.paused = false;
    const afterResume = run.tick(50, forward);
    expect(afterResume.dive.torpedoAmmo).toBe(2);
    expect(afterResume.dive.flareCharges).toBe(1);
  });
});
