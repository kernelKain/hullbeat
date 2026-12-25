import { MIN_BREATH_CONFIDENCE, MIN_RESTING_PULSE_CONF, RESTING_PULSE_RANGE } from '../engine/sensorNormalizer';
import type { EarThresholds } from '../engine/shutterDetector';
import { BREATH_BPM_RANGE, PULSE_BPM_RANGE, sanitizeFiniteNumber, type BiometricFrame } from '../shared/contracts';

export const FAST_REDIVE_RELOCK_MS = 2500;

const COACHING_SAMPLE_MS = 500;
const REPEATED_HINT_COUNT = 3;
const MULTIPLE_FACES = 2;
const LOW_LIGHT = 5;
const CHEST_OUT_OF_FRAME = 7;
const LOW_FRAME_RATE = 11;
const MIN_LIVE_PULSE_CONFIDENCE = 10;

export interface FastRediveBaseline {
  earThresholds?: EarThresholds;
  restingBpm: number;
  breathBpm: number | null;
}

export interface DiveOpticalFeedback {
  chestHintCount: number;
  multiFaceHintCount: number;
  lowLightFrames: number;
  livePulseSamples: number;
  highConfPulseSamples: number;
  lowFpsHints: number;
}

export interface OpticalCoaching {
  needsRecalibration: boolean;
  tips: string[];
}

export function createFastRediveBaseline(restingPulse: number | null, frame: BiometricFrame | null, earThresholds?: EarThresholds | null): FastRediveBaseline | null {
  const restingBpm = sanitizeFiniteNumber(restingPulse, RESTING_PULSE_RANGE.min, RESTING_PULSE_RANGE.max);
  if (restingBpm === null) return null;
  const breathBpm = frame?.breathStable && !frame.isTalking && frame.breathConf >= MIN_BREATH_CONFIDENCE
    ? sanitizeFiniteNumber(frame.breathBpm, BREATH_BPM_RANGE.min, BREATH_BPM_RANGE.max) : null;
  return { restingBpm, breathBpm, ...(earThresholds ? { earThresholds } : {}) };
}

export function getFastRediveDecision(elapsedMs: number, frame: BiometricFrame | null): 'WAIT' | 'LAUNCH' | 'RECALIBRATE' {
  if (elapsedMs < FAST_REDIVE_RELOCK_MS) return 'WAIT';
  return frame && frame.faceDetected !== false && (frame.opticalCode === 0 || frame.opticalCode === CHEST_OUT_OF_FRAME)
    ? 'LAUNCH' : 'RECALIBRATE';
}

export class DiveOpticalMonitor {
  readonly counts: DiveOpticalFeedback = {
    chestHintCount: 0, multiFaceHintCount: 0, lowLightFrames: 0,
    livePulseSamples: 0, highConfPulseSamples: 0, lowFpsHints: 0,
  };
  private lastMs = -Infinity;

  observe(frame: BiometricFrame, dimOrBacklit: boolean): void {
    if (!Number.isFinite(frame.monoMs) || frame.monoMs < this.lastMs + COACHING_SAMPLE_MS) return;
    this.lastMs = frame.monoMs;
    if (frame.opticalCode === CHEST_OUT_OF_FRAME) this.counts.chestHintCount += 1;
    if (frame.opticalCode === MULTIPLE_FACES) this.counts.multiFaceHintCount += 1;
    if (dimOrBacklit || frame.opticalCode === LOW_LIGHT) this.counts.lowLightFrames += 1;
    if (frame.opticalCode === LOW_FRAME_RATE) this.counts.lowFpsHints += 1;
    if (Number.isFinite(frame.pulseConf) && frame.pulseConf >= MIN_LIVE_PULSE_CONFIDENCE
        && sanitizeFiniteNumber(frame.pulseBpm, PULSE_BPM_RANGE.min, PULSE_BPM_RANGE.max) !== null) {
      this.counts.livePulseSamples += 1;
      if (frame.pulseStable && frame.pulseConf >= MIN_RESTING_PULSE_CONF) this.counts.highConfPulseSamples += 1;
    }
  }
}

export function summarizeDiveOpticalFeedback(counts: DiveOpticalFeedback): OpticalCoaching {
  const tips: string[] = [];
  if (counts.chestHintCount >= REPEATED_HINT_COUNT) tips.push('Sit upright and keep your upper chest in the camera frame.');
  if (counts.multiFaceHintCount >= REPEATED_HINT_COUNT) tips.push('Keep only one face in view, including reflections.');
  if (counts.lowLightFrames >= REPEATED_HINT_COUNT) tips.push('Face a light and move bright windows out of the background.');
  if (counts.livePulseSamples === 0) {
    tips.push(counts.lowFpsHints >= REPEATED_HINT_COUNT
      ? 'No usable pulse signal: camera frame rate was too low (<25 FPS). Close other camera apps or select a 30 FPS camera mode, then recalibrate.'
      : 'No usable pulse signal. Improve front lighting, center your face, and hold still while recalibrating.');
  } else if (counts.highConfPulseSamples < REPEATED_HINT_COUNT) {
    tips.push('Pulse detected with low confidence overall. Face a steady light and hold still for a stronger lock.');
  }
  return { needsRecalibration: tips.length > 0, tips };
}
