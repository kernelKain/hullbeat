import type { LevelId } from '../engine/campaign';
import { DEFAULT_DIFFICULTY, type DifficultyId } from '../engine/difficulty';
import { roadFeatureY, sectorStart } from '../engine/canyonNetwork';
import { SensorNormalizer, type NormalizedSample } from '../engine/sensorNormalizer';
import { ShutterDetector } from '../engine/shutterDetector';
import { createDive, spawnCanyonPredator, stepDive, type DiveMove, type DiveState } from '../engine/stealthEngine';
import { MAX_TRACE_SAMPLES, type BiometricFrame } from '../shared/contracts';
import type { DiveSession } from './liveDive';

export type Profile = 'steady' | 'stress' | 'degraded' | 'stale';

export interface ConsoleFrame {
  eyeState?: 'OPEN' | 'CLOSED' | 'LOST';
  lastEyeHoldMs?: number;
  dive: DiveState;
  frame: BiometricFrame;
  deltaBpm: number | null;
  cooldownMs: number;
  timeMs: number;
}

const START_MS = 30_000;
const IDLE = { x: 0, y: 0 };
const TAU = Math.PI * 2;

function lobe(phase: number, center: number, width: number): number {
  return Math.exp(-((phase - center) ** 2) / width ** 2);
}

function signal(monoMs: number, seq: number, profile: Profile, isTalking: boolean): BiometricFrame {
  const t = (monoMs - START_MS) / 1000;
  const obscured = profile === 'degraded';
  const stress = profile === 'stress';
  return {
    seq,
    monoMs,
    pulseBpm: t < 0 ? 68 : (stress ? 91 : 72) + 2 * Math.sin(t * 0.64),
    pulseConf: 96,
    pulseStable: true,
    ppgTrace: Array.from({ length: MAX_TRACE_SAMPLES }, (_, i) => {
      const s = t - (MAX_TRACE_SAMPLES - 1 - i) * 0.058;
      const beat = s * (stress ? 91 : 72) / 60 + 0.48 + 0.07 * Math.sin(s * 0.63);
      const phase = beat - Math.floor(beat);
      return 0.08 + (0.87 + 0.06 * Math.sin(s * 1.2)) * lobe(phase, 0.24, 0.11)
        + 0.35 * lobe(phase, 0.49, 0.16) - 0.065 * lobe(phase, 0.38, 0.035);
    }),
    breathBpm: obscured ? null : 14,
    breathConf: obscured ? 18 : 92,
    breathStable: !obscured,
    breathTrace: Array.from({ length: MAX_TRACE_SAMPLES }, (_, i) => {
      const s = t - (MAX_TRACE_SAMPLES - 1 - i) * 0.096;
      const phase = s * 14 / 60 * TAU + 0.35;
      return obscured ? 0.04 * Math.sin(s * 9) : 0.78 * Math.sin(phase) + 0.11 * Math.sin(phase * 2 - 0.8);
    }),
    isTalking,
    isBlinking: false,
    earScore: 0.28,
    opticalCode: obscured ? 7 : 0,
    opticalHint: obscured ? 'Chest signal obscured' : '',
    sensorMode: 'WARMING_UP',
  };
}

export class FixtureDive implements DiveSession {
  profile: Profile = 'steady';
  private held = false;

  get paused() { return this.held; }

  set paused(value: boolean) {
    this.held = value;
    if (value) {
      this.dontLookKeyHeld = false;
      this.assistEyesUntil = this.whisperUntil = 0;
      this.pingRequested = this.torpedoRequested = this.flareRequested = false;
    }
  }

  setEyesHeld(held: boolean) {
    this.dontLookKeyHeld = held && !this.paused;
  }
  private now = START_MS;
  private running = false;
  private whisperUntil = 0;
  private assistEyesUntil = 0;
  private dontLookKeyHeld = false;
  private pingRequested = false;
  private torpedoRequested = false;
  private flareRequested = false;
  private readonly sensor = new SensorNormalizer();
  private readonly shutter = new ShutterDetector();
  private normalized: NormalizedSample;
  private view: ConsoleFrame;

  constructor(sector: 1 | 2 = 2, levelId?: LevelId, difficulty: DifficultyId = DEFAULT_DIFFICULTY) {
    this.sensor.update(signal(0, 0, 'steady', false));
    this.sensor.update(signal(12_000, 1, 'steady', false));
    const frame = signal(START_MS, 2, 'steady', false);
    const normalized = this.sensor.update(frame);
    if (!normalized) throw new Error('Fixture clock could not be initialized');
    this.normalized = normalized;
    frame.sensorMode = normalized.sensorMode;
    this.shutter.update(frame);
    const dive = createDive(START_MS, levelId, difficulty);
    const previewX = sectorStart(2, levelId) + 230;
    const previewY = levelId ? roadFeatureY(previewX, 62, 8, levelId) : 90;
    const seed = sector === 2
      ? { ...dive, sector, player: { x: previewX, y: previewY, z: 0 }, predator: spawnCanyonPredator(2, levelId), oxygen: 76, elapsedMs: 52_000 }
      : dive;
    this.view = { dive: seed, frame, deltaBpm: normalized.deltaBpm, cooldownMs: 0, timeMs: this.now };
    this.advance(this.now, IDLE);
  }

  whisper() {
    if (!this.paused) {
      this.whisperUntil = this.now + 1000;
      this.running = true;
    }
  }

  ping() {
    if (!this.paused) {
      this.pingRequested = true;
      this.assistEyesUntil = this.now + 750;
      this.running = true;
    }
  }

  fireTorpedo() {
    if (!this.paused) {
      this.torpedoRequested = true;
      this.running = true;
    }
  }

  deployFlare() {
    if (!this.paused) {
      this.flareRequested = true;
      this.running = true;
    }
  }

  tick(dtMs: number, move: DiveMove, boost = false): ConsoleFrame {
    const until = this.now + dtMs;
    if (this.paused || this.view.dive.outcome || !Number.isFinite(until) || until <= this.now) return this.view;
    if (move.x !== 0 || move.y !== 0 || move.ascend || move.dive) this.running = true;
    while (this.now < until && !this.view.dive.outcome) {
      this.advance(Math.min(until, this.now + 50), move, boost);
    }
    return this.view;
  }

  private advance(nowMs: number, move: DiveMove, boost = false) {
    this.now = nowMs;
    let { frame, dive, cooldownMs } = this.view;
    let pingFired = false;
    if (this.profile !== 'stale' && nowMs > frame.monoMs) {
      frame = signal(nowMs, frame.seq + 1, this.profile, nowMs < this.whisperUntil);
      const normalized = this.sensor.update(frame);
      if (normalized) this.normalized = normalized;
      frame.sensorMode = this.normalized.sensorMode;
      const ping = this.shutter.update({ ...frame, spacePressed: this.pingRequested });
      pingFired = ping?.fired ?? false;
      cooldownMs = ping?.cooldownRemainingMs ?? cooldownMs;
    }
    const fireTorpedo = this.torpedoRequested;
    const deployFlare = this.flareRequested;
    this.pingRequested = false;
    this.torpedoRequested = false;
    this.flareRequested = false;
    if (!this.running) dive = { ...dive, nowMs };
    dive = stepDive(dive, {
      nowMs,
      sensor: this.normalized,
      move,
      boost,
      fireTorpedo,
      deployFlare,
      breathBpm: frame.breathBpm,
      breathFresh: this.profile !== 'stale' && frame.breathStable,
      breathTrace: frame.breathTrace,
      opticalHint: frame.opticalHint,
      pingFired,
      eyeShutterFired: pingFired,
      assistEyes: this.dontLookKeyHeld || nowMs <= this.assistEyesUntil,
      assistVoice: nowMs < this.whisperUntil,
      assisted: true,
      dontLookKeyHeld: this.dontLookKeyHeld,
    });
    this.view = {
      dive,
      frame,
      deltaBpm: this.normalized.deltaBpm,
      cooldownMs,
      timeMs: dive.status === 'SENSOR_STALE' ? this.view.timeMs : nowMs,
    };
  }
}
