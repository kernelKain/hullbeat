import { describe, expect, it } from 'vitest';
import type { SensorErrorCode } from '../shared/contracts';
import { classifyCameraError, createApprovedConsent, describeSensorError } from './consentHelpers';

const cases: [SensorErrorCode, RegExp][] = [
  ['MISSING_API_KEY', /SMARTSPECTRA_API_KEY/],
  ['AUTH_FAILED', /\.env/],
  ['QUOTA_EXCEEDED', /offline/i],
  ['CAMERA_BUSY', /\/dev\/video0/],
  ['CAMERA_UNAVAILABLE', /permissions/i],
  ['CONSENT_REQUIRED', /checkbox/i],
  ['ALREADY_RUNNING', /end/i],
  ['SDK_INIT_FAILED', /npm run dev/],
  ['SDK_RUNTIME_ERROR', /restart/i],
  ['SENSOR_STALE', /framing/i],
  ['INVALID_PAYLOAD', /restart/i],
  ['STORAGE_ERROR', /disk space/i],
];

describe('consentHelpers', () => {
  it.each([
    new DOMException('Unable to access video device', 'NotReadableError'),
    new Error('Device or resource busy'),
    'The camera is already in use',
  ])('classifies %s as a busy camera', (error) => {
    expect(classifyCameraError(error)).toBe('CAMERA_BUSY');
  });

  it.each([
    new DOMException('', 'NotFoundError'),
    new DOMException('Camera seems busy but permission was denied', 'NotAllowedError'),
    new Error('Permission denied'),
    undefined,
  ])('classifies %s as an unavailable camera', (error) => {
    expect(classifyCameraError(error)).toBe('CAMERA_UNAVAILABLE');
  });

  it.each(cases)('provides actionable and safe guidance for %s', (code, action) => {
    const guidance = describeSensorError(code, 'untrusted detail');
    expect(guidance.title.trim()).not.toBe('');
    expect(guidance.detail.trim()).not.toBe('');
    expect(guidance.action).toMatch(action);
    expect(Object.values(guidance).join(' ')).not.toContain('untrusted detail');
  });

  it('maps low frame rate SDK_RUNTIME_ERROR to actionable lighting/FPS guidance without echoing raw text', () => {
    const guidance = describeSensorError(
      'SDK_RUNTIME_ERROR',
      'SmartSpectra stopped because the frame rate stayed too low to measure reliably.',
    );
    expect(guidance.title).toMatch(/frame rate/i);
    expect(guidance.detail).toMatch(/25 FPS/i);
    expect(guidance.action).toMatch(/front light/i);
    expect(Object.values(guidance).join(' ')).not.toContain('measure reliably');
  });

  it('preserves the specific browser preview guidance', () => {
    const message = 'Desktop Electron bridge unavailable in browser preview — launch via npm run dev or use Offline Fixture Console.';
    expect(describeSensorError('SDK_INIT_FAILED', message).detail).toBe(message);
  });

  it('approves the camera explicitly and leaves telemetry off by default', () => {
    expect(createApprovedConsent()).toMatchObject({ cameraConsentGranted: true, enableTelemetry: false });
    expect(createApprovedConsent(false, '2026-12-23T00:00:00.000Z')).toEqual({
      cameraConsentGranted: true, enableTelemetry: false, consentedAtIso: '2026-12-23T00:00:00.000Z',
    });
  });

  it('honors telemetry opt-in and converts timestamps to an ISO UTC value', () => {
    expect(createApprovedConsent(true, '2026-12-23T02:00:00+02:00')).toEqual({
      cameraConsentGranted: true, enableTelemetry: true, consentedAtIso: '2026-12-23T00:00:00.000Z',
    });
  });

  it('falls back to the current time when the provided timestamp is invalid', () => {
    const before = Date.now();
    const consent = createApprovedConsent(false, 'not a timestamp');
    const timestamp = Date.parse(consent.consentedAtIso);
    expect(timestamp).toBeGreaterThanOrEqual(before);
    expect(timestamp).toBeLessThanOrEqual(Date.now());
  });

  it("maps sustained low FPS, camera stream ended, and network runtime errors to specific guidance without echoing raw text", () => {
    const lowFps = describeSensorError("SDK_RUNTIME_ERROR", "Sustained low FPS (18.2)");
    expect(lowFps.title).toMatch(/frame rate/i);
    expect(Object.values(lowFps).join(" ")).not.toContain("18.2");

    const camEnded = describeSensorError("SDK_RUNTIME_ERROR", "Camera stream ended. /dev/video0 raw");
    expect(camEnded.title).toMatch(/camera/i);
    expect(Object.values(camEnded).join(" ")).not.toContain("raw");

    const netErr = describeSensorError("SDK_RUNTIME_ERROR", "Network connection timeout api.presage");
    expect(netErr.title).toMatch(/network|service/i);
    expect(Object.values(netErr).join(" ")).not.toContain("api.presage");
  });
});
