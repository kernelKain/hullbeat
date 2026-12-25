import { analyzeFrameLighting, CameraOptimizer, type CameraLightStats, type CameraPreset } from './cameraOptimizer';

export interface FrameReport {
  stats: CameraLightStats;
  dim: boolean;
}

const LIGHT_SAMPLE_INTERVAL_MS = 500;
const PUSH_FPS_WINDOW_MS = 1000;
const LOW_LIGHT_LUMA = 60;
const RECOVERED_LIGHT_LUMA = 72;

/** Applies the lighting lift in place and reports lighting and cadence twice a second. */
export class FrameTuner {
  private readonly optimizer: CameraOptimizer;
  private lastSampleMs = -Infinity;
  private firstMs: number | undefined;
  private times: number[] = [];
  private dim = false;

  constructor(preset: CameraPreset) {
    this.optimizer = new CameraOptimizer(preset);
  }

  setPreset(preset: CameraPreset): void {
    this.optimizer.setPreset(preset);
  }

  process(rgba: Uint8ClampedArray, width: number, height: number, nowMs: number): FrameReport | null {
    this.firstMs ??= nowMs;
    while ((this.times[0] ?? Infinity) <= nowMs - PUSH_FPS_WINDOW_MS) this.times.shift();
    this.times.push(nowMs);
    let report: FrameReport | null = null;
    if (nowMs - this.lastSampleMs >= LIGHT_SAMPLE_INTERVAL_MS) {
      this.lastSampleMs = nowMs;
      const lighting = analyzeFrameLighting(rgba, width, height);
      const gain = this.optimizer.updateGain(lighting.faceLuma, nowMs, lighting);
      this.dim = lighting.faceLuma < (this.dim ? RECOVERED_LIGHT_LUMA : LOW_LIGHT_LUMA);
      const preset = this.optimizer.getPreset();
      const elapsedMs = nowMs - this.firstMs;
      const pushFps = elapsedMs === 0 ? 0 : Math.round(elapsedMs < PUSH_FPS_WINDOW_MS
        ? (this.times.length - 1) * 1000 / elapsedMs : this.times.length);
      report = {
        dim: this.dim,
        stats: {
          luma: Math.round(lighting.faceLuma),
          bgLuma: Math.round(lighting.bgLuma),
          backlit: lighting.backlit,
          gain, preset, pushFps,
          statusLabel: lighting.backlit
            ? preset === 'raw' ? 'BACKLIT · USE FRONT LIGHT' : 'BACKLIT · SHADOW LIFT ON'
            : this.dim ? 'LOW LIGHT · USE FRONT LIGHT' : 'CLEAR',
        },
      };
    }
    this.optimizer.applyInPlace(rgba);
    return report;
  }
}
