import { describe, expect, it } from 'vitest';
import {
  BREATH_BPM_RANGE,
  DEFAULT_CONSENT_CONFIG,
  MAX_TRACE_SAMPLES,
  PULSE_BPM_RANGE,
  capTraceSamples,
  clampConfidence,
  isValidConsentConfig,
  sanitizeFiniteNumber,
} from './contracts';

describe('shared contracts', () => {
  it('defaults camera consent and SDK telemetry to OFF', () => {
    expect(DEFAULT_CONSENT_CONFIG.cameraConsentGranted).toBe(false);
    expect(DEFAULT_CONSENT_CONFIG.enableTelemetry).toBe(false);
  });

  it('validates ConsentConfig shape', () => {
    expect(
      isValidConsentConfig({
        cameraConsentGranted: true,
        enableTelemetry: false,
        consentedAtIso: '2026-12-22T12:00:00.000Z',
      }),
    ).toBe(true);
    expect(isValidConsentConfig(null)).toBe(false);
    expect(isValidConsentConfig({ cameraConsentGranted: true })).toBe(false);
  });

  it('scrubs NaN, Infinity, and out-of-range biometric numbers to null', () => {
    expect(sanitizeFiniteNumber(72, PULSE_BPM_RANGE.min, PULSE_BPM_RANGE.max)).toBe(72);
    expect(sanitizeFiniteNumber(Number.NaN, PULSE_BPM_RANGE.min, PULSE_BPM_RANGE.max)).toBeNull();
    expect(sanitizeFiniteNumber(Number.POSITIVE_INFINITY, PULSE_BPM_RANGE.min, PULSE_BPM_RANGE.max)).toBeNull();
    expect(sanitizeFiniteNumber(-10, PULSE_BPM_RANGE.min, PULSE_BPM_RANGE.max)).toBeNull();
    expect(sanitizeFiniteNumber(400, PULSE_BPM_RANGE.min, PULSE_BPM_RANGE.max)).toBeNull();
    expect(sanitizeFiniteNumber(14, BREATH_BPM_RANGE.min, BREATH_BPM_RANGE.max)).toBe(14);
  });

  it('clamps confidence into [0, 100]', () => {
    expect(clampConfidence(-5)).toBe(0);
    expect(clampConfidence(142)).toBe(100);
    expect(clampConfidence(Number.NaN)).toBe(0);
    expect(clampConfidence(67.5)).toBe(67.5);
  });

  it('caps trace arrays to MAX_TRACE_SAMPLES and drops non-finite samples', () => {
    const flood = Array.from({ length: 5000 }, (_, i) => i);
    const capped = capTraceSamples(flood);
    expect(capped).toHaveLength(MAX_TRACE_SAMPLES);
    expect(capped[0]).toBe(5000 - MAX_TRACE_SAMPLES);
    expect(capped[capped.length - 1]).toBe(4999);

    expect(capTraceSamples([1, Number.NaN, 2, Number.POSITIVE_INFINITY, 3])).toEqual([1, 2, 3]);
  });
});
