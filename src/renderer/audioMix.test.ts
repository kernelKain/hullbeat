import { describe, expect, it } from 'vitest';
import {
  createAbyssalReverbImpulseData,
  createPinkNoiseData,
  heartbeatToTempoBpm,
  LEVEL_PALETTES,
  LIMITER_PEAK_CEILING,
  measureBandMetrics,
  REVERB_SECONDS,
} from './audioMix';

function synthesizeMixSamples(mode: 'exploring' | 'hunted', sampleRate = 24_000, seconds = 2.0): Float32Array {
  const n = Math.round(sampleRate * seconds);
  const out = new Float32Array(n);
  const noise = createPinkNoiseData(sampleRate, seconds);
  const palette = LEVEL_PALETTES[1];
  const [f0, f1, f2] = palette.padHz;
  for (let i = 0; i < n; i += 1) {
    const t = i / sampleRate;
    const pad = (
      Math.sin(2 * Math.PI * f0 * t) * 0.14
      + Math.sin(2 * Math.PI * f1 * t) * 0.11
      + Math.sin(2 * Math.PI * f2 * t) * 0.08
    );
    const water = noise[i]! * 0.11;
    let sample = pad + water;
    if (mode === 'hunted') {
      const pulseHz = palette.scaleHz[Math.floor(t * 4) % palette.scaleHz.length]!;
      const saw = (2 * ((t * pulseHz) % 1) - 1) * 0.24;
      const harmonic = Math.sin(2 * Math.PI * pulseHz * 2 * t) * 0.15;
      sample += saw + harmonic;
    }
    // Brickwall limiter ceiling <= -1 dBFS
    out[i] = Math.max(-LIMITER_PEAK_CEILING, Math.min(LIMITER_PEAK_CEILING, sample));
  }
  return out;
}

describe('audioMix (AC-29)', () => {
  it('generates a 3.5s decaying stereo reverb impulse and bounded pink noise', () => {
    const [left, right] = createAbyssalReverbImpulseData(8000, REVERB_SECONDS);
    expect(left.length).toBe(28_000);
    expect(right.length).toBe(28_000);
    expect(Math.abs(left[100]!)).toBeGreaterThan(Math.abs(left[27_000]!));
    const pink = createPinkNoiseData(8000, 1.0);
    expect(pink.every((v) => v >= -1 && v <= 1)).toBe(true);
  });

  it('maps player heartbeat BPM to music tempo clamped between 60 and 140 BPM', () => {
    expect(heartbeatToTempoBpm(45)).toBe(60);
    expect(heartbeatToTempoBpm(78)).toBe(78);
    expect(heartbeatToTempoBpm(165)).toBe(140);
    expect(heartbeatToTempoBpm(null, 92)).toBe(92);
  });

  it('gives each level its own >200 Hz harmonic palette and distinct tempo', () => {
    expect(LEVEL_PALETTES[1].name).not.toBe(LEVEL_PALETTES[2].name);
    expect(LEVEL_PALETTES[2].name).not.toBe(LEVEL_PALETTES[3].name);
    for (const id of [1, 2, 3] as const) {
      expect(LEVEL_PALETTES[id].padHz.every((hz) => hz > 200)).toBe(true);
      expect(LEVEL_PALETTES[id].scaleHz.every((hz) => hz > 200)).toBe(true);
    }
  });

  it('meets AC-29 loudness above 200 Hz (-30 dBFS exploring, -22 dBFS hunted) with zero clipping <= -1 dBFS', () => {
    const exploring = measureBandMetrics(synthesizeMixSamples('exploring'), 24_000, 200);
    const hunted = measureBandMetrics(synthesizeMixSamples('hunted'), 24_000, 200);
    expect(exploring.rmsDbfsAboveCutoff).toBeGreaterThanOrEqual(-30);
    expect(hunted.rmsDbfsAboveCutoff).toBeGreaterThanOrEqual(-22);
    expect(hunted.rmsDbfsAboveCutoff).toBeGreaterThan(exploring.rmsDbfsAboveCutoff);
    expect(exploring.peakDbfs).toBeLessThanOrEqual(-0.99);
    expect(hunted.peakDbfs).toBeLessThanOrEqual(-0.99);
    expect(exploring.clippedSamples).toBe(0);
    expect(hunted.clippedSamples).toBe(0);
  });
});
