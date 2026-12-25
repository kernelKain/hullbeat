import type { BiometricFrame } from '../shared/contracts';
import { calibrateEarThresholds, type EarThresholds } from './shutterDetector';

export type EyeCalibrationPhase = 'MISSING' | 'OPEN' | 'CLOSE' | 'REOPEN' | 'READY' | 'BLINK_ONLY';

/** Learn the player's eyelid range without retaining landmarks or video. */
export class EyeCalibration {
  private open: number[] = [];
  private closed: number[] = [];
  private lastMs = -Infinity;
  private since = 0;
  private reference = 0;
  private confirmed = false;
  thresholds: EarThresholds | null = null;
  phase: EyeCalibrationPhase = 'MISSING';

  update(frame: BiometricFrame): void {
    const at = frame.eyeMs === undefined ? frame.monoMs : frame.eyeMs;
    const ear = frame.earScore;
    if (frame.faceDetected === false || frame.opticalCode === 2 || at == null || frame.monoMs - at > 200
        || ear === null || !Number.isFinite(ear) || ear < 0 || ear > 1) {
      this.closed = [];
      this.phase = ear === null && frame.faceDetected && at != null && frame.monoMs - at <= 200
        ? 'BLINK_ONLY' : 'MISSING';
      return;
    }
    if (this.confirmed) {
      this.phase = 'READY';
      return;
    }
    if (at <= this.lastMs) return;
    if (at - this.lastMs > 200) {
      this.closed = [];
      if (!this.reference) this.open = [];
    }
    this.lastMs = at;
    if (!this.reference) {
      this.phase = 'OPEN';
      if (frame.isBlinking || ear < 0.12) return;
      if (!this.open.length) this.since = at;
      this.open.push(ear);
      this.thresholds = calibrateEarThresholds(this.open);
      if (at - this.since < 1000 || this.open.length < 10) return;
      this.open.sort((a, b) => a - b);
      this.reference = this.open[Math.floor(this.open.length * 0.65)]!;
    }

    // Require a deliberate dip, sustained across independent measurements,
    // followed by reopening. Normal short blinks never train the threshold.
    if (ear <= this.reference * 0.87) {
      if (!this.closed.length) this.since = at;
      if (this.closed.length < 90) this.closed.push(ear);
      this.phase = at - this.since >= 420 && this.closed.length >= 6 ? 'REOPEN' : 'CLOSE';
      return;
    }
    if (this.phase === 'REOPEN' && ear < this.reference * 0.93) return;
    if (this.phase === 'REOPEN' && this.closed.length) {
      this.closed.sort((a, b) => a - b);
      const shut = this.closed[Math.floor(this.closed.length / 2)]!;
      const range = this.reference - shut;
      this.thresholds = { close: shut + range * 0.38, open: shut + range * 0.66 };
      this.confirmed = true;
    }
    this.closed = [];
    this.phase = this.confirmed ? 'READY' : 'CLOSE';
  }
}
