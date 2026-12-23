import { describe, expect, it, vi } from 'vitest';
import {
  CameraOptimizer,
  previewCssFilter,
  sampleFaceRoiLuma,
  tuneCameraTrack,
  type CameraPreset,
} from './cameraOptimizer';

function solidRgba(w: number, h: number, r: number, g: number, b: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = r; out[i + 1] = g; out[i + 2] = b; out[i + 3] = 255;
  }
  return out;
}

describe('CameraOptimizer', () => {
  it('computes center ROI luma and lifts dark frames via slow rPPG-safe EMA without per-frame jitter', () => {
    const opt = new CameraOptimizer('auto');
    const dark = solidRgba(64, 48, 35, 35, 35);
    expect(sampleFaceRoiLuma(dark, 64, 48)).toBeCloseTo(35, 1);

    const g0 = opt.updateGain(35, 0);
    const g1 = opt.updateGain(35, 100);
    let g2 = g1;
    for (let ms = 600; ms <= 6000; ms += 500) g2 = opt.updateGain(35, ms);
    expect(g0).toBe(1);
    expect(g1 - g0).toBeLessThan(0.08);
    expect(g2).toBeGreaterThan(1.35);

    const frame = solidRgba(16, 16, 40, 44, 38);
    opt.applyInPlace(frame);
    expect(frame[1]!).toBeGreaterThan(55);
    expect(frame[1]!).toBeLessThan(245);
  });

  it('leaves well-lit frames untouched and protects forehead highlights from clipping', () => {
    const opt = new CameraOptimizer('auto');
    for (let t = 0; t <= 5000; t += 500) opt.updateGain(125, t);
    expect(opt.currentGain()).toBeCloseTo(1.0, 2);

    const bright = solidRgba(16, 16, 230, 235, 228);
    opt.applyInPlace(bright);
    expect(bright[0]).toBe(230);

    const low = new CameraOptimizer('lowlight');
    for (let t = 0; t <= 8000; t += 500) low.updateGain(30, t);
    const specular = solidRgba(8, 8, 220, 220, 220);
    low.applyInPlace(specular);
    expect(specular[0]!).toBeLessThan(255);
  });

  it('applies hardware V4L2/MediaTrack constraints safely within driver capabilities', async () => {
    const applyConstraints = vi.fn(async () => {});
    const track = {
      getCapabilities: () => ({
        exposureMode: ['manual', 'continuous'],
        whiteBalanceMode: ['manual', 'continuous'],
        exposureCompensation: { min: -2, max: 2, step: 0.5 },
        contrast: { min: 0, max: 100, step: 1 },
        sharpness: { min: 0, max: 10, step: 1 },
      }),
      getSettings: () => ({
        exposureMode: 'manual',
        whiteBalanceMode: 'manual',
        exposureCompensation: 0,
        contrast: 50,
        sharpness: 3,
      }),
      applyConstraints,
    } as unknown as MediaStreamTrack;

    await tuneCameraTrack(track, 42, 'auto');
    expect(applyConstraints).toHaveBeenCalledTimes(1);
    const arg = (applyConstraints.mock.calls as unknown[][])[0]![0] as { advanced: Record<string, unknown>[] };
    expect(arg.advanced[0]).toMatchObject({
      exposureMode: 'continuous',
      whiteBalanceMode: 'continuous',
      exposureCompensation: 1,
      contrast: 58,
      sharpness: 5,
    });
  });

  it('produces rPPG-friendly CSS preview filters for every camera preset', () => {
    const presets: CameraPreset[] = ['auto', 'lowlight', 'contrast', 'raw'];
    expect(previewCssFilter('raw', 40)).toBe('none');
    expect(previewCssFilter('lowlight', 40)).toContain('brightness(');
    expect(previewCssFilter('contrast', 120)).toContain('contrast(');
    for (const preset of presets) expect(typeof previewCssFilter(preset, 80)).toBe('string');
  });
});
