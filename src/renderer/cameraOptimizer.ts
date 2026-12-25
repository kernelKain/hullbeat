export type CameraPreset = 'auto' | 'lowlight' | 'contrast' | 'raw';

interface FrameLighting {
  faceLuma: number;
  bgLuma: number;
  backlit: boolean;
}

export interface CameraLightStats {
  luma: number;
  bgLuma: number;
  backlit: boolean;
  gain: number;
  preset: CameraPreset;
  pushFps: number;
  statusLabel: 'CLEAR' | 'BACKLIT · SHADOW LIFT ON' | 'BACKLIT · USE FRONT LIGHT' | 'LOW LIGHT · USE FRONT LIGHT';
}

const TARGET_LUMA_AUTO = 116;
const TARGET_LUMA_LOWLIGHT = 132;
const EMA_TAU_MS = 3500;
const GAIN_STEP = 0.02;

interface ExtendedCapabilities extends MediaTrackCapabilities {
  exposureMode?: string[];
  whiteBalanceMode?: string[];
  focusMode?: string[];
}

interface ExtendedSettings extends MediaTrackSettings {
  exposureMode?: string;
  whiteBalanceMode?: string;
  focusMode?: string;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function analyzeFrameLighting(rgba: Uint8ClampedArray, width: number, height: number): FrameLighting {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    return { faceLuma: 0, bgLuma: 0, backlit: false };
  }
  const gridSize = 16;
  let faceSum = 0;
  let bgSum = 0;
  let faceCount = 0;
  let bgCount = 0;
  for (let row = 0; row < gridSize; row += 1) {
    const v = (row + 0.5) / gridSize;
    const y = Math.floor(v * height);
    for (let col = 0; col < gridSize; col += 1) {
      const u = (col + 0.5) / gridSize;
      const center = ((u - 0.5) / 0.18) ** 2 + ((v - 0.5) / 0.24) ** 2 <= 1;
      const surround = u < 0.22 || u > 0.78 || v < 0.20 || v > 0.80;
      if (!center && !surround) continue;
      const x = Math.floor(u * width);
      const i = (y * width + x) * 4;
      const luma = 0.2126 * rgba[i]! + 0.7152 * rgba[i + 1]! + 0.0722 * rgba[i + 2]!;
      if (center) {
        faceSum += luma;
        faceCount += 1;
      } else {
        bgSum += luma;
        bgCount += 1;
      }
    }
  }
  const faceLuma = faceSum / faceCount;
  const bgLuma = bgSum / bgCount;
  return {
    faceLuma, bgLuma,
    backlit: faceLuma < 112 && bgLuma >= 145 && bgLuma - faceLuma >= 44 && bgLuma >= faceLuma * 1.65,
  };
}

export async function tuneCameraTrack(
  track: MediaStreamTrack,
  preset: CameraPreset = 'auto',
  adjustExposure = true,
): Promise<void> {
  if (preset === 'raw') return;
  try {
    const caps = track.getCapabilities?.() as ExtendedCapabilities | undefined;
    if (!caps) return;
    const settings = (track.getSettings?.() ?? {}) as ExtendedSettings;
    const advanced: Record<string, unknown> = {};

    if (adjustExposure && caps.exposureMode?.includes('continuous') && settings.exposureMode !== 'continuous') {
      advanced.exposureMode = 'continuous';
    }
    if (adjustExposure && caps.whiteBalanceMode?.includes('continuous') && settings.whiteBalanceMode !== 'continuous') {
      advanced.whiteBalanceMode = 'continuous';
    }
    if (caps.focusMode?.includes('continuous') && settings.focusMode !== 'continuous') {
      advanced.focusMode = 'continuous';
    }

    if (Object.keys(advanced).length === 0) return;
    const capture = track.getConstraints?.() ?? {};
    await track.applyConstraints({ ...capture, advanced: [advanced as MediaTrackConstraintSet] });
  } catch {
    // Some V4L2/UVC drivers advertise controls but reject runtime writes. Keep software lift.
  }
}

export function previewCssFilter(preset: CameraPreset, luma: number, backlit = false, gain = 1): string {
  if (preset === 'raw') return 'none';
  if (backlit || luma < 85 || preset === 'lowlight') {
    const contrast = clamp(1 - 0.30 * (gain - 1), 0.6, 0.96);
    const brightness = 1 + 0.25 * (1 - contrast);
    return `contrast(${contrast.toFixed(2)}) brightness(${brightness.toFixed(2)})`;
  }
  if (preset === 'contrast') {
    return 'contrast(1.12)';
  }
  return 'none';
}

export class CameraOptimizer {
  private preset: CameraPreset;
  private gain = 1;
  private quantizedGain = 1;
  private lastMs: number | null = null;
  private lut = new Uint8ClampedArray(256);

  constructor(preset: CameraPreset = 'auto') {
    this.preset = preset;
    this.rebuildLut();
  }

  setPreset(preset: CameraPreset): void {
    this.preset = preset;
    if (preset === 'raw') {
      this.gain = 1;
      this.quantizedGain = 1;
      this.rebuildLut();
    }
  }

  getPreset(): CameraPreset {
    return this.preset;
  }

  updateGain(luma: number, nowMs: number, lighting?: Pick<FrameLighting, 'backlit'>): number {
    if (this.preset === 'raw') {
      this.lastMs = nowMs;
      this.gain = 1;
      this.quantizedGain = 1;
      return 1;
    }

    if (this.lastMs === null) {
      this.lastMs = nowMs;
      return this.quantizedGain;
    }

    const dtMs = Math.max(0, nowMs - this.lastMs);
    this.lastMs = nowMs;

    const targetLuma = this.preset === 'lowlight' ? TARGET_LUMA_LOWLIGHT : TARGET_LUMA_AUTO;
    const backlit = lighting?.backlit ?? false;
    const maxGain = backlit ? 2.35 : this.preset === 'lowlight' ? 2.15 : 1.85;
    const safeLuma = Math.max(18, luma);
    const desired = !backlit && luma >= targetLuma * 0.85
      ? 1
      : clamp((targetLuma + (backlit ? 18 : 0)) / safeLuma, 1, maxGain);

    const alpha = 1 - Math.exp(-dtMs / EMA_TAU_MS);
    this.gain += (desired - this.gain) * alpha;
    const snapped = Math.min(2.35, Math.round(this.gain / GAIN_STEP) * GAIN_STEP);
    if (Math.abs(snapped - this.quantizedGain) >= GAIN_STEP * 0.5) {
      this.quantizedGain = snapped;
      this.rebuildLut();
    }
    return this.quantizedGain;
  }

  private rebuildLut(): void {
    const gamma = 1 / this.quantizedGain;
    for (let v = 0; v < 256; v += 1) {
      const lifted = (v / 255) ** gamma;
      this.lut[v] = this.quantizedGain === 1 ? v : (lifted / (1 + 0.08 * lifted)) * 1.08 * 255;
    }
  }

  applyInPlace(rgba: Uint8ClampedArray): void {
    if (this.quantizedGain === 1) return;
    const lut = this.lut;
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = lut[rgba[i]!]!;
      rgba[i + 1] = lut[rgba[i + 1]!]!;
      rgba[i + 2] = lut[rgba[i + 2]!]!;
    }
  }
}
