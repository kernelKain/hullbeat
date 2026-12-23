import type { LevelId } from '../engine/campaign';
import { roadFeatureY, sectorStart } from '../engine/canyonNetwork';
import { SensorNormalizer, type NormalizedSample } from '../engine/sensorNormalizer';
import { ShutterDetector } from '../engine/shutterDetector';
import { createDive, spawnCanyonPredator, stepDive, type DiveMove } from '../engine/stealthEngine';
import { SENSOR_STALE_MS, type BiometricFrame } from '../shared/contracts';
import type { ConsoleFrame } from './fixtureDive';

export interface DiveSession {
  paused: boolean;
  ping(): void;
  whisper(): void;
  fireTorpedo(): void;
  deployFlare(): void;
  tick(dtMs: number, move: DiveMove, boost?: boolean): ConsoleFrame;
}

const EMPTY_FRAME: BiometricFrame = {
  seq: 0, monoMs: 0, pulseBpm: null, pulseConf: 0, pulseStable: false, ppgTrace: [],
  breathBpm: null, breathConf: 0, breathStable: false, breathTrace: [], isTalking: false,
  isBlinking: false, earScore: null, opticalCode: 0, opticalHint: '', sensorMode: 'IDLE',
};
const CHEST_FRESH_MS = 500;

export class LiveDive implements DiveSession {
  private held = false;
  private nowMs = 0;
  private lastArrivalNowMs: number | null = null;
  private lastShutterMs = -Infinity;
  private cooldownUntilMs = 0;
  private readonly sensor: SensorNormalizer;
  private readonly equalized: boolean;
  private readonly shutter = new ShutterDetector();
  private normalized: NormalizedSample | null = null;
  private frame = EMPTY_FRAME;
  private pendingWhisperStarted = false;
  private pendingPingFired = false;
  private pendingEyeShutter = false;
  private pendingSpace = false;
  private pendingManualDecoy = false;
  private pendingTorpedo = false;
  private pendingFlare = false;
  private view: ConsoleFrame;

  constructor(sector: 1 | 2 = 1, initialSensor = new SensorNormalizer(), initialSample: NormalizedSample | null = null, levelId?: LevelId) {
    this.sensor = initialSensor;
    this.equalized = initialSample !== null;
    if (initialSample) {
      this.normalized = this.diveSample(initialSample);
      this.nowMs = this.lastArrivalNowMs = initialSample.monoMs;
      this.frame = { ...EMPTY_FRAME, monoMs: this.nowMs, sensorMode: this.normalized.sensorMode };
    }
    const initial = createDive(this.nowMs, levelId);
    const previewX = sectorStart(2, levelId) + 230;
    const previewY = levelId ? roadFeatureY(previewX, 62, 8, levelId) : 90;
    const dive = sector === 2
      ? { ...initial, sector, player: { x: previewX, y: previewY, z: 0 }, predator: spawnCanyonPredator(2, levelId) }
      : initial;
    this.view = { dive, frame: this.frame, deltaBpm: initialSample?.deltaBpm ?? null, cooldownMs: 0, timeMs: this.nowMs };
  }

  get paused() { return this.held; }

  set paused(value: boolean) {
    this.held = value;
    if (value) this.clearEdges();
  }

  pushFrame(frame: BiometricFrame): void {
    const normalized = this.sensor.update(frame);
    if (!normalized) return;
    this.nowMs = this.lastArrivalNowMs === null ? frame.monoMs : Math.max(this.nowMs, frame.monoMs);
    this.lastArrivalNowMs = this.nowMs;
    this.normalized = this.diveSample(normalized);
    this.frame = { ...frame, sensorMode: this.normalized.sensorMode };
    const shutter = this.readShutter(frame.monoMs, frame.earScore, frame.isBlinking, false);
    if (!this.paused && !this.view.dive.outcome) {
      this.pendingWhisperStarted ||= normalized.whisperStarted;
      if (shutter?.fired) {
        this.pendingPingFired = true;
        this.pendingEyeShutter = true;
      }
    }
  }

  ping(): void {
    if (!this.paused && !this.view.dive.outcome && this.view.dive.status === 'ACTIVE_DIVE' && this.normalized) {
      this.pendingSpace = true;
    }
  }

  whisper(): void {
    if (!this.paused && !this.view.dive.outcome && this.view.dive.status === 'ACTIVE_DIVE' && this.normalized) {
      this.pendingManualDecoy = true;
    }
  }

  fireTorpedo(): void {
    if (!this.paused && !this.view.dive.outcome && this.view.dive.status === 'ACTIVE_DIVE' && this.normalized) {
      this.pendingTorpedo = true;
    }
  }

  deployFlare(): void {
    if (!this.paused && !this.view.dive.outcome && this.view.dive.status === 'ACTIVE_DIVE' && this.normalized) {
      this.pendingFlare = true;
    }
  }

  private diveSample(sample: NormalizedSample): NormalizedSample {
    return this.equalized && sample.sensorMode === 'WARMING_UP'
      ? { ...sample, sensorMode: 'PULSE_ACOUSTIC_DEGRADED', breathPenaltyEnabled: false }
      : sample;
  }

  tick(dtMs: number, move: DiveMove, boost = false): ConsoleFrame {
    if (this.paused || this.view.dive.outcome || !Number.isFinite(dtMs) || dtMs < 0
        || !Number.isFinite(move.x) || !Number.isFinite(move.y)) return this.view;

    const until = this.nowMs + dtMs;
    if (!Number.isFinite(until)) return this.view;
    if (!this.normalized) {
      this.nowMs = until;
      const status = until > SENSOR_STALE_MS ? 'SENSOR_STALE' : 'ACTIVE_DIVE';
      this.view = { ...this.view, timeMs: until, dive: { ...this.view.dive, status, nowMs: until } };
      return this.view;
    }

    const rebase = this.view.dive.status === 'SENSOR_STALE' || this.view.dive.lastSampleMs === null;
    const staleArrival = this.lastArrivalNowMs !== null && until - this.lastArrivalNowMs > SENSOR_STALE_MS;
    if (dtMs > SENSOR_STALE_MS || staleArrival) {
      this.advance(until, move, boost, true);
    } else if (rebase) {
      this.advance(until, move, boost, false);
    } else {
      do {
        this.advance(Math.min(until, this.nowMs + 50), move, boost, false);
      } while (this.nowMs < until && !this.view.dive.outcome);
    }
    return this.view;
  }

  private readShutter(monoMs: number, earScore: number | null, isBlinking: boolean | null, spacePressed: boolean) {
    // A keyboard edge can land ahead of the next IPC timestamp; order the shutter inputs without changing sensor time.
    const at = Math.max(monoMs, this.lastShutterMs + 0.001);
    const sample = this.shutter.update({ monoMs: at, earScore, isBlinking, spacePressed });
    if (sample) {
      this.lastShutterMs = at;
      this.cooldownUntilMs = sample.cooldownRemainingMs > 0 ? at + sample.cooldownRemainingMs : 0;
    }
    return sample;
  }

  private clearEdges() {
    this.pendingSpace = false;
    this.pendingManualDecoy = false;
    this.pendingPingFired = false;
    this.pendingEyeShutter = false;
    this.pendingWhisperStarted = false;
    this.pendingTorpedo = false;
    this.pendingFlare = false;
  }

  private advance(nowMs: number, move: DiveMove, boost: boolean, staleArrival: boolean) {
    const sensor = this.normalized;
    if (!sensor) return;
    const stale = staleArrival || nowMs - sensor.monoMs > SENSOR_STALE_MS;
    if (this.pendingSpace && !stale && nowMs >= this.cooldownUntilMs) {
      this.pendingPingFired ||= this.readShutter(nowMs, null, null, true)?.fired ?? false;
    }
    const pingFired = !stale && this.pendingPingFired;
    const eyeShutterFired = !stale && this.pendingEyeShutter;
    const whisperStarted = !stale && this.pendingWhisperStarted;
    const manualDecoy = !stale && this.pendingManualDecoy;
    const fireTorpedo = !stale && this.pendingTorpedo;
    const deployFlare = !stale && this.pendingFlare;
    this.clearEdges();

    const previous = this.view.dive;
    const base = previous.status === 'SENSOR_STALE' && previous.lastSampleMs === null
      ? nowMs
      : previous.lastSampleMs === null ? sensor.monoMs : this.nowMs;
    const chestMs = this.frame.breathTraceMs;
    const breathFresh = chestMs != null && chestMs <= nowMs && nowMs - chestMs <= CHEST_FRESH_MS
      && this.frame.breathStable && this.frame.opticalCode === 0;
    const dive = stepDive({
      ...previous,
      nowMs: base,
      // The adapter owns edge deduplication. A keyboard ping need not wait for a new camera sample.
      lastSampleMs: pingFired && previous.status === 'ACTIVE_DIVE' ? null : previous.lastSampleMs,
    }, {
      nowMs,
      move,
      boost,
      fireTorpedo,
      deployFlare,
      manualDecoy,
      sensor: { ...sensor, whisperStarted },
      breathBpm: this.frame.breathBpm,
      breathFresh,
      breathTrace: this.frame.breathTrace,
      opticalHint: this.frame.opticalHint,
      pingFired,
      eyeShutterFired,
      error: staleArrival ? { code: 'SENSOR_STALE', message: 'Signal lost', recoverable: true, monoMs: nowMs } : undefined,
    });
    this.nowMs = nowMs;
    this.view = {
      dive, frame: this.frame, deltaBpm: sensor.deltaBpm, cooldownMs: Math.max(0, this.cooldownUntilMs - nowMs),
      timeMs: dive.status === 'SENSOR_STALE' ? this.view.timeMs : nowMs,
    };
  }
}
