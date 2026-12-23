import { describe, expect, it } from 'vitest';
import { activeRoadAt, CANYON_FORKS, canyonBoundsAt, isInsideCanyon } from './canyonNetwork';
import { centerY, spawnPredator, type Sector } from './predatorAi';
import type { NormalizedSample } from './sensorNormalizer';
import {
  BOOST_SPEED_MULTIPLIER, createDive, createWorldFeatures, halfWidth, MOVE_PER_SECOND, sectorAt, stepDive,
  type DiveInput, type DiveState,
} from './stealthEngine';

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
  it('uses the 10m signature and drops a hunting contact at the cost of 2.4× oxygen', () => {
    const start: DiveState = {
      ...createDive(), player: { x: 242, y: 20 }, oxygen: 70,
      predator: { ...spawnPredator(1), x: 280, y: 20, state: 'HUNT', target: { x: 242, y: 20 } },
      breathHoldArmed: true, flatBreathMs: 2150,
    };
    const next = stepDive(start, input(50, { breathFresh: true, breathBpm: 12, breathTrace: [.5, .5, .5, .5, .5, .5] }));
    expect(next).toMatchObject({ ringR: 10, deadSilentActive: true, predator: { state: 'INVESTIGATE_ECHO' } });
    expect(next.oxygen).toBeCloseTo(70 - 0.54 * 2.4 * 0.05, 6);
  });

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
    expect(moved.player.x).toBeCloseTo(moved.player.y);
    expect(moved.player.x).toBeGreaterThan(40);
    expect(moved.player.x).toBeLessThan(68 / Math.sqrt(2));
    expect(moved.velocity.x).toBeCloseTo(68 / Math.sqrt(2), 2);
    expect(moved.velocity.y).toBeCloseTo(68 / Math.sqrt(2), 2);
    expect(moved.elapsedMs).toBe(1000);
    expect(moved.opticalHint).toBe('Fixture hint');
  });

  it('applies flank boost only while steering, trading oxygen and signature for speed', () => {
    expect(MOVE_PER_SECOND).toBe(68);
    expect(BOOST_SPEED_MULTIPLIER).toBe(1.62);
    const initial = createDive();
    const move = { x: 1, y: 0 };
    const cruise = stepDive(initial, input(1000, { move }));
    const flank = stepDive(initial, input(1000, { move, boost: true }));
    expect(cruise).toMatchObject({ boosting: false, ringR: 30 });
    expect(cruise.velocity.x).toBeCloseTo(68, 2);
    expect(cruise.player.x).toBeGreaterThan(60);
    expect(flank).toMatchObject({ boosting: true, ringR: 68 });
    expect(flank.velocity.x).toBeCloseTo(68 * 1.62, 2);
    expect(flank.player.x).toBeGreaterThan(cruise.player.x * 1.5);
    expect(cruise.oxygen).toBeCloseTo(99.46);
    expect(flank.oxygen).toBeCloseTo(98.91);
    const stopped = stepDive(flank, input(2000, { boost: true }));
    expect(stopped).toMatchObject({ boosting: false, ringR: 30, velocity: { x: 0, y: 0 } });
    expect(stopped.player.x).toBeGreaterThan(flank.player.x);
    expect(stopped.oxygen).toBeCloseTo(flank.oxygen - 0.54);
  });

  it('creates fresh deterministic features inside the canyon with a clear spawn and mine-free centerline', () => {
    const world = createWorldFeatures();
    expect(world).toEqual(createWorldFeatures());
    expect(world.mines).not.toBe(createWorldFeatures().mines);
    expect(world.mines.reduce((counts, mine) => {
      counts[sectorAt(mine.x) - 1]!++;
      return counts;
    }, [0, 0, 0])).toEqual([2, 3, 4]);
    expect(world.oxygenVents).toHaveLength(4);
    expect(world.thermalPlumes).toHaveLength(4);
    const features = [...world.mines, ...world.oxygenVents, ...world.thermalPlumes];
    expect(new Set(features.map(({ id }) => id)).size).toBe(features.length);
    for (const { x, y, radius } of features) {
      expect(x - radius - 8).toBeGreaterThanOrEqual(240);
      expect(isInsideCanyon(x, y, radius)).toBe(true);
    }
    for (const mine of world.mines) {
      for (let x = mine.x - mine.radius - 8; x <= mine.x + mine.radius + 8; x += 1) {
        expect(Math.hypot(x - mine.x, centerY(x) - mine.y)).toBeGreaterThan(mine.radius + 8);
      }
    }
    for (const { x, y } of world.oxygenVents) {
      expect(Math.abs(y - centerY(x))).toBeGreaterThanOrEqual(45);
      expect(Math.abs(y - centerY(x))).toBeLessThanOrEqual(65);
    }
    for (const plume of world.thermalPlumes) expect(plume.radius).toBe(58);
  });

  it('collects an oxygen vent once at contact, adds 25 oxygen and caps it at 100', () => {
    const vent = Object.freeze({ id: 'vent', x: 80, y: 0, radius: 12, collected: false });
    const start = { ...createDive(), player: { x: 60, y: 0 }, oxygen: 64, oxygenVents: [vent] };
    const picked = stepDive(start, input(50));
    expect(picked).toMatchObject({ lastPickupMs: 50, oxygenVents: [{ collected: true }] });
    expect(picked.oxygen).toBeCloseTo(89 - 0.54 * 0.05);
    expect(start.oxygenVents[0]?.collected).toBe(false);
    const again = stepDive(picked, input(100));
    expect(again.lastPickupMs).toBe(50);
    expect(again.oxygen).toBeCloseTo(picked.oxygen - 0.54 * 0.05);
    expect(stepDive({ ...start, oxygen: 91 }, input(50)).oxygen).toBe(100);
  });

  it('attenuates the signature only inside a thermal plume, applying the minimum after masking', () => {
    const sensor = sample(50, { deltaBpm: 18 });
    const plume = { id: 'plume', x: 130, y: 0, radius: 58 };
    const start = { ...createDive(), player: { x: 71, y: 0 }, thermalPlumes: [plume] };
    expect(stepDive(start, input(50, { sensor }))).toMatchObject({ inThermalPlume: false, ringR: 84 });
    const move = { x: 1, y: 0 };
    const entered = stepDive(start, input(50, { sensor, move }));
    expect(entered).toMatchObject({ inThermalPlume: true, ringR: 42 });
    expect(stepDive(entered, input(100))).toMatchObject({ inThermalPlume: true, ringR: 18 });
    expect(stepDive(start, input(50, { sensor, move, boost: true }))).toMatchObject({ inThermalPlume: true, ringR: 61 });
    expect(stepDive(entered, input(100, { move: { x: -1, y: 0 } }))).toMatchObject({ inThermalPlume: false, ringR: 30 });
  });

  it('triggers each touched mine only once and breaches when the third plate is lost', () => {
    const mines = [100, 120, 140].map((x) => Object.freeze({ id: `mine-${x}`, x, y: 0, radius: 10, triggered: false }));
    let state: DiveState = { ...createDive(), mines, player: { x: 82, y: 0 } };
    expect(state).toMatchObject({ hull: 3, maxHull: 3, hullFlashUntilMs: 0 });
    state = stepDive(state, input(50));
    expect(state).toMatchObject({ hull: 2, hullFlashUntilMs: 1250, outcome: null });
    expect(state.mines.map(({ triggered }) => triggered)).toEqual([true, false, false]);
    state = stepDive(state, input(100));
    expect(state).toMatchObject({ hull: 2, hullFlashUntilMs: 1250 });
    state = stepDive({ ...state, player: { x: 102, y: 0 } }, input(150));
    expect(state).toMatchObject({ hull: 1, hullFlashUntilMs: 1350, outcome: null });
    state = stepDive({ ...state, player: { x: 122, y: 0 } }, input(200));
    expect(state).toMatchObject({ hull: 0, hullFlashUntilMs: 1400, outcome: 'HULL_BREACH', status: 'DEBRIEF' });
    expect(state.mines.every(({ triggered }) => triggered)).toBe(true);
    expect(mines.every(({ triggered }) => !triggered)).toBe(true);
  });

  it('sets sector boundaries facing positive x and spawns the next sector predator', () => {
    expect([sectorAt(999), sectorAt(1000), sectorAt(2000)]).toEqual([1, 2, 3]);
    expect([halfWidth(1), halfWidth(2), halfWidth(3)]).toEqual([150, 125, 85]);
    const start = { ...createDive(), player: { x: 999, y: 0 } };
    const moved = stepDive(start, input(50, { move: { x: 1, y: 0 } }));
    expect(moved.sector).toBe(2);
    expect(moved.predator.state).toBe('PATROL');
    expect(moved.predator.x).toBeCloseTo(1500, 0);
    expect(isInsideCanyon(moved.predator.x, moved.predator.y, 10)).toBe(true);
  });

  it('allows the widened north road and records its identity for the radar', () => {
    const x = 2360;
    const start = { ...createDive(), sector: 3 as const, player: { x, y: centerY(x) - 150 }, predator: spawnPredator(3) };
    const next = stepDive(start, input(50));
    expect(next).toMatchObject({
      status: 'ACTIVE_DIVE', hull: 3, player: start.player, activeRoad: { side: 'NORTH', name: 'OBSIDIAN ARCHWAY' },
    });
  });

  it('slides a steering submarine along its side of a seamount without losing hull plates', () => {
    const x = 530;
    const edge = canyonBoundsAt(x).island!.minY;
    const start = { ...createDive(), player: { x, y: edge - 9 }, velocity: { x: 12, y: 68 } };
    const next = stepDive(start, input(50, { move: { x: 1, y: 1 } }));
    expect(next).toMatchObject({ status: 'ACTIVE_DIVE', hull: 3, activeRoad: { side: 'NORTH' } });
    expect(next.player.x).toBeGreaterThan(x);
    expect(isInsideCanyon(next.player.x, next.player.y, 8)).toBe(true);
  });

  it('places pickups and current zones in water and gives the forks distinct rewards', () => {
    const world = createDive();
    const route = ({ x, y }: { x: number; y: number }) => activeRoadAt(x, y)?.side;
    for (const feature of [...world.salvagePods, ...world.resonanceCaches, ...world.currents]) {
      expect(isInsideCanyon(feature.x, feature.y, feature.radius)).toBe(true);
    }
    expect(world.salvagePods.map(route)).toEqual(['SOUTH', 'NORTH', 'SOUTH']);
    expect(route(world.oxygenVents[0]!)).toBe('NORTH');
    expect(route(world.resonanceCaches[0]!)).toBe('SOUTH');
    expect(route(world.currents[1]!)).toBe('SOUTH');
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
    expect(dive.player.x).toBeGreaterThan(3);
    expect(dive.player.x).toBeLessThan(6.8);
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
    expect(next.player.x).toBeGreaterThan(before.player.x);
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
    const origin = { x: CANYON_FORKS[0]!.startX - 15, y: -10 };
    const start = { ...createDive(), player: origin, predator: { ...spawnPredator(1), x: origin.x + 225, y: 0 } };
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
      dive = stepDive(dive, input(nowMs, {
        move: { x: -1, y: 0 },
        sensor: sample(nowMs, { respiratoryLockPaused: true }),
      }));
      if (nowMs === 5050) expect(dive.echo).toEqual(echo);
    }
    expect(dive.status).toBe('ACTIVE_DIVE');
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

    expect(wall).toMatchObject({ status: 'DEBRIEF', outcome: 'HULL_BREACH', hull: 0, player: { x: 3000 } });
    expect(collision).toMatchObject({ status: 'DEBRIEF', outcome: 'HULL_BREACH', hull: 0 });
    expect(stepDive(wall, input(100))).toBe(wall);
    const restarted = createDive(100);
    expect(restarted).toMatchObject({
      nowMs: 100, lastSampleMs: null, elapsedMs: 0, status: 'ACTIVE_DIVE', outcome: null, oxygen: 100,
      player: { x: 0, y: 0 }, sector: 1, activeRoad: null,
      predator: { x: 500, state: 'PATROL', target: null }, echo: null, pingUntilMs: 0, error: null,
    });
    expect(isInsideCanyon(restarted.predator.x, restarted.predator.y, 10)).toBe(true);
  });

  it('ends the dive when oxygen runs out and clamps movement at the entrance', () => {
    const start = { ...createDive(), oxygen: 0.01 };
    expect(stepDive(start, input(50, { move: { x: -1, y: 0 } }))).toMatchObject({
      status: 'DEBRIEF', outcome: 'O2_DEPLETED', oxygen: 0, player: { x: 0, y: 0 },
    });
  });

  it('requires steering in the final sector', () => {
    let state: DiveState = { ...createDive(), sector: 3, player: { x: 2000, y: 0 }, predator: spawnPredator(3) };
    for (let t = 50; t <= 130_000 && !state.outcome; t += 50) {
      state = stepDive(state, input(t, { move: { x: 1, y: 0 } }));
    }
    expect(state).toMatchObject({ sector: 3, outcome: 'HULL_BREACH' });
    expect(isInsideCanyon(state.player.x, state.player.y, 8)).toBe(false);
  });

  it('keeps the predator inside the tightest canyon for a patrol cycle', () => {
    let state: ReturnType<typeof createDive> = {
      ...createDive(), player: { x: 2000, y: 0 }, sector: 3, predator: spawnPredator(3),
    };
    for (let t = 50; t <= 24_000; t += 50) {
      state = stepDive(state, input(t));
      const { x, y } = state.predator;
      expect(isInsideCanyon(x, y, 10)).toBe(true);
    }
    expect(state.status).toBe('ACTIVE_DIVE');
  });

  it.each([0, -30])('allows calm extraction at centerline offset %im in 45–65 seconds without touching a mine', (offset) => {
    let state = createDive();
    const sectors = new Set<Sector>([state.sector]);
    for (let t = 50; t <= 65_000 && state.status === 'ACTIVE_DIVE'; t += 50) {
      const { x, y } = state.player;
      const slope = 0.56549 * Math.cos(x * Math.PI / 500);
      const routeY = centerY(x) + offset;
      state = stepDive(state, input(t, { move: { x: 1, y: slope + (routeY - y) / 35 } }));
      sectors.add(state.sector);
    }
    expect([...sectors]).toEqual([1, 2, 3]);
    expect(state).toMatchObject({ status: 'DEBRIEF', outcome: 'EXTRACTED', hull: 3, player: { x: 3000 } });
    expect(state.elapsedMs).toBeGreaterThanOrEqual(45_000);
    expect(state.elapsedMs).toBeLessThanOrEqual(65_000);
    expect(state.oxygen).toBeGreaterThan(0);
    expect(state.mines.every(({ triggered }) => !triggered)).toBe(true);
  });

  it('accelerates smoothly with thrust and glides to a stop with water drag', () => {
    const start = createDive();
    const t1 = stepDive(start, input(50, { move: { x: 1, y: 0 } }));
    const t2 = stepDive(t1, input(100, { move: { x: 1, y: 0 } }));
    const t3 = stepDive(t2, input(600, { move: { x: 1, y: 0 } }));
    expect(t1.velocity.x).toBeGreaterThan(0);
    expect(t1.velocity.x).toBeLessThan(MOVE_PER_SECOND);
    expect(t2.velocity.x).toBeGreaterThan(t1.velocity.x);
    expect(t3.velocity.x).toBeCloseTo(MOVE_PER_SECOND, 0);

    const glide1 = stepDive(t3, input(650, { move: { x: 0, y: 0 } }));
    expect(glide1.velocity.x).toBeGreaterThan(0);
    expect(glide1.velocity.x).toBeLessThan(t3.velocity.x);
    expect(glide1.player.x).toBeGreaterThan(t3.player.x);

    const settled = stepDive(glide1, input(2000, { move: { x: 0, y: 0 } }));
    expect(settled.velocity).toEqual({ x: 0, y: 0 });
  });

  it('fires acoustic torpedoes with recoil, cooldown, ammo limit, and +160m noise tradeoff', () => {
    const start = createDive();
    expect(start.torpedoAmmo).toBe(3);
    expect(start.torpedoCooldownMs).toBe(0);

    const fired = stepDive(start, input(50, { fireTorpedo: true }));
    expect(fired.torpedoAmmo).toBe(2);
    expect(fired.torpedoes).toHaveLength(1);
    expect(fired.torpedoes[0]!.vx).toBeCloseTo(260);
    expect(fired.velocity.x).toBeLessThan(0);
    expect(fired.ringR).toBeGreaterThanOrEqual(190);
    expect(fired.torpedoCooldownMs).toBeGreaterThan(1300);

    const blocked = stepDive(fired, input(100, { fireTorpedo: true }));
    expect(blocked.torpedoAmmo).toBe(2);

    const noiseCleared = stepDive(fired, input(2700));
    expect(noiseCleared.ringR).toBe(30);
    expect(noiseCleared.torpedoCooldownMs).toBe(0);
  });

  it('destroys tethered sea mines permanently with a torpedo and emits MINE_BLAST', () => {
    const mine = { id: 'mine-test', x: 80, y: 0, radius: 18, triggered: false };
    let state = { ...createDive(), mines: [mine], player: { x: 10, y: 0 } };
    state = stepDive(state, input(50, { fireTorpedo: true }));
    for (let t = 100; t <= 450; t += 50) state = stepDive(state, input(t));
    expect(state.mines[0]?.triggered).toBe(true);
    expect(state.destroyedMineIds).toContain('mine-test');
    expect(state.minesDestroyed).toBe(1);
    expect(state.explosions.some((e) => e.kind === 'MINE_BLAST')).toBe(true);
    expect(state.torpedoes).toHaveLength(0);
  });

  it('stuns and knocks back the Leviathan (+95m, 7s RETREAT) on torpedo hit', () => {
    let state: DiveState = {
      ...createDive(),
      player: { x: 200, y: 0 },
      predator: { ...spawnPredator(1), x: 290, y: 0, state: 'HUNT' as const, target: { x: 200, y: 0 } },
    };
    state = stepDive(state, input(50, { fireTorpedo: true }));
    for (let t = 100; t <= 450; t += 50) state = stepDive(state, input(t));
    expect(state.leviathanHits).toBe(1);
    expect(state.leviathanStunMs).toBeGreaterThan(6000);
    expect(state.predator.state).toBe('RETREAT');
    expect(state.predator.x).toBeGreaterThan(340);
    expect(state.explosions.some((e) => e.kind === 'LEVIATHAN_HIT')).toBe(true);
  });

  it('deploys countermeasure flares that last 6s, distract predator, and recharge every 14s', () => {
    const start = createDive();
    expect(start.flareCharges).toBe(2);
    const deployed = stepDive(start, input(50, { deployFlare: true }));
    expect(deployed.flareCharges).toBe(1);
    expect(deployed.flares).toHaveLength(1);
    expect(deployed.flareCooldownMs).toBe(13_950);

    let current = deployed;
    for (let t = 550; t <= 5550; t += 500) current = stepDive(current, input(t));
    expect(current.flares).toHaveLength(1);
    const expired = stepDive(current, input(6100));
    expect(expired.flares).toHaveLength(0);

    let recharged = expired;
    for (let t = 6600; t <= 14_600; t += 500) recharged = stepDive(recharged, input(t));
    expect(recharged.flareCharges).toBe(2);
    expect(recharged.flareCooldownMs).toBe(0);
  });

  it('includes 3 deterministic salvage pods that restore +1 hull and +1 torpedo once', () => {
    const world = createWorldFeatures();
    expect(world.salvagePods).toHaveLength(3);
    const pod = { id: 'salvage-test', x: 50, y: 0, radius: 18, collected: false };
    const damaged = { ...createDive(), player: { x: 40, y: 0 }, hull: 1, torpedoAmmo: 1, salvagePods: [pod] };
    const picked = stepDive(damaged, input(50));
    expect(picked.hull).toBe(2);
    expect(picked.torpedoAmmo).toBe(2);
    expect(picked.salvageCollected).toBe(1);
    expect(picked.salvagePods[0]?.collected).toBe(true);
    const again = stepDive(picked, input(100));
    expect(again.hull).toBe(2);
    expect(again.torpedoAmmo).toBe(2);
  });
  it("populates deterministic interior rock pillars/arches and hydrothermal cross-currents across all 3 sectors", () => {
    const world = createWorldFeatures();
    expect(world.rockPillars.length).toBeGreaterThanOrEqual(9);
    expect(world.currents).toHaveLength(3);
    for (const pillar of world.rockPillars) {
      expect(isInsideCanyon(pillar.x, pillar.y, pillar.radius)).toBe(true);
    }
  });

  it("slides smoothly around solid rock pillars and tracks smooth heading and bank angles", () => {
    const pillar = { id: "test-spire", x: 120, y: 0, radius: 22, kind: "SPIRE" as const };
    let state: DiveState = { ...createDive(), rockPillars: [pillar], player: { x: 82, y: 12 } };
    for (let t = 50; t <= 500; t += 50) {
      state = stepDive(state, input(t, { move: { x: 1, y: 0.4 } }));
    }
    expect(Math.hypot(state.player.x - pillar.x, state.player.y - pillar.y)).toBeGreaterThanOrEqual(pillar.radius + 7.5);
    expect(state.hull).toBe(3);
    expect(state.headingRad).toBeGreaterThan(0);
    expect(Math.abs(state.bankRad)).toBeGreaterThan(0.01);
  });

  it("applies hydrothermal cross-currents laterally and dampens drift by 75% under Silent Ballast", () => {
    const current = { id: "cur-test", x: 100, y: 0, radius: 70, pushY: 42 };
    const base = { ...createDive(), currents: [current], player: { x: 100, y: 0 } };
    const unstabilized = stepDive(base, input(500, { move: { x: 0, y: 0 } }));
    const stabilized = stepDive(
      { ...base, calmSync: 0.9, silentBallastActive: true },
      input(500, { move: { x: 0, y: 0 }, breathBpm: 12, breathTrace: [0, 0.3, 0.6, 0.9] }),
    );
    expect(unstabilized.player.y).toBeGreaterThan(5);
    expect(stabilized.player.y).toBeLessThan(unstabilized.player.y * 0.4);
  });
});
