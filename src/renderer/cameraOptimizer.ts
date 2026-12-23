export type CameraPreset = 'auto' | 'lowlight' | 'contrast' | 'raw';

export interface CameraLightStats {
  luma: number;
  gain: number;
  preset: CameraPreset;
}

const TARGET_LUMA_AUTO = 116;
const TARGET_LUMA_LOWLIGHT = 132;
const EMA_TAU_MS = 3200;
const GAIN_STEP = 0.02;

interface RangeCap { min?: number; max?: number; step?: number }

interface ExtendedCapabilities extends MediaTrackCapabilities {
  exposureMode?: string[];
  whiteBalanceMode?: string[];
  focusMode?: string[];
  exposureCompensation?: RangeCap;
  brightness?: RangeCap;
  contrast?: RangeCap;
  sharpness?: RangeCap;
}

interface ExtendedSettings extends MediaTrackSettings {
  exposureMode?: string;
  whiteBalanceMode?: string;
  focusMode?: string;
  exposureCompensation?: number;
  brightness?: number;
  contrast?: number;
  sharpness?: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function snapToRange(value: number, range: RangeCap): number {
  const min = range.min ?? value;
  const max = range.max ?? value;
  const clamped = clamp(value, min, max);
  if (range.step && range.step > 0) {
    return clamp(min + Math.round((clamped - min) / range.step) * range.step, min, max);
  }
  return clamped;
}

export function sampleFaceRoiLuma(rgba: Uint8ClampedArray, width: number, height: number): number {
  if (width <= 0 || height <= 0) return 0;
  const gridSize = 8;
  let luma = 0;
  for (let row = 0; row < gridSize; row += 1) {
    const y = Math.floor((0.25 + (row + 0.5) / (2 * gridSize)) * height);
    for (let col = 0; col < gridSize; col += 1) {
      const x = Math.floor((0.25 + (col + 0.5) / (2 * gridSize)) * width);
      const i = (y * width + x) * 4;
      luma += 0.2126 * rgba[i]! + 0.7152 * rgba[i + 1]! + 0.0722 * rgba[i + 2]!;
    }
  }
  return luma / (gridSize * gridSize);
}

export async function tuneCameraTrack(
  track: MediaStreamTrack,
  luma: number,
  preset: CameraPreset = 'auto',
): Promise<void> {
  if (preset === 'raw') return;
  try {
    const caps = track.getCapabilities?.() as ExtendedCapabilities | undefined;
    if (!caps) return;
    const settings = (track.getSettings?.() ?? {}) as ExtendedSettings;
    const advanced: Record<string, unknown> = {};

    if (caps.exposureMode?.includes('continuous') && settings.exposureMode !== 'continuous') {
      advanced.exposureMode = 'continuous';
    }
    if (caps.whiteBalanceMode?.includes('continuous') && settings.whiteBalanceMode !== 'continuous') {
      advanced.whiteBalanceMode = 'continuous';
    }
    if (caps.focusMode?.includes('continuous') && settings.focusMode !== 'continuous') {
      advanced.focusMode = 'continuous';
    }

    const dim = luma < 78;
    const overexposed = luma > 205;

    if (caps.exposureCompensation && (dim || overexposed || preset === 'lowlight')) {
      const cur = typeof settings.exposureCompensation === 'number' ? settings.exposureCompensation : 0;
      const delta = overexposed ? -0.5 : (preset === 'lowlight' ? 1.5 : 1.0);
      const next = snapToRange(cur + delta, caps.exposureCompensation);
      if (Math.abs(next - cur) >= (caps.exposureCompensation.step ?? 0.1) * 0.5) {
        advanced.exposureCompensation = next;
      }
    }

    if (caps.brightness && (dim || preset === 'lowlight')) {
      const min = caps.brightness.min ?? 0;
      const max = caps.brightness.max ?? 100;
      const span = max - min;
      const cur = typeof settings.brightness === 'number' ? settings.brightness : min + span * 0.5;
      const target = min + span * (preset === 'lowlight' ? 0.68 : 0.6);
      if (cur < target - span * 0.04) {
        advanced.brightness = snapToRange(target, caps.brightness);
      }
    }

    if (caps.contrast) {
      const min = caps.contrast.min ?? 0;
      const max = caps.contrast.max ?? 100;
      const span = max - min;
      const cur = typeof settings.contrast === 'number' ? settings.contrast : min + span * 0.5;
      const target = min + span * (preset === 'contrast' ? 0.66 : 0.58);
      if (Math.abs(cur - target) > span * 0.04) {
        advanced.contrast = snapToRange(target, caps.contrast);
      }
    }

    if (caps.sharpness) {
      const min = caps.sharpness.min ?? 0;
      const max = caps.sharpness.max ?? 10;
      const span = max - min;
      const cur = typeof settings.sharpness === 'number' ? settings.sharpness : min + span * 0.3;
      const target = min + span * 0.5;
      if (cur < target - span * 0.08) {
        advanced.sharpness = snapToRange(target, caps.sharpness);
      }
    }

    if (Object.keys(advanced).length === 0) return;
    await track.applyConstraints({ advanced: [advanced as MediaTrackConstraintSet] });
  } catch {
    // Some V4L2/UVC drivers advertise controls but reject runtime writes. Keep software lift.
  }
}

export function previewCssFilter(preset: CameraPreset, luma: number): string {
  if (preset === 'raw') return 'none';
  if (preset === 'lowlight') {
    const b = clamp(1.38 - luma / 420, 1.08, 1.38);
    return `brightness(${b.toFixed(2)}) contrast(1.12) saturate(1.06)`;
  }
  if (preset === 'contrast') {
    const b = luma < 75 ? 1.16 : 1.04;
    return `brightness(${b.toFixed(2)}) contrast(1.22) saturate(1.10)`;
  }
  // 'auto': subtle balanced boost for dim webcams, crisp mild contrast in normal light
  const b = luma < 65 ? 1.24 : luma < 92 ? 1.12 : 1.02;
  const c = luma < 65 ? 1.10 : 1.08;
  return `brightness(${b.toFixed(2)}) contrast(${c.toFixed(2)}) saturate(1.05)`;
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

  currentGain(): number {
    return this.quantizedGain;
  }

  updateGain(luma: number, nowMs: number): number {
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

    const dtMs = Math.max(0, Math.min(1000, nowMs - this.lastMs));
    this.lastMs = nowMs;

    const targetLuma = this.preset === 'lowlight' ? TARGET_LUMA_LOWLIGHT : TARGET_LUMA_AUTO;
    const maxGain = this.preset === 'lowlight' ? 2.15 : 1.85;
    const safeLuma = Math.max(18, luma);
    const desired = luma >= targetLuma * 0.85
      ? 1
      : clamp(targetLuma / safeLuma, 1, maxGain);

    const alpha = 1 - Math.exp(-dtMs / EMA_TAU_MS);
    this.gain += (desired - this.gain) * alpha;
    const snapped = Math.round(this.gain / GAIN_STEP) * GAIN_STEP;
    if (Math.abs(snapped - this.quantizedGain) >= GAIN_STEP * 0.5) {
      this.quantizedGain = snapped;
      this.rebuildLut();
    }
    return this.quantizedGain;
  }

  private rebuildLut(): void {
    const g = this.quantizedGain;
    const contrast = this.preset === 'contrast' ? 1.12 : (this.preset === 'raw' ? 1 : 1.04);
    for (let v = 0; v < 256; v += 1) {
      if (g <= 1.01 && contrast === 1) {
        this.lut[v] = v;
        continue;
      }
      // Linear lift with smooth highlight shoulder above 205 so rPPG skin highlights never clip to 255.
      const lifted = v * g;
      const shoulder = lifted <= 205
        ? lifted
        : 205 + 47 * (1 - Math.exp(-(lifted - 205) / 85));
      const centered = (shoulder - 128) * contrast + 128;
      this.lut[v] = clamp(Math.round(centered), 0, 252);
    }
  }

  applyInPlace(rgba: Uint8ClampedArray): void {
    if (this.quantizedGain <= 1.01 && this.preset !== 'contrast') return;
    const lut = this.lut;
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = lut[rgba[i]!]!;
      rgba[i + 1] = lut[rgba[i + 1]!]!;
      rgba[i + 2] = lut[rgba[i + 2]!]!;
    }
  }
}
