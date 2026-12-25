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
  it('retains the measured eye range for immediate replay without storing camera samples', () => {
    const earThresholds = { close: 0.234, open: 0.255 };
    expect(createFastRediveBaseline(68, frame(100), earThresholds)).toEqual({
      restingBpm: 68, breathBpm: 14, earThresholds,
    });
  });
  it('requires fresh face evidence for fast launch and uses gameplay confidence for coaching', () => {
    expect(getFastRediveDecision(2500, frame(100, { faceDetected: false }))).toBe('RECALIBRATE');
    const monitor = new DiveOpticalMonitor();
    for (const t of [0, 500, 1000]) monitor.observe(frame(t, { pulseConf: 35 }), false);
    expect(summarizeDiveOpticalFeedback(monitor.counts).needsRecalibration).toBe(true);
  });
  it('does not coach a brief chest hint on an otherwise successful dive', () => {
    const monitor = new DiveOpticalMonitor();
    monitor.observe(frame(0, { opticalCode: 7 }), false);
    monitor.observe(frame(500), false);
    monitor.observe(frame(1000), false);
    expect(monitor.counts.highConfPulseSamples).toBe(3);
    expect(summarizeDiveOpticalFeedback(monitor.counts)).toEqual({ needsRecalibration: false, tips: [] });
  });

  it('offers distinct tips for repeated chest, multiple-face, and lighting hints', () => {
    const result = summarizeDiveOpticalFeedback({
      chestHintCount: 18, multiFaceHintCount: 9, lowLightFrames: 25,
      livePulseSamples: 0, highConfPulseSamples: 0, lowFpsHints: 0,
    });
    expect(result.needsRecalibration).toBe(true);
    expect(result.tips.join(' ')).toMatch(/upper chest.*only one face.*face a light/i);
  });

  it('counts sustained hints rather than SDK callback bursts and accepts only usable pulse samples', () => {
    const monitor = new DiveOpticalMonitor();
    for (let t = 0; t < 500; t += 5) monitor.observe(frame(t, { opticalCode: 7, pulseStable: false }), true);
    monitor.observe(frame(500, { opticalCode: 2, pulseConf: 9 }), false);
    monitor.observe(frame(1000, { opticalCode: 5, pulseBpm: null }), false);
    monitor.observe(frame(1500), false);
    expect(monitor.counts).toEqual({
      chestHintCount: 1, multiFaceHintCount: 1, lowLightFrames: 2,
      livePulseSamples: 2, highConfPulseSamples: 1, lowFpsHints: 0,
    });
  });

  it('recognizes a low-confidence live pulse and offers practical coaching', () => {
    const monitor = new DiveOpticalMonitor();
    monitor.observe(frame(0, { pulseConf: 22, pulseStable: false, pulseBpm: 72 }), false);
    const tips = summarizeDiveOpticalFeedback(monitor.counts).tips.join(' ');
    expect(tips).toMatch(/low confidence.*hold still/i);
    expect(tips).not.toMatch(/no stable pulse was recorded|ring light/i);
    expect(monitor.counts.livePulseSamples).toBeGreaterThan(0);
  });

  it.each([
    { opticalCode: 11, lowFpsHints: 3, expectedTip: /camera frame rate.*<25 FPS/i, excluded: /hold still/i },
    { opticalCode: 0, lowFpsHints: 0, expectedTip: /front lighting.*hold still/i, excluded: /<25 FPS/i },
  ])('explains zero signal with $lowFpsHints low-FPS hints', ({ opticalCode, lowFpsHints, expectedTip, excluded }) => {
    const monitor = new DiveOpticalMonitor();
    for (let ms = 0; ms < 1500; ms += 500) monitor.observe(frame(ms, { opticalCode, pulseConf: 0, pulseStable: false }), false);
    const coaching = summarizeDiveOpticalFeedback(monitor.counts);
    expect(coaching.needsRecalibration).toBe(true);
    expect(coaching.tips.join(' ')).toMatch(expectedTip);
    expect(coaching.tips.join(' ')).not.toMatch(excluded);
    expect(monitor.counts).toMatchObject({ livePulseSamples: 0, lowFpsHints });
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
