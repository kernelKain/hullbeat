import { describe, expect, it } from 'vitest';
import { centerY, spawnPredator, type Sector } from './predatorAi';
import type { NormalizedSample } from './sensorNormalizer';
import { createDive, halfWidth, sectorAt, stepDive, type DiveInput } from './stealthEngine';

function sample(monoMs: number, overrides: Partial<NormalizedSample> = {}): NormalizedSample {
  return {
    monoMs,
    sensorMode: 'FULL_TELEMETRY',
    restingBpm: 70,
    deltaBpm: 0,
    respiratoryLockPaused: false,
    breathPenaltyEnabled: true,
    whisperStarted: false,
    ...overrides,
  };
}

function input(nowMs: number, overrides: Partial<DiveInput> = {}): DiveInput {
  return {
    nowMs,
    sensor: sample(nowMs),
    move: { x: 0, y: 0 },
    breathTrace: [0, 0, 0, 0],
    opticalHint: '',
    pingFired: false,
    ...overrides,
  };
}

describe('stealth engine', () => {
  it('produces a new snapshot from frozen state and input and normalizes diagonal speed', () => {
    const start = createDive(10);
    const original = structuredClone(start);
    Object.freeze(start.player);
    Object.freeze(start.predator);
    Object.freeze(start);
    const tick = Object.freeze(input(1010, {
      move: Object.freeze({ x: 1, y: 1 }),
      sensor: Object.freeze(sample(1010)),
      opticalHint: 'Fixture hint',
    }));

    const moved = stepDive(start, tick);
    expect(moved).not.toBe(start);
    expect(start).toEqual(original);
    expect(moved.player.x).toBeCloseTo(24 / Math.sqrt(2));
    expect(moved.player.y).toBeCloseTo(24 / Math.sqrt(2));
    expect(moved.elapsedMs).toBe(1000);
    expect(moved.opticalHint).toBe('Fixture hint');
  });

  it('sets sector boundaries facing positive x and spawns the next sector predator', () => {
    expect([sectorAt(999), sectorAt(1000), sectorAt(2000)]).toEqual([1, 2, 3]);
    expect([halfWidth(1), halfWidth(2), halfWidth(3)]).toEqual([150, 125, 85]);
    const start = { ...createDive(), player: { x: 999, y: 0 } };
    const moved = stepDive(start, input(50, { move: { x: 1, y: 0 } }));
    expect(moved.sector).toBe(2);
    expect(moved.predator).toMatchObject({ y: 60, state: 'PATROL' });
    expect(moved.predator.x).toBeCloseTo(1500, 0);
  });

  it('increases oxygen burn with breath-difference variance, not steady trace slope', () => {
    const start = createDive();
    const calm = stepDive(start, input(1000, { breathTrace: [10, 11, 12, 13] }));
    const irregular = stepDive(start, input(1000, { breathTrace: [0, 1, -1, 0] }));
    expect(calm).toMatchObject({ breathStd: 0, ringR: 30 });
    expect(calm.oxygen).toBeCloseTo(99.46);
    expect(irregular.breathStd).toBeCloseTo(Math.SQRT2);
    expect(irregular.ringR).toBeGreaterThan(calm.ringR);
    expect(irregular.oxygen).toBeLessThan(calm.oxygen);
  });

  it('bounds extreme breath traces and ignores nonfinite and insufficient samples', () => {
    const start = createDive();
    expect(stepDive(start, input(1000, { breathTrace: [0, NaN, 1, Infinity] })).breathStd).toBeNull();
    const bounded = stepDive(start, input(1000, {
      breathTrace: [...Array(63).fill(0), Number.MAX_VALUE, -Number.MAX_VALUE, NaN],
    }));
    expect(bounded.ringR).toBe(90);
    expect(Number.isFinite(bounded.breathStd)).toBe(true);
    expect(bounded.oxygen).toBeCloseTo(99.22);
  });

  it.each([false, true])('suppresses breath penalties while degraded or speaking (%s) without suppressing ping', (talking) => {
    const next = stepDive(createDive(), input(0, {
      sensor: sample(0, {
        deltaBpm: 18,
        sensorMode: talking ? 'FULL_TELEMETRY' : 'PULSE_ACOUSTIC_DEGRADED',
        breathPenaltyEnabled: talking,
        respiratoryLockPaused: talking,
      }),
      breathTrace: [0, 1, -1, 0],
      pingFired: true,
    }));
    expect(next).toMatchObject({
      elapsedMs: 0, breathStd: null, cabinNoise: talking, respiratoryLockPaused: talking, pingUntilMs: 4000,
      ringR: talking ? 244 : 84,
    });
  });

  it('renders a repeated current sample until it goes stale, then resumes with no catchup', () => {
    const current = sample(0);
    let dive = stepDive(createDive(), input(0, { sensor: current }));
    dive = stepDive(dive, input(100, { sensor: current, move: { x: 1, y: 0 } }));
    expect(dive.player.x).toBeCloseTo(2.4);
    const before = stepDive(dive, input(3000, { sensor: current }));
    const pause = stepDive(before, input(3001, { sensor: current }));
    expect(pause).toMatchObject({
      status: 'SENSOR_STALE', elapsedMs: 3000, oxygen: before.oxygen, player: before.player, predator: before.predator,
    });
    const repeated = stepDive(pause, input(3050, { sensor: current }));
    expect(repeated.status).toBe('SENSOR_STALE');
    const resume = stepDive(repeated, input(3100, { move: { x: 1, y: 0 } }));
    expect(resume).toMatchObject({ status: 'ACTIVE_DIVE', elapsedMs: pause.elapsedMs, player: before.player });
    const next = stepDive(resume, input(3150, { sensor: sample(3100), move: { x: 1, y: 0 } }));
    expect(next.elapsedMs).toBe(3050);
    expect(next.player.x).toBeCloseTo(3.6);
  });

  it('pauses on a long tick gap even when a new sample accompanies it', () => {
    const start = stepDive(createDive(), input(50));
    const gap = stepDive(start, input(3051, { move: { x: 1, y: 0 } }));
    expect(gap).toMatchObject({ status: 'SENSOR_STALE', elapsedMs: 50, oxygen: start.oxygen, lastSampleMs: 3051 });
    const resume = stepDive(gap, input(3101));
    expect(resume).toMatchObject({ status: 'ACTIVE_DIVE', elapsedMs: 50, oxygen: start.oxygen });
  });

  it('ignores backward time, nonfinite controls and older samples without replaying their edges', () => {
    const start = stepDive(createDive(), input(100));
    expect(start.lastSampleMs).toBe(100);
    expect(stepDive(start, input(99))).toBe(start);
    expect(stepDive(start, input(110, { move: { x: Infinity, y: 0 } }))).toBe(start);
    expect(stepDive(start, input(110, { sensor: sample(NaN) }))).toBe(start);
    expect(stepDive(start, input(150, {
      sensor: sample(50, { whisperStarted: true }), pingFired: true, opticalHint: 'Old',
    }))).toBe(start);
  });

  it('places a whisper at its pre-move position and expires it after 5 simulated seconds', () => {
    const origin = { x: 500, y: -10 };
    const start = { ...createDive(), player: origin, predator: { ...spawnPredator(1), x: 725, y: 0 } };
    const whisper = sample(100, { deltaBpm: 12, whisperStarted: true, respiratoryLockPaused: true });
    let dive = stepDive(start, input(100, { move: { x: 1, y: 0 }, sensor: whisper }));
    const echo = { ...origin, expiresMs: 5100 };
    expect(dive.player.x).toBeGreaterThan(origin.x);
    expect(dive.echo).toEqual(echo);
    expect(dive.predator.target).toEqual(origin);
    expect(dive.predator.loudMs).toBe(50);
    dive = stepDive(dive, input(150, { sensor: whisper }));
    expect(dive.echo).toEqual(echo);
    for (let nowMs = 200; nowMs <= 5100; nowMs += 50) {
      dive = stepDive(dive, input(nowMs, { sensor: sample(nowMs, { respiratoryLockPaused: true }) }));
      if (nowMs === 5050) expect(dive.echo).toEqual(echo);
    }
    expect(dive.echo).toBeNull();
  });

  it('does not stretch a ping when its sample is repeated', () => {
    const start = stepDive(createDive(), input(50, { pingFired: true }));
    expect(start.pingUntilMs).toBe(4050);
    const repeated = stepDive(start, input(100, { sensor: sample(50), pingFired: true }));
    expect(repeated).toMatchObject({ pingUntilMs: 4050, elapsedMs: 100 });
  });

  it('treats recoverable stale errors as a pause and other sensor errors as terminal', () => {
    const start = createDive();
    const stale = stepDive(start, input(50, {
      error: { code: 'SENSOR_STALE', message: 'Fixture stale', monoMs: 50, recoverable: true },
    }));
    expect(stale).toMatchObject({ status: 'SENSOR_STALE', elapsedMs: 0 });
    const resumed = stepDive(stale, input(100));
    expect(resumed).toMatchObject({ status: 'ACTIVE_DIVE', elapsedMs: 0, error: null });
    const error = { code: 'SDK_RUNTIME_ERROR', message: 'Fixture error', monoMs: 150, recoverable: false } as const;
    const terminal = stepDive(resumed, input(150, { error }));
    expect(terminal).toMatchObject({ status: 'SENSOR_ERROR', error, elapsedMs: 0 });
    expect(stepDive(terminal, input(200))).toBe(terminal);
  });

  it('checks wall and predator contact before extraction, and freezes debrief until restart', () => {
    const start = createDive();
    const wall = stepDive({ ...start, sector: 3, player: { x: 2999, y: 100 }, predator: spawnPredator(3) },
      input(50, { move: { x: 1, y: 0 } }));
    const collision = stepDive({ ...start, predator: { ...start.predator, x: 0, y: 18 } }, input(0));

    expect(wall).toMatchObject({ status: 'DEBRIEF', outcome: 'HULL_BREACH', player: { x: 3000 } });
    expect(collision).toMatchObject({ status: 'DEBRIEF', outcome: 'HULL_BREACH' });
    expect(stepDive(wall, input(100))).toBe(wall);
    expect(createDive(100)).toMatchObject({
      nowMs: 100, lastSampleMs: null, elapsedMs: 0, status: 'ACTIVE_DIVE', outcome: null, oxygen: 100,
      player: { x: 0, y: 0 }, sector: 1, predator: spawnPredator(1), echo: null, pingUntilMs: 0, error: null,
    });
  });

  it('ends the dive when oxygen runs out and clamps movement at the entrance', () => {
    const start = { ...createDive(), oxygen: 0.01 };
    expect(stepDive(start, input(50, { move: { x: -1, y: 0 } }))).toMatchObject({
      status: 'DEBRIEF', outcome: 'O2_DEPLETED', oxygen: 0, player: { x: 0, y: 0 },
    });
  });

  it('requires steering in the final sector', () => {
    let state = createDive();
    for (let t = 50; t <= 130_000 && !state.outcome; t += 50) {
      state = stepDive(state, input(t, { move: { x: 1, y: 0 } }));
    }
    expect(state).toMatchObject({ sector: 3, outcome: 'HULL_BREACH' });
  });

  it('keeps the predator inside the tightest canyon for a patrol cycle', () => {
    let state: ReturnType<typeof createDive> = {
      ...createDive(), player: { x: 2000, y: 0 }, sector: 3, predator: spawnPredator(3),
    };
    for (let t = 50; t <= 24_000; t += 50) {
      state = stepDive(state, input(t));
      const { x, y } = state.predator;
      expect(Math.abs(y - centerY(x)) + 10).toBeLessThanOrEqual(halfWidth(3) + 1e-8);
    }
    expect(state.status).toBe('ACTIVE_DIVE');
  });

  it('allows calm extraction through all three sectors in 120–180 simulated seconds', () => {
    let state = createDive();
    const sectors = new Set<Sector>([state.sector]);
    for (let t = 50; t <= 180_000 && state.status === 'ACTIVE_DIVE'; t += 50) {
      const { x, y } = state.player;
      const slope = 0.56549 * Math.cos(x * Math.PI / 500);
      const routeY = centerY(x) - 30;
      state = stepDive(state, input(t, { move: { x: 1, y: slope + (routeY - y) / 35 } }));
      sectors.add(state.sector);
    }
    expect([...sectors]).toEqual([1, 2, 3]);
    expect(state).toMatchObject({ status: 'DEBRIEF', outcome: 'EXTRACTED', player: { x: 3000 } });
    expect(state.elapsedMs).toBeGreaterThanOrEqual(120_000);
    expect(state.elapsedMs).toBeLessThanOrEqual(180_000);
    expect(state.oxygen).toBeGreaterThan(0);
  });
});
