import { describe, expect, it, vi } from 'vitest';
import {
  analyzeFrameLighting,
  CameraOptimizer,
  previewCssFilter,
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

function centerLitRgba(center: number, edge: number): Uint8ClampedArray {
  const frame = solidRgba(64, 48, edge, edge, edge);
  for (let y = 12; y < 36; y += 1) {
    for (let x = 20; x < 44; x += 1) {
      frame.set([center, center, center, 255], (y * 64 + x) * 4);
    }
  }
  return frame;
}

describe('CameraOptimizer', () => {
  it('keeps capture size and cadence constraints when enabling autofocus', async () => {
    const applyConstraints = vi.fn();
    const capture = { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { min: 25, ideal: 30 } };
    await tuneCameraTrack({
      getConstraints: () => capture, getCapabilities: () => ({ focusMode: ['continuous'] }), applyConstraints,
    } as unknown as MediaStreamTrack);
    expect(applyConstraints).toHaveBeenCalledWith({ ...capture, advanced: [{ focusMode: 'continuous' }] });
  });
  it('computes center ROI luma and lifts dark frames via slow rPPG-safe EMA without per-frame jitter', () => {
    const opt = new CameraOptimizer('auto');
    const dark = solidRgba(64, 48, 35, 35, 35);
    expect(analyzeFrameLighting(dark, 64, 48).faceLuma).toBeCloseTo(35, 1);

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
    for (let t = 0; t <= 5000; t += 500) expect(opt.updateGain(125, t)).toBe(1);

    const bright = solidRgba(16, 16, 230, 235, 228);
    opt.applyInPlace(bright);
    expect(bright[0]).toBe(230);

    const low = new CameraOptimizer('lowlight');
    for (let t = 0; t <= 8000; t += 500) low.updateGain(30, t);
    const specular = solidRgba(8, 8, 220, 220, 220);
    low.applyInPlace(specular);
    expect(specular[0]!).toBeLessThan(255);
  });

  it('requests supported continuous camera modes without writing hardware image levels', async () => {
    const applyConstraints = vi.fn(async () => {});
    const track = {
      getCapabilities: () => ({
        exposureMode: ['manual', 'continuous'],
        whiteBalanceMode: ['manual', 'continuous'],
        focusMode: ['manual'],
        exposureCompensation: { min: -2, max: 2, step: 0.5 },
        brightness: { min: -64, max: 64, step: 1 },
        contrast: { min: 0, max: 100, step: 1 },
        sharpness: { min: 0, max: 10, step: 1 },
      }),
      getSettings: () => ({
        exposureMode: 'manual',
        whiteBalanceMode: 'manual',
        exposureCompensation: 0,
        brightness: 0,
        contrast: 50,
        sharpness: 3,
      }),
      applyConstraints,
    } as unknown as MediaStreamTrack;

    await tuneCameraTrack(track, 'lowlight');
    expect(applyConstraints).toHaveBeenCalledTimes(1);
    const arg = (applyConstraints.mock.calls as unknown[][])[0]![0] as { advanced: Record<string, unknown>[] };
    expect(arg.advanced[0]).toEqual({
      exposureMode: 'continuous',
      whiteBalanceMode: 'continuous',
    });
  });

  it('distinguishes a backlit face from an evenly dark or evenly bright frame', () => {
    const analysis = analyzeFrameLighting(centerLitRgba(36, 238), 64, 48);
    expect(analysis.backlit).toBe(true);
    expect(analysis.faceLuma).toBeLessThan(55);
    expect(analysis.bgLuma).toBeGreaterThan(200);
    expect(analyzeFrameLighting(centerLitRgba(36, 46), 64, 48).backlit).toBe(false);
    expect(analyzeFrameLighting(centerLitRgba(195, 238), 64, 48).backlit).toBe(false);
  });

  it('lifts backlit shadows while preserving bright highlight detail and alpha', () => {
    const opt = new CameraOptimizer('auto');
    const lighting = { backlit: true, bgLuma: 235 };
    opt.updateGain(38, 0, lighting);
    opt.updateGain(38, 5000, lighting);
    const rgba = new Uint8ClampedArray([32, 32, 32, 100, 240, 240, 240, 255, 252, 252, 252, 255]);
    opt.applyInPlace(rgba);
    expect(rgba[0]).toBeGreaterThan(68);
    expect(rgba[3]).toBe(100);
    expect(rgba[4]).toBeLessThanOrEqual(248);
    expect(rgba[8]).toBeGreaterThan(rgba[4]!);

    opt.setPreset('raw');
    const original = new Uint8ClampedArray([32, 32, 32, 100, 240, 240, 240, 255]);
    const unprocessed = original.slice();
    opt.applyInPlace(unprocessed);
    expect(unprocessed).toEqual(original);
  });

  it('produces rPPG-friendly CSS preview filters for every camera preset', () => {
    const presets: CameraPreset[] = ['auto', 'lowlight', 'contrast', 'raw'];
    expect(previewCssFilter('raw', 40)).toBe('none');
    expect(previewCssFilter('lowlight', 40)).toContain('brightness(');
    expect(previewCssFilter('contrast', 120)).toContain('contrast(');
    for (const preset of presets) expect(typeof previewCssFilter(preset, 80)).toBe('string');
  });

  it('avoids contrast boosting a backlit preview even in the contrast preset', () => {
    const contrast = previewCssFilter('contrast', 38, true, 2).match(/contrast\(([\d.]+)\)/);
    expect(Number(contrast?.[1])).toBeLessThan(1);
    expect(previewCssFilter('raw', 38, true, 2)).toBe('none');
  });
});
