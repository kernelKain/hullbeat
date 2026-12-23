import { describe, expect, it } from 'vitest';
import type { BiometricFrame } from '../shared/contracts';
import {
  createFastRediveBaseline,
  DiveOpticalMonitor,
  getFastRediveDecision,
  summarizeDiveOpticalFeedback,
} from './fastRedive';

function frame(monoMs: number, overrides: Partial<BiometricFrame> = {}): BiometricFrame {
  return {
    seq: monoMs, monoMs, pulseBpm: 76, pulseConf: 92, pulseStable: true, ppgTrace: [],
    breathBpm: 14, breathConf: 87, breathStable: true, breathTrace: [],
    isTalking: false, isBlinking: false, earScore: 0.25, opticalCode: 0, opticalHint: '', sensorMode: 'IDLE',
    ...overrides,
  };
}

describe('post-dive optical coaching', () => {
  it('does not coach a brief chest hint on an otherwise successful dive', () => {
    expect(summarizeDiveOpticalFeedback({
      chestHintCount: 1, multiFaceHintCount: 0, lowLightFrames: 0, validPulseSamples: 120,
    })).toEqual({ needsRecalibration: false, tips: [] });
  });

  it('offers distinct tips for repeated chest, multiple-face, and lighting hints', () => {
    const result = summarizeDiveOpticalFeedback({
      chestHintCount: 18, multiFaceHintCount: 9, lowLightFrames: 25, validPulseSamples: 0,
    });
    expect(result.needsRecalibration).toBe(true);
    expect(result.tips.join(' ')).toMatch(/upper chest.*only one face.*face a light/i);
  });

  it('counts sustained hints rather than SDK callback bursts and accepts only usable pulse samples', () => {
    const monitor = new DiveOpticalMonitor();
    for (let t = 0; t < 500; t += 5) monitor.observe(frame(t, { opticalCode: 7, pulseStable: false }), true);
    monitor.observe(frame(500, { opticalCode: 2 }), false);
    monitor.observe(frame(1000, { opticalCode: 5 }), false);
    monitor.observe(frame(1500), false);
    expect(monitor.counts).toEqual({ chestHintCount: 1, multiFaceHintCount: 1, lowLightFrames: 2, validPulseSamples: 1 });
  });
});

describe('fast re-dive', () => {
  it('caches only calibrated values, not a frame or an unreliable breathing reading', () => {
    expect(createFastRediveBaseline(null, frame(100))).toBeNull();
    expect(createFastRediveBaseline(111, frame(100))).toBeNull();
    expect(createFastRediveBaseline(68, frame(100))).toEqual({ restingBpm: 68, breathBpm: 14 });
    expect(createFastRediveBaseline(68, frame(100, { breathConf: 20 }))).toEqual({ restingBpm: 68, breathBpm: null });
  });

  it('never launches early and falls back if framing is unusable or no new frame arrived', () => {
    expect(getFastRediveDecision(2499, frame(100))).toBe('WAIT');
    expect(getFastRediveDecision(2500, frame(100))).toBe('LAUNCH');
    expect(getFastRediveDecision(2500, frame(100, { opticalCode: 7 }))).toBe('LAUNCH');
    expect(getFastRediveDecision(2500, frame(100, { opticalCode: 2 }))).toBe('RECALIBRATE');
    expect(getFastRediveDecision(2500, null)).toBe('RECALIBRATE');
  });
});
