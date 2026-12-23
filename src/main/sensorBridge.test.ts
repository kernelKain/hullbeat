import { describe, expect, it } from 'vitest';
import { ProcessingStatus, SmartSpectraErrorCode, type SmartSpectraOptions } from '@smartspectra/node-sdk';
import { computeEarFromLandmarks, adaptDecodedMetrics, createAdapterState } from './metricsAdapter';
import { SensorBridge, redactSecrets, type SdkLike } from './sensorBridge';
import type { BiometricFrame, SensorErrorEvent } from '../shared/contracts';

class FakeSdk implements SdkLike {
  readonly opts: SmartSpectraOptions;
  private listeners = new Map<string, (...args: unknown[]) => void>();
  started = false;
  stopped = false;
  destroyed = false;
  customInputCalled = false;
  sentFrames: Array<{ w: number; h: number; tsUs: number }> = [];

  constructor(opts: SmartSpectraOptions) {
    this.opts = opts;
  }

  useCustomInput(): this {
    this.customInputCalled = true;
    return this;
  }

  useCamera(): this {
    return this;
  }

  start(): void {
    this.started = true;
    this.emit('processingStatus', ProcessingStatus.kRunning);
  }

  async stopAsync(): Promise<void> {
    this.stopped = true;
  }

  async destroy(): Promise<void> {
    this.destroyed = true;
  }

  sendFrame(_buf: Uint8Array | Buffer, w: number, h: number, _stride: number, _fmt: number, tsUs: number): boolean {
    this.sentFrames.push({ w, h, tsUs });
    return true;
  }

  on(event: string, cb: (...args: unknown[]) => void): this {
    this.listeners.set(event, cb);
    return this;
  }

  emit(event: string, ...args: unknown[]): void {
    this.listeners.get(event)?.(...args);
  }
}

function makeFakeLandmarks(eyeOpenRatio: number) {
  const pts = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 }));
  // Left eye: [33, 160, 158, 133, 153, 144]
  pts[33] = { x: 0.2, y: 0.5 };
  pts[133] = { x: 0.4, y: 0.5 }; // horiz = 0.2
  pts[160] = { x: 0.26, y: 0.5 - eyeOpenRatio * 0.1 };
  pts[144] = { x: 0.26, y: 0.5 + eyeOpenRatio * 0.1 };
  pts[158] = { x: 0.34, y: 0.5 - eyeOpenRatio * 0.1 };
  pts[153] = { x: 0.34, y: 0.5 + eyeOpenRatio * 0.1 };
  // Right eye: [362, 385, 387, 263, 373, 380]
  pts[362] = { x: 0.6, y: 0.5 };
  pts[263] = { x: 0.8, y: 0.5 };
  pts[385] = { x: 0.66, y: 0.5 - eyeOpenRatio * 0.1 };
  pts[380] = { x: 0.66, y: 0.5 + eyeOpenRatio * 0.1 };
  pts[387] = { x: 0.74, y: 0.5 - eyeOpenRatio * 0.1 };
  pts[373] = { x: 0.74, y: 0.5 + eyeOpenRatio * 0.1 };
  return pts;
}

describe('metricsAdapter', () => {
  it('dates new chest trace samples without refreshing cached traces on validation-only frames', () => {
    const state = createAdapterState();
    expect(adaptDecodedMetrics(state, { breathing: { upperTrace: [{ value: 0.5 }] } }, 100).breathTraceMs).toBe(100);
    expect(adaptDecodedMetrics(state, null, 200).breathTraceMs).toBe(100);
    expect(adaptDecodedMetrics(state, { breathing: { upperTrace: [{ value: NaN }] } }, 300).breathTraceMs).toBe(100);
    expect(adaptDecodedMetrics(state, { breathing: { upperTrace: [{ value: 0.5 }] } }, 400).breathTraceMs).toBe(400);
  });

  it('computes EAR accurately for open vs closed eyes', () => {
    const openEar = computeEarFromLandmarks(makeFakeLandmarks(0.32));
    const closedEar = computeEarFromLandmarks(makeFakeLandmarks(0.08));
    expect(openEar).toBeCloseTo(0.32, 3);
    expect(closedEar).toBeCloseTo(0.08, 3);
    expect(computeEarFromLandmarks([])).toBeNull();
  });

  it('scrubs invalid values and caps trace length to 64', () => {
    const state = createAdapterState();
    const frame = adaptDecodedMetrics(
      state,
      {
        cardio: {
          pulseRate: [{ value: 74, confidence: 88, stable: true }],
          arterialPressureTrace: Array.from({ length: 100 }, (_, i) => ({ value: i })),
        },
        breathing: {
          rate: [{ value: Number.NaN, confidence: 12, stable: false }],
          upperTrace: [{ value: 0.2 }, { value: Number.POSITIVE_INFINITY }, { value: 0.4 }],
        },
        face: {
          talking: [{ detected: true }],
          blinking: [{ detected: false }],
          landmarks: [{ value: makeFakeLandmarks(0.3) }],
        },
      },
      1234,
    );

    expect(frame.pulseBpm).toBe(74);
    expect(frame.pulseConf).toBe(88);
    expect(frame.ppgTrace).toHaveLength(64);
    expect(frame.breathBpm).toBeNull();
    expect(frame.breathTrace).toEqual([0.2, 0.4]);
    expect(frame.isTalking).toBe(true);
    expect(frame.earScore).toBeCloseTo(0.3, 3);
  });

  it('distinguishes omitted measurements from explicitly invalid replacements', () => {
    const state = createAdapterState();
    adaptDecodedMetrics(state, { cardio: { pulseRate: [{ value: 70 }] }, breathing: { rate: [{ value: 12 }] } }, 0);
    expect(adaptDecodedMetrics(state, {}, 1)).toMatchObject({ pulseBpm: 70, breathBpm: 12 });
    expect(adaptDecodedMetrics(state, {
      cardio: { pulseRate: [{ value: NaN }] },
      breathing: { rate: [{ value: 400 }] },
    }, 2)).toMatchObject({ pulseBpm: null, breathBpm: null });
  });
});

describe('SensorBridge', () => {
  it('rejects startSession without camera consent', async () => {
    const bridge = new SensorBridge({
      apiKeyResolver: () => 'test-secret-key-12345',
      onFrame: () => {},
      onError: () => {},
    });
    const res = await bridge.startSession({
      cameraConsentGranted: false,
      enableTelemetry: false,
      consentedAtIso: '',
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('CONSENT_REQUIRED');
  });

  it('defaults enableTelemetry to false, enforces single-session mutex, and stops idempotently', async () => {
    let createdSdk: FakeSdk | null = null;
    const frames: BiometricFrame[] = [];
    const errors: SensorErrorEvent[] = [];

    const bridge = new SensorBridge({
      captureMode: 'custom_input',
      apiKeyResolver: () => 'test-secret-key-12345',
      sdkFactory: (opts) => {
        createdSdk = new FakeSdk(opts);
        return createdSdk;
      },
      metricsDecoder: () => ({
        cardio: { pulseRate: [{ value: 68, confidence: 79, stable: true }] },
        face: { talking: [{ detected: true }] },
      }),
      onFrame: (f) => frames.push(f),
      onError: (e) => errors.push(e),
    });

    const first = await bridge.startSession({
      cameraConsentGranted: true,
      enableTelemetry: false,
      consentedAtIso: '2026-12-22T12:00:00.000Z',
    });
    expect(first.ok).toBe(true);
    expect(createdSdk?.opts.enableTelemetry).toBe(false);
    expect(createdSdk?.customInputCalled).toBe(true);

    const dup = await bridge.startSession({
      cameraConsentGranted: true,
      enableTelemetry: false,
      consentedAtIso: '2026-12-22T12:00:01.000Z',
    });
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.code).toBe('ALREADY_RUNNING');

    const pushRes = bridge.pushFrame(new ArrayBuffer(4 * 4 * 4), 4, 4, 1000);
    expect(pushRes.ok).toBe(true);
    const pushMonotonic = bridge.pushFrame(new ArrayBuffer(4 * 4 * 4), 4, 4, 900);
    expect(pushMonotonic.ok).toBe(true);
    expect(createdSdk?.sentFrames[1]?.tsUs).toBe(1001);

    createdSdk?.emit('metrics', Buffer.from([1, 2, 3]));
    expect(frames).toHaveLength(1);
    expect(frames[0]?.pulseBpm).toBe(68);
    expect(frames[0]?.isTalking).toBe(true);

    createdSdk?.emit('error', SmartSpectraErrorCode.kAuthenticationFailed, 'Invalid key test-secret-key-12345', true);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.code).toBe('AUTH_FAILED');
    expect(errors[0]?.recoverable).toBe(false);
    expect(errors[0]?.message).not.toContain('test-secret-key-12345');

    await bridge.stopSession();
    await bridge.stopSession();
    expect(createdSdk?.stopped).toBe(true);
    expect(createdSdk?.destroyed).toBe(true);
  });

  it('redacts secret strings cleanly', () => {
    expect(redactSecrets('bad SMARTSPECTRA_API_KEY=abc123456', 'abc123456')).toBe(
      'bad SMARTSPECTRA_API_KEY=[REDACTED]',
    );
  });
});
