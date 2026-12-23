import { afterEach, beforeEach, expect, it } from 'vitest';
import { CANYON_FORKS } from '../engine/canyonNetwork';
import { SensorNormalizer } from '../engine/sensorNormalizer';
import { ShutterDetector } from '../engine/shutterDetector';
import { createDive, stepDive, type DiveState } from '../engine/stealthEngine';
import { adaptDecodedMetrics, createAdapterState } from '../main/metricsAdapter';
import type { SensorErrorEvent } from '../shared/contracts';

// Each scenario measures decoded-packet processing through the simulation, not
// fixture construction, Vitest assertions, native inference or canvas drawing.
let frames = 0;
let processingMs = 0;
beforeEach(() => {
  frames = 0;
  processingMs = 0;
});
afterEach(({ task }) => {
  if (!frames) return;
  const mean = processingMs / frames;
  console.info(`${task.name}: ${frames} frames, ${mean.toFixed(4)} ms/frame mean`);
  expect(mean).toBeLessThan(2);
});

interface Sample {
  pulse?: number;
  confidence?: number;
  talking?: boolean;
  closed?: boolean;
  trace?: number[];
  error?: SensorErrorEvent;
}

function fixture() {
  const adapter = createAdapterState();
  const sensor = new SensorNormalizer();
  const shutter = new ShutterDetector();
  const origin = 30_000;
  let dive: DiveState = createDive(origin);
  let pings = 0;
  let whispers = 0;

  function sample(t: number, options: Sample = {}) {
    const nowMs = origin + t;
    const trace = (options.trace ?? [0, 0, 0, 0]).map(value => ({ value }));
    const decoded = {
      cardio: {
        pulseRate: [{ value: options.pulse ?? 70, confidence: 80 }],
        arterialPressureTrace: trace,
      },
      breathing: {
        rate: [{ value: 12, confidence: options.confidence ?? 80 }],
        upperTrace: trace,
      },
      face: {
        talking: [{ detected: options.talking ?? false }],
        blinking: [{ detected: options.closed ?? false }],
      },
    };
    const start = performance.now();
    const frame = adaptDecodedMetrics(adapter, decoded, nowMs);
    const normalized = sensor.update(frame)!;
    if (t < 0) return;
    const ping = shutter.update(frame)!;
    dive = stepDive(dive, {
      nowMs, sensor: normalized, move: { x: 0, y: 0 }, pingFired: ping.fired,
      opticalHint: frame.opticalHint, breathTrace: frame.breathTrace, error: options.error,
    });
    processingMs += performance.now() - start;
    frames++;
    if (ping.fired) pings++;
    if (normalized.whisperStarted) whispers++;
    return { frame, normalized, ping, dive };
  }

  sample(-30_000);
  sample(-18_000);
  sample(0);
  return {
    adapter,
    get dive() { return dive; },
    set dive(value: DiveState) { dive = value; },
    get pings() { return pings; },
    get whispers() { return whispers; },
    at: (ms: number, options?: Sample) => sample(ms, options)!,
    run(from: number, until: number, options: Sample = {}) {
      for (let ms = from; ms < until; ms += 50) sample(ms, options);
      return sample(until, options)!;
    },
  };
}

it('keeps a calm resting signature compact', () => {
  const result = fixture().run(50, 1_000);
  expect(result.normalized).toMatchObject({ deltaBpm: 0, sensorMode: 'FULL_TELEMETRY' });
  expect(result.dive).toMatchObject({ ringR: 30, status: 'ACTIVE_DIVE', breathStd: 0 });
  expect(result.dive.oxygen).toBeCloseTo(99.46);
});

it('increases radius and oxygen burn at +18 BPM', () => {
  const calm = fixture().run(50, 1_000).dive;
  const high = fixture().run(50, 1_000, { pulse: 88 });
  expect(high.normalized.deltaBpm).toBe(18);
  expect(high.dive.ringR).toBeGreaterThan(calm.ringR);
  expect(high.dive.oxygen).toBeLessThan(calm.oxygen);
});

it('lures the sector two predator to the origin of a one-second whisper', () => {
  const f = fixture();
  const x = 1500;
  const north = CANYON_FORKS[1]!.northCenterY(x);
  const player = { x, y: north - 45 };
  const predatorY = player.y + 85;
  f.dive = { ...f.dive, sector: 2, player: { ...player, z: 0 }, predator: { ...f.dive.predator, x, y: predatorY } };
  const { dive } = f.run(50, 1_000, { talking: true, trace: [0, 1, -1, 0] });
  expect(dive).toMatchObject({
    cabinNoise: true, respiratoryLockPaused: true, breathStd: null, echo: player,
    predator: { state: 'INVESTIGATE_ECHO', target: player },
  });
  expect(dive.ringR).toBeGreaterThan(150);
  expect(dive.predator.y).toBeLessThan(predatorY);
  expect(f.whispers).toBe(1);
});

it('ignores one 180 ms blink', () => {
  const f = fixture();
  f.run(50, 200, { closed: true });
  f.run(230, 1_000);
  expect(f.pings).toBe(0);
  expect(f.dive.pingUntilMs).toBe(0);
});

it('accepts a 550 ms hold or a 500 ms double blink once, then cools down', () => {
  for (const hold of [true, false]) {
    const f = fixture();
    f.run(50, 150, { closed: true });
    f.run(200, 500, { closed: hold });
    const { ping, dive } = f.at(550, { closed: true });
    expect(ping).toMatchObject({ fired: true, cooldownRemainingMs: 6000 });
    expect(dive.pingUntilMs - dive.elapsedMs).toBe(4000);
    f.at(600);
    f.run(650, 6_500, { closed: true });
    expect(f.pings).toBe(1);
  }
});

it('absorbs a 1.5s confidence dip', () => {
  const f = fixture();
  const dip = f.run(50, 1_550, { confidence: 10 });
  expect(dip.normalized.sensorMode).toBe('FULL_TELEMETRY');
  expect(f.at(1_600).normalized.breathPenaltyEnabled).toBe(true);
});

it('drops ballast after 3.5s below confidence 45 while keeping pulse', () => {
  const result = fixture().run(50, 3_550, { confidence: 44, pulse: 88, trace: [1, -1] });
  expect(result.normalized.sensorMode).toBe('PULSE_ACOUSTIC_DEGRADED');
  expect(result.dive).toMatchObject({ ringR: 84, breathStd: null });
});

it('restores ballast after 3.5s at confidence 45', () => {
  const f = fixture();
  expect(f.run(50, 3_550, { confidence: 0 }).dive.breathStd).toBeNull();
  const result = f.run(3_600, 7_100, { confidence: 45, trace: [1, -1] });
  expect(result.normalized.sensorMode).toBe('FULL_TELEMETRY');
  expect(result.dive.breathStd).toBeGreaterThan(0);
  expect(result.dive.ringR).toBeGreaterThan(30);
});

it('pauses on a 3.5s gap without draining oxygen or advancing the dive', () => {
  const f = fixture();
  const before = f.run(50, 500).dive;
  const { dive } = f.at(4_000);
  expect(dive).toMatchObject({
    status: 'SENSOR_STALE', elapsedMs: before.elapsedMs, oxygen: before.oxygen,
    predator: before.predator, player: before.player,
  });
});

it('does not recycle a previous pulse for an explicitly malformed update', () => {
  const f = fixture();
  for (const [i, pulse] of [NaN, Infinity, -10, 400].entries()) {
    const { frame, normalized, dive } = f.at(50 + i * 50, { pulse });
    expect(frame.pulseBpm).toBeNull();
    expect(normalized.deltaBpm).toBeNull();
    expect(Number.isFinite(dive.ringR)).toBe(true);
  }
});

it('retains only the last 64 samples of a 5000-sample trace flood', () => {
  const trace = Array.from({ length: 5000 }, (_, i) => i);
  const { frame } = fixture().at(50, { trace });
  expect(frame.ppgTrace).toEqual(trace.slice(-64));
  expect(frame.breathTrace).toEqual(trace.slice(-64));
});

it('does not refill the echo marker during 20 seconds of continuous speech', () => {
  const f = fixture();
  const first = f.at(50, { talking: true }).dive.echo;
  expect(first).not.toBeNull();
  expect(f.run(100, 4_900, { talking: true }).dive.echo).toEqual(first);
  expect(f.run(4_950, 20_050, { talking: true }).dive.echo).toBeNull();
  expect(f.whispers).toBe(1);
});

it('surfaces a nonzero validation hint without terminating play', () => {
  const f = fixture();
  f.adapter.opticalCode = 7;
  f.adapter.opticalHint = 'Place more of the chest in view.';
  expect(f.at(50).dive).toMatchObject({ opticalHint: f.adapter.opticalHint, status: 'ACTIVE_DIVE' });
});

it('propagates an SDK error into a safe sensor error state', () => {
  const error: SensorErrorEvent = {
    code: 'SDK_RUNTIME_ERROR', message: 'Fixture failure', monoMs: 30_050, recoverable: false,
  };
  const f = fixture();
  expect(f.at(50, { error }).dive).toMatchObject({ status: 'SENSOR_ERROR', error, elapsedMs: 0 });
  expect(f.at(100).dive.status).toBe('SENSOR_ERROR');
});
