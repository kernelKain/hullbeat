import type { LevelId } from '../engine/campaign';
import { DEFAULT_DIFFICULTY, type DifficultyId } from '../engine/difficulty';
import { roadFeatureY, sectorStart } from '../engine/canyonNetwork';
import { SensorNormalizer, type NormalizedSample } from '../engine/sensorNormalizer';
import { ShutterDetector, type EarThresholds } from '../engine/shutterDetector';
import { createDive, spawnCanyonPredator, stepDive, type DiveMove } from '../engine/stealthEngine';
import { SENSOR_STALE_MS, type BiometricFrame } from '../shared/contracts';
import type { ConsoleFrame } from './fixtureDive';

export interface DiveSession {
  paused: boolean;
  setEyesHeld(held: boolean): void;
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
// Shorter than the shortest lock hold, even when other SDK streams keep updating.
const GESTURE_FRESH_MS = 200;
const PULSE_GAMEPLAY_FRESH_MS = 1500;

function gestureFresh(now: number, sample: number | null | undefined, frame: BiometricFrame) {
  const at = sample === undefined ? frame.monoMs : sample;
  return frame.faceDetected !== false && at !== null && now >= at && now - at <= GESTURE_FRESH_MS;
}
const OPTICAL_CODE_7_GRACE_MS = 1500;

export class LiveDive implements DiveSession {
  private held = false;
  private nowMs = 0;
  private lastArrivalNowMs: number | null = null;
  private lastShutterMs = -Infinity;
  private lastEyeSampleMs = -Infinity;
  private cooldownUntilMs = 0;
  private readonly sensor: SensorNormalizer;
  private readonly equalized: boolean;
  private readonly shutter: ShutterDetector;
  private opticalCode7SinceMs: number | null = null;
  private normalized: NormalizedSample | null = null;
  private frame = EMPTY_FRAME;
  private pendingWhisperStarted = false;
  private pendingPingFired = false;
  private pendingEyeShutter = false;
  private pendingSpace = false;
  private pendingNoisyPing = false;
  private pendingManualDecoy = false;
  private assistEyesUntilMs = -Infinity;
  private assistVoiceUntilMs = -Infinity;
  private eyesClosed = false;
  private dontLookKeyHeld = false;
  assistMode: boolean;
  private pendingTorpedo = false;
  private pendingFlare = false;
  private view: ConsoleFrame;

  constructor(sector: 1 | 2 = 1, initialSensor = new SensorNormalizer(), initialSample: NormalizedSample | null = null, levelId?: LevelId, difficulty: DifficultyId = DEFAULT_DIFFICULTY, earThresholds?: EarThresholds | null, assistMode = false) {
    this.sensor = initialSensor;
    this.shutter = new ShutterDetector(earThresholds);
    this.assistMode = assistMode;
    this.equalized = initialSample !== null;
    if (initialSample) {
      this.normalized = this.diveSample(initialSample);
      this.nowMs = this.lastArrivalNowMs = initialSample.monoMs;
      this.frame = { ...EMPTY_FRAME, monoMs: this.nowMs, sensorMode: this.normalized.sensorMode };
    }
    const initial = createDive(this.nowMs, levelId, difficulty);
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
    if (value) {
      this.dontLookKeyHeld = false;
      this.assistEyesUntilMs = this.assistVoiceUntilMs = -Infinity;
      this.clearEdges();
    }
  }

  setEyesHeld(held: boolean) {
    this.dontLookKeyHeld = held && this.assistMode && !this.paused;
  }

  pushFrame(frame: BiometricFrame): void {
    const talking = frame.isTalking && gestureFresh(frame.monoMs, frame.talkingMs, frame);
    const normalized = this.sensor.update({ ...frame, isTalking: talking });
    if (!normalized) return;
    this.nowMs = this.lastArrivalNowMs === null ? frame.monoMs : Math.max(this.nowMs, frame.monoMs);
    this.lastArrivalNowMs = this.nowMs;
    this.normalized = this.diveSample(normalized);
    this.frame = { ...frame, sensorMode: this.normalized.sensorMode };
    if (frame.opticalCode === 7) this.opticalCode7SinceMs ??= frame.monoMs;
    else this.opticalCode7SinceMs = null;
    const eyesFresh = gestureFresh(frame.monoMs, frame.eyeMs, frame);
    const eyeMs = frame.eyeMs ?? frame.monoMs;
    const shutter = eyesFresh && eyeMs > this.lastEyeSampleMs
      ? this.readShutter(eyeMs, frame.earScore, frame.isBlinking, false) : null;
    if (shutter) {
      this.lastEyeSampleMs = eyeMs;
      this.eyesClosed = shutter.eyesClosed === true;
    } else if (!eyesFresh) {
      this.eyesClosed = false;
      this.readShutter(frame.monoMs, null, null, false);
    }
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
      if (this.assistMode) {
        this.pendingSpace = true;
        this.assistEyesUntilMs = this.nowMs + 750;
      } else {
        this.pendingNoisyPing = true;
      }
    }
  }

  whisper(): void {
    if (!this.paused && !this.view.dive.outcome && this.view.dive.status === 'ACTIVE_DIVE' && this.normalized) {
      if (!this.assistMode) return;
      this.pendingManualDecoy = true;
      this.assistVoiceUntilMs = this.nowMs + 600;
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
      if (sample.cooldownRemainingMs > 0) this.cooldownUntilMs = Math.max(this.cooldownUntilMs, at + sample.cooldownRemainingMs);
    }
    return sample;
  }

  private clearEdges() {
    this.pendingSpace = false;
    this.pendingNoisyPing = false;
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
      const fired = this.readShutter(nowMs, null, null, true)?.fired ?? false;
      this.pendingPingFired ||= fired;
      this.pendingEyeShutter ||= fired;
    }
    const pingFired = !stale && this.pendingPingFired;
    const eyeShutterFired = !stale && this.pendingEyeShutter;
    const noisyPingFired = !stale && this.pendingNoisyPing && nowMs >= this.cooldownUntilMs;
    if (noisyPingFired) {
      this.cooldownUntilMs = nowMs + 6_000;
    }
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
    const pulseMs = this.frame.pulseMs === undefined ? sensor.monoMs : this.frame.pulseMs;
    const deltaBpm = pulseMs !== null && nowMs >= pulseMs && nowMs - pulseMs <= PULSE_GAMEPLAY_FRESH_MS
      ? sensor.deltaBpm : null;
    const opticalBreathOk = this.frame.opticalCode === 0
      || (this.frame.opticalCode === 7 && this.opticalCode7SinceMs !== null && nowMs - this.opticalCode7SinceMs < OPTICAL_CODE_7_GRACE_MS);
    const breathFresh = chestMs != null && chestMs <= nowMs && nowMs - chestMs <= CHEST_FRESH_MS
      && this.frame.breathStable && opticalBreathOk;
    const faceDetected = this.frame.faceDetected ?? (this.frame.earScore !== null || this.frame.isBlinking || this.frame.opticalCode === 0);
    const eyeTracked = !stale && gestureFresh(nowMs, this.frame.eyeMs, this.frame);
    const dive = stepDive({
      ...previous,
      nowMs: base,
      // The adapter owns edge deduplication. A keyboard ping need not wait for a new camera sample.
      lastSampleMs: (pingFired || noisyPingFired) && previous.status === 'ACTIVE_DIVE' ? null : previous.lastSampleMs,
    }, {
      nowMs,
      move,
      boost,
      fireTorpedo,
      deployFlare,
      manualDecoy,
      sensor: { ...sensor, deltaBpm, whisperStarted, respiratoryLockPaused: sensor.respiratoryLockPaused
        && gestureFresh(nowMs, this.frame.talkingMs, this.frame) },
      breathBpm: this.frame.breathBpm,
      breathFresh,
      breathTrace: this.frame.breathTrace,
      opticalHint: this.frame.opticalHint,
      pingFired,
      eyeShutterFired,
      noisyPingFired,
      eyesClosed: this.eyesClosed && eyeTracked,
      eyeTracked,
      dontLookKeyHeld: this.assistMode && this.dontLookKeyHeld,
      assistEyes: this.assistMode && (this.dontLookKeyHeld || nowMs <= this.assistEyesUntilMs),
      assistVoice: this.assistMode && nowMs <= this.assistVoiceUntilMs,
      assisted: this.assistMode,
      faceDetected,
      error: staleArrival ? { code: 'SENSOR_STALE', message: 'Signal lost', recoverable: true, monoMs: nowMs } : undefined,
    });
    this.nowMs = nowMs;
    this.view = {
      dive, frame: this.frame, deltaBpm, cooldownMs: Math.max(0, this.cooldownUntilMs - nowMs),
      eyeState: !eyeTracked ? 'LOST' : this.eyesClosed ? 'CLOSED' : 'OPEN',
      lastEyeHoldMs: this.shutter.lastEyeHoldMs,
      timeMs: dive.status === 'SENSOR_STALE' ? this.view.timeMs : nowMs,
    };
  }
}
