import { describe, expect, it } from 'vitest';
import { DIFFICULTY_IDS } from './difficulty';
import {
  computeBreathPhase,
  computeComposureGrade,
  createBiometricWorld,
  stepBiometricGameplay,
  type BiometricStepInput,
} from './biometricGameplay';

const holdInput: BiometricStepInput = {
  dtMs: 50, nowMs: 0, player: { x: 200, y: 0 }, deltaBpm: 2,
  breathBpm: 12, breathStd: 0, breathTrace: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5],
  breathFresh: true, sensorMode: 'FULL_TELEMETRY', talking: false, eyeShutterFired: false,
};

describe('biometricGameplay', () => {
  it('cannot charge ballast on an expired chest trace', () => {
    const world = stepBiometricGameplay(createBiometricWorld(), { ...holdInput, dtMs: 4000, breathFresh: false });
    expect(world.silentBallastActive).toBe(false);
    expect(world.oxygenRegenPerSec).toBe(0);
  });

  it('breaks a partial gesture when leaving the iris range', () => {
    const base = createBiometricWorld(1);
    const gate = base.listeningGates[0]!;
    const voice = { ...holdInput, talking: true, dtMs: 350, player: { x: gate.x - 45, y: 0 } };
    const partial = stepBiometricGameplay(base, voice);
    const away = stepBiometricGameplay(partial, holdInput);
    expect(stepBiometricGameplay(away, voice).listeningGates[0]!.bioLock.index).toBe(0);
  });
  it.each([1, 2, 3] as const)('requires gestures at every iris and both vitals on route %i above Casual', level => {
    for (const difficulty of DIFFICULTY_IDS) {
      const locks = createBiometricWorld(level, difficulty).listeningGates.map(g => g.bioLock.steps);
      for (const steps of locks) {
        expect(steps.some(s => s === 'EYES' || s === 'VOICE')).toBe(true);
        expect(new Set(steps).size).toBe(steps.length);
      }
      if (difficulty !== 'casual') expect(new Set(locks.flat()).size).toBe(4);
    }
  });
  it('records pulse aggro when the threshold is crossed, without replaying on a held reading', () => {
    const input = { ...holdInput, nowMs: 50, deltaBpm: 12 };
    const world = stepBiometricGameplay(createBiometricWorld(), input);
    expect(world.signalImpacts?.PULSE).toEqual({ kind: 'PULSE', effect: 'AGGRO_INCREASED', deltaBpm: 12, atMs: 50 });
    expect(stepBiometricGameplay(world, { ...input, nowMs: 100 }).signalImpacts.PULSE).toBe(world.signalImpacts.PULSE);
  });

  it('attributes iris sync to fresh calm breathing when gate asks for BREATH without crediting degraded fallback', () => {
    const base = createBiometricWorld();
    const gate = { ...base.listeningGates[0]!, engaged: true, bioLock: { ...base.listeningGates[0]!.bioLock, steps: ['BREATH' as const] } };
    const world = { ...base, listeningGates: [gate, ...base.listeningGates.slice(1)] };
    const calm = { ...holdInput, nowMs: 50, player: { x: gate.x - 22, y: gate.apertureY },
      breathTrace: [0.1, 0.2, 0.1, 0.2], breathStd: 0.3 };
    expect(stepBiometricGameplay(world, calm).signalImpacts?.BREATH)
      .toEqual({ kind: 'BREATH', effect: 'IRIS_SYNC', atMs: 50 });
    const degraded = stepBiometricGameplay(world, { ...calm, breathFresh: false, sensorMode: 'PULSE_ACOUSTIC_DEGRADED' });
    expect(degraded.signalImpacts.BREATH).toBeUndefined();
  });

  it('records visual speech and eye shutter as distinct impacts tied to their effects', () => {
    const world = stepBiometricGameplay(createBiometricWorld(), {
      ...holdInput, nowMs: 50, talking: true, speechDecoyFired: true, eyeShutterFired: true, inBlackout: true,
    });
    expect(world.signalImpacts).toMatchObject({
      SPEECH: { kind: 'SPEECH', effect: 'DECOY_DEPLOYED', atMs: 50 },
      SHUTTER: { kind: 'SHUTTER', effect: 'BLACKOUT_REVEALED', atMs: 50 },
    });
  });

  it('defines a 40m Bio-Lock aperture and opens only when the requested live signal is held', () => {
    const base = createBiometricWorld();
    const gate0 = { ...base.listeningGates[0]!, engaged: true, bioLock: { ...base.listeningGates[0]!.bioLock, steps: ['BREATH' as const] } };
    let world = { ...base, listeningGates: [gate0, ...base.listeningGates.slice(1)] };
    expect(gate0).toMatchObject({ apertureRadius: 20, apertureY: expect.any(Number), apertureZ: 0 });
    const breathing = {
      ...holdInput, dtMs: 100, player: { x: gate0.x - 35, y: gate0.apertureY, z: gate0.apertureZ },
      breathTrace: [0.1, 0.2, 0.1, 0.2, 0.1, 0.2], deltaBpm: 12,
    };
    for (let t = 100; t <= 1500; t += 100) world = stepBiometricGameplay(world, { ...breathing, nowMs: t });
    expect(world.listeningGates[0]!.syncProgress).toBeCloseTo(0.5, 1);
    expect(world.listeningGates[0]!.unlocked).toBe(false);
    for (let t = 1600; t <= 3000; t += 100) world = stepBiometricGameplay(world, { ...breathing, nowMs: t });
    expect(world.listeningGates[0]).toMatchObject({ syncProgress: 1, unlocked: true, alarmTriggered: false });
  });

  it('never requires breath holding to open a Bio-Lock and does not auto-open on Dead Silent when EYES is requested', () => {
    const base = createBiometricWorld();
    const gate0 = { ...base.listeningGates[0]!, engaged: true, bioLock: { ...base.listeningGates[0]!.bioLock, steps: ['EYES' as const] } };
    const start = { ...base, listeningGates: [gate0, ...base.listeningGates.slice(1)] };
    const world = stepBiometricGameplay({ ...start, breathHoldArmed: true, flatBreathMs: 2150 },
      { ...holdInput, nowMs: 2200, player: { x: gate0.x - 14, y: gate0.apertureY, z: gate0.apertureZ }, eyesClosed: false });
    expect(world.deadSilentActive).toBe(true);
    expect(world.listeningGates[0]!.unlocked).toBe(false);
  });

  it('arms on real chest motion, activates after 2.2s and caps each hold at 6.5s', () => {
    let world = stepBiometricGameplay(createBiometricWorld(), { ...holdInput, breathTrace: [0, .1, .3, .4, .5, .6] });
    for (let t = 50; t <= 2150; t += 50) world = stepBiometricGameplay(world, { ...holdInput, nowMs: t });
    expect(world.deadSilentActive).toBe(false);
    world = stepBiometricGameplay(world, { ...holdInput, nowMs: 2200 });
    expect(world).toMatchObject({ deadSilentActive: true, deadSilentUses: 1 });
    for (let t = 2250; t < 8700; t += 50) world = stepBiometricGameplay(world, { ...holdInput, nowMs: t });
    expect(world.deadSilentActive).toBe(true);
    for (let t = 8700; t < 11500; t += 50) world = stepBiometricGameplay(world, { ...holdInput, nowMs: t });
    expect(world).toMatchObject({ deadSilentActive: false, deadSilentUses: 1 });
  });

  it.each([
    { breathFresh: false }, { talking: true }, { boosting: true }, { deltaBpm: null },
    { sensorMode: 'PULSE_ACOUSTIC_DEGRADED' as const },
  ])('cannot engage Dead Silent when the input is unsuitable (%j)', (patch) => {
    let world = stepBiometricGameplay(createBiometricWorld(), { ...holdInput, breathTrace: [0, .1, .3, .4, .5, .6] });
    for (let t = 50; t <= 2500; t += 50) world = stepBiometricGameplay(world, { ...holdInput, nowMs: t, ...patch });
    expect(world).toMatchObject({ deadSilentActive: false, deadSilentUses: 0 });
  });

  it('does not treat an initially flat camera signal as a hold', () => {
    let world = createBiometricWorld();
    for (let t = 50; t <= 2500; t += 50) world = stepBiometricGameplay(world, { ...holdInput, nowMs: t });
    expect(world.deadSilentActive).toBe(false);
  });

  it('grades composure from calm uptime and silent gates, with breaches at C', () => {
    expect(computeComposureGrade({ calmSeconds: 40, totalSeconds: 50, gateSilentUnlocks: 3, breached: false })).toBe('S');
    expect(computeComposureGrade({ calmSeconds: 30, totalSeconds: 50, gateSilentUnlocks: 2, breached: false })).toBe('A');
    expect(computeComposureGrade({ calmSeconds: 20, totalSeconds: 50, gateSilentUnlocks: 0, breached: false })).toBe('B');
    expect(computeComposureGrade({ calmSeconds: 49, totalSeconds: 50, gateSilentUnlocks: 3, breached: true })).toBe('C');
  });

  it('detects inhale/exhale phase and charges Bio-Calm Silent Ballast on steady slow breathing', () => {
    const traceInhale = [0, 0.2, 0.4, 0.65, 0.85, 0.95];
    const traceExhale = [0.95, 0.8, 0.55, 0.3, 0.1, -0.1];
    expect(computeBreathPhase(traceInhale)).toBe('INHALE');
    expect(computeBreathPhase(traceExhale)).toBe('EXHALE');

    let world = createBiometricWorld();
    for (let t = 0; t < 4000; t += 100) {
      world = stepBiometricGameplay(world, {
        dtMs: 100, nowMs: t, player: { x: 200, y: 0 },
        deltaBpm: 2, breathBpm: 12, breathStd: 0.3, breathTrace: traceInhale,
        sensorMode: 'FULL_TELEMETRY', talking: false, eyeShutterFired: false,
      });
    }
    expect(world.calmSync).toBeGreaterThanOrEqual(0.75);
    expect(world.silentBallastActive).toBe(true);
    expect(world.oxygenRegenPerSec).toBeGreaterThan(1.5);
    expect(world.ringMultiplier).toBeLessThan(0.75);
    expect(world.depthTrim).toBeGreaterThan(0);
  });

  it('keeps the Bio-Lock Iris closed until the requested PULSE signal holds for 2.5s', () => {
    const base = createBiometricWorld();
    const gate0 = { ...base.listeningGates[0]!, engaged: true, bioLock: { ...base.listeningGates[0]!.bioLock, steps: ['PULSE' as const] } };
    let world = { ...base, listeningGates: [gate0, ...base.listeningGates.slice(1)] };
    world = stepBiometricGameplay(world, {
      dtMs: 500, nowMs: 1000, player: { x: gate0.x - 45, y: 0 },
      deltaBpm: 18, breathBpm: 24, breathStd: 1.4, breathTrace: [0, 1, -1, 1],
      sensorMode: 'FULL_TELEMETRY', talking: false, eyeShutterFired: false,
    });
    expect(world.listeningGates[0]!.unlocked).toBe(false);
    expect(world.activeGateId).toBe(gate0.id);

    for (let t = 1500; t <= 4200; t += 100) {
      world = stepBiometricGameplay(world, {
        dtMs: 100, nowMs: t, player: { x: gate0.x - 45, y: 0 },
        deltaBpm: 3, breathBpm: 12, breathStd: 0.25, breathTrace: [0.1, 0.2, 0.3, 0.4],
        sensorMode: 'FULL_TELEMETRY', talking: false, eyeShutterFired: false,
      });
    }
    expect(world.listeningGates[0]!.unlocked).toBe(true);
    expect(world.lastGateUnlockMs).toBeGreaterThan(0);
  });

  it('allows ramming ONLY on Casual (with hull plate cost + alarm) and blocks ramming above Casual (AC-27)', () => {
    let blocked = createBiometricWorld();
    const gate = blocked.listeningGates[0]!;
    for (let t = 0; t < 2000; t += 100) {
      blocked = stepBiometricGameplay(blocked, {
        dtMs: 100, nowMs: t, player: { x: gate.x - 10, y: gate.apertureY },
        pushingForward: true, allowRam: false,
        deltaBpm: 18, breathBpm: 24, breathStd: 1.5, breathTrace: [0, 1, -1, 1],
        sensorMode: 'FULL_TELEMETRY', talking: false, eyeShutterFired: false,
      });
    }
    expect(blocked.listeningGates[0]!.unlocked).toBe(false);

    let casual = createBiometricWorld(undefined, 'casual');
    const cgate = casual.listeningGates[0]!;
    let ramDamaged = false;
    for (let t = 0; t < 1400; t += 100) {
      casual = stepBiometricGameplay(casual, {
        dtMs: 100, nowMs: t, player: { x: cgate.x - 10, y: cgate.apertureY },
        pushingForward: true, allowRam: true,
        deltaBpm: 18, breathBpm: 24, breathStd: 1.5, breathTrace: [0, 1, -1, 1],
        sensorMode: 'FULL_TELEMETRY', talking: false, eyeShutterFired: false,
      });
      if (casual.gateRamDamage) ramDamaged = true;
    }
    expect(casual.listeningGates[0]!.unlocked).toBe(true);
    expect(casual.listeningGates[0]!.alarmTriggered).toBe(true);
    expect(ramDamaged).toBe(true);
    expect(casual.gateAlarmUntilMs).toBeGreaterThan(1300);
  });

  it('unlocks Acoustic Resonance Cache ONLY when voice (face.talking) fires within range', () => {
    let world = createBiometricWorld();
    const cache = world.resonanceCaches[0]!;
    // Silent approach -> remains locked
    world = stepBiometricGameplay(world, {
      dtMs: 100, nowMs: 400, player: { x: cache.x - 30, y: cache.y },
      deltaBpm: 0, breathBpm: 13, breathStd: 0.2, breathTrace: [0.1, 0.2, 0.3, 0.4],
      sensorMode: 'FULL_TELEMETRY', talking: false, eyeShutterFired: false,
    });
    expect(world.resonanceCaches[0]!.unlocked).toBe(false);
    expect(world.cacheRewardGranted).toBe(false);

    // Speak/whisper aloud -> unlocks cache & grants reward
    world = stepBiometricGameplay(world, {
      dtMs: 100, nowMs: 500, player: { x: cache.x - 30, y: cache.y },
      deltaBpm: 0, breathBpm: 13, breathStd: 0.2, breathTrace: [0.1, 0.2, 0.3, 0.4],
      sensorMode: 'FULL_TELEMETRY', talking: true, eyeShutterFired: false,
    });
    expect(world.resonanceCaches[0]!.unlocked).toBe(true);
    expect(world.cacheRewardGranted).toBe(true);
    expect(world.lastCacheUnlockMs).toBe(500);
  });

  it('grants Deep Echolocation Super-Ping (6.5s) exclusively on eye-shutter trigger', () => {
    let world = createBiometricWorld();
    world = stepBiometricGameplay(world, {
      dtMs: 100, nowMs: 1000, player: { x: 400, y: 0 },
      deltaBpm: 2, breathBpm: 13, breathStd: 0.2, breathTrace: [],
      sensorMode: 'FULL_TELEMETRY', talking: false, eyeShutterFired: true,
    });
    expect(world.deepEchoUntilMs).toBe(7500);
  });

  it('gives no calm O2 bonus and no penalty when deltaBpm is null (B3)', () => {
    let world = createBiometricWorld();
    for (let t = 0; t < 4000; t += 100) {
      world = stepBiometricGameplay(world, {
        dtMs: 100, nowMs: t, player: { x: 200, y: 0 },
        deltaBpm: null, breathBpm: 12, breathStd: 0.2, breathTrace: [0, 0.2, 0.4, 0.6],
        sensorMode: 'FULL_TELEMETRY', talking: false, eyeShutterFired: false,
      });
    }
    expect(world.oxygenRegenPerSec).toBe(0);
    expect(world.ringMultiplier).toBe(0.65);

    let degraded = createBiometricWorld();
    for (let t = 0; t < 4000; t += 100) {
      degraded = stepBiometricGameplay(degraded, {
        dtMs: 100, nowMs: t, player: { x: 200, y: 0 },
        deltaBpm: null, breathBpm: null, breathStd: null, breathTrace: [],
        sensorMode: 'PULSE_ACOUSTIC_DEGRADED', talking: false, eyeShutterFired: false,
      });
    }
    expect(degraded.calmSync).toBe(0);
    expect(degraded.oxygenRegenPerSec).toBe(0);
    expect(degraded.ringMultiplier).toBe(1);
  });
});
