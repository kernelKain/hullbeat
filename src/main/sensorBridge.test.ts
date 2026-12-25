import { describe, expect, it, vi } from 'vitest';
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
  it('uses fresh native blink data when landmarks stall instead of replaying an old open eye', () => {
    const state = createAdapterState();
    adaptDecodedMetrics(state, { face: { landmarks: [{ value: makeFakeLandmarks(0.3) }] } }, 0);
    const next = adaptDecodedMetrics(state, { face: { blinking: [{ detected: true }] } }, 250);
    expect(next).toMatchObject({ earScore: null, eyeMs: 250, isBlinking: true });
  });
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

  it('preserves the original gesture times when only other metrics refresh', () => {
    const state = createAdapterState();
    adaptDecodedMetrics(state, { face: { talking: [{ detected: true }], blinking: [{ detected: true }] } }, 100);
    expect(adaptDecodedMetrics(state, {}, 400)).toMatchObject({ talkingMs: 100, eyeMs: 100 });
  });

  it('expires eyes after 500ms, breath after 6s, and pulse after 10s without updates (B5)', () => {
    const state = createAdapterState();
    adaptDecodedMetrics(state, {
      cardio: { pulseRate: [{ value: 72, confidence: 85, stable: true }] },
      breathing: { rate: [{ value: 14, confidence: 80, stable: true }] },
      face: { landmarks: [{ value: makeFakeLandmarks(0.3) }], blinking: [{ detected: true }], talking: [{ detected: true }] },
    }, 1_000);
    expect(adaptDecodedMetrics(state, {}, 1_500)).toMatchObject({ earScore: expect.any(Number), isBlinking: true, isTalking: true, breathBpm: 14, pulseBpm: 72, faceDetected: true });
    expect(adaptDecodedMetrics(state, {}, 1_501)).toMatchObject({ earScore: null, isBlinking: false, isTalking: false, breathBpm: 14, pulseBpm: 72, faceDetected: false });
    expect(adaptDecodedMetrics(state, {}, 7_001)).toMatchObject({ breathBpm: null, breathConf: 0, pulseBpm: 72 });
    expect(adaptDecodedMetrics(state, {}, 11_001)).toMatchObject({ pulseBpm: null, pulseConf: 0 });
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
  it('does not let validation callbacks mask missing metrics or leak across sessions', async () => {
    vi.useFakeTimers();
    const devices: FakeSdk[] = [];
    const frames: BiometricFrame[] = [];
    const errors: SensorErrorEvent[] = [];
    const bridge = new SensorBridge({
      nowMs: () => Date.now(), apiKeyResolver: () => 'fixture',
      sdkFactory: opts => {
        const sdk = new FakeSdk(opts);
        devices.push(sdk);
        return sdk;
      },
      metricsDecoder: () => ({ face: { talking: [{ detected: true }] } }),
      onFrame: frame => frames.push(frame), onError: error => errors.push(error),
    });
    const consent = { cameraConsentGranted: true, enableTelemetry: false, consentedAtIso: new Date().toISOString() };
    try {
      await bridge.startSession(consent);
      const first = devices[0]!;
      first.emit('metrics', Buffer.alloc(0));
      for (let i = 0; i < 5; i++) {
        vi.advanceTimersByTime(1000);
        first.emit('validationStatus', 7, 0, 'Adjust framing');
      }
      expect(errors.map(e => e.code)).toEqual(['SENSOR_STALE']);
      expect(frames).toHaveLength(1);
      first.emit('metrics', Buffer.alloc(0));
      expect(frames.at(-1)?.opticalCode).toBe(7);
      await bridge.stopSession();
      await bridge.startSession(consent);
      first.emit('metrics', Buffer.alloc(0));
      first.emit('error', SmartSpectraErrorCode.kAuthenticationFailed, 'old', false);
      expect(frames).toHaveLength(2);
      expect(bridge.isActive).toBe(true);
    } finally {
      await bridge.stopSession();
      vi.useRealTimers();
    }
  });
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

  it("drops stale pre-start frames queued before sdk.start() completes so no startup timestamp gap hits sendFrame", async () => {
    let createdSdk: FakeSdk | null = null;
    let epochUs = 1_700_000_000_000_000;
    const bridge = new SensorBridge({
      captureMode: "custom_input",
      apiKeyResolver: () => "test-secret-key-12345",
      epochUs: () => epochUs,
      sdkFactory: (opts) => {
        createdSdk = new FakeSdk(opts);
        const origStart = createdSdk.start.bind(createdSdk);
        createdSdk.start = () => {
          epochUs += 1_500_000; // simulate 1.5s synchronous C++ startup block
          origStart();
        };
        return createdSdk;
      },
      onFrame: () => {},
      onError: () => {},
    });

    const startRes = await bridge.startSession({
      cameraConsentGranted: true,
      enableTelemetry: false,
      consentedAtIso: "2026-12-24T12:00:00.000Z",
    });
    expect(startRes.ok).toBe(true);

    // Pre-start queued frames from 1.4s earlier should be silently dropped (ok: true) rather than pushed to SDK
    const stale1 = bridge.pushFrame(new ArrayBuffer(4 * 4 * 4), 4, 4, epochUs - 1_400_000);
    const stale2 = bridge.pushFrame(new ArrayBuffer(4 * 4 * 4), 4, 4, epochUs - 1_366_667);
    expect(stale1.ok).toBe(true);
    expect(stale2.ok).toBe(true);
    expect(createdSdk?.sentFrames).toHaveLength(0);

    // Fresh post-start frames pass straight through
    const fresh1 = bridge.pushFrame(new ArrayBuffer(4 * 4 * 4), 4, 4, epochUs + 33_333);
    const fresh2 = bridge.pushFrame(new ArrayBuffer(4 * 4 * 4), 4, 4, epochUs + 66_666);
    expect(fresh1.ok).toBe(true);
    expect(fresh2.ok).toBe(true);
    expect(createdSdk?.sentFrames).toHaveLength(2);

    await bridge.stopSession();
  });

  it("drops transient/retryable sendFrame errors without killing the session, and only fails on fatal or sustained errors", async () => {
    let createdSdk: FakeSdk | null = null;
    let mode: "transient" | "ok" | "fatal" = "transient";
    const bridge = new SensorBridge({
      captureMode: "custom_input",
      apiKeyResolver: () => "test-secret-key-12345",
      sdkFactory: (opts) => {
        createdSdk = new FakeSdk(opts);
        createdSdk.sendFrame = (_buf, w, h, _stride, _fmt, tsUs) => {
          if (mode === "transient") {
            throw Object.assign(new Error("timestamp gap"), {
              code: SmartSpectraErrorCode.kTimestampGap,
              retryable: true,
            });
          }
          if (mode === "fatal") {
            throw Object.assign(new Error("session destroyed"), {
              code: SmartSpectraErrorCode.kProcessingFailed,
              retryable: false,
            });
          }
          createdSdk!.sentFrames.push({ w, h, tsUs });
          return true;
        };
        return createdSdk;
      },
      onFrame: () => {},
      onError: () => {},
    });

    await bridge.startSession({
      cameraConsentGranted: true,
      enableTelemetry: false,
      consentedAtIso: "2026-12-24T12:00:00.000Z",
    });

    // A transient gap or non-monotonic error should NOT reject the session
    const drop1 = bridge.pushFrame(new ArrayBuffer(4 * 4 * 4), 4, 4, Date.now() * 1000);
    expect(drop1.ok).toBe(true);

    // Recovery works cleanly
    mode = "ok";
    const ok1 = bridge.pushFrame(new ArrayBuffer(4 * 4 * 4), 4, 4, Date.now() * 1000 + 33_333);
    expect(ok1.ok).toBe(true);
    expect(createdSdk?.sentFrames).toHaveLength(1);

    // Non-retryable native failure still fails cleanly
    mode = "fatal";
    const fail = bridge.pushFrame(new ArrayBuffer(4 * 4 * 4), 4, 4, Date.now() * 1000 + 66_666);
    expect(fail.ok).toBe(false);
    if (!fail.ok) expect(fail.code).toBe("SDK_RUNTIME_ERROR");

    await bridge.stopSession();
  });

  it("normalizes kSustainedLowFrameRate errors to mention below 25 FPS and reports isActive only while running", async () => {
    let createdSdk: FakeSdk | null = null;
    const errors: SensorErrorEvent[] = [];
    let isActiveDuringStart = false;
    const bridge = new SensorBridge({
      captureMode: "custom_input",
      apiKeyResolver: () => "test-secret-key-12345",
      sdkFactory: (opts) => {
        createdSdk = new FakeSdk(opts);
        const origStart = createdSdk.start.bind(createdSdk);
        createdSdk.start = () => {
          isActiveDuringStart = bridge.isActive;
          origStart();
        };
        return createdSdk;
      },
      onFrame: () => {},
      onError: (e) => errors.push(e),
    });

    expect(bridge.isActive).toBe(false);
    await bridge.startSession({
      cameraConsentGranted: true,
      enableTelemetry: false,
      consentedAtIso: "2026-12-24T12:00:00.000Z",
    });
    expect(isActiveDuringStart).toBe(false);
    expect(bridge.isActive).toBe(true);

    createdSdk?.emit("error", SmartSpectraErrorCode.kSustainedLowFrameRate, "Sustained low FPS", false);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.code).toBe("SDK_RUNTIME_ERROR");
    expect(errors[0]?.recoverable).toBe(false);
    expect(errors[0]?.message).toMatch(/below 25 FPS/i);

    await bridge.stopSession();
    expect(bridge.isActive).toBe(false);
  });

  it("rebases single-frame stalls over 1.5s without altering normal 20-30 FPS spacing", async () => {
    let createdSdk: FakeSdk | null = null;
    const base = 1_700_000_000_000_000;
    let epochUs = base;
    const bridge = new SensorBridge({
      captureMode: "custom_input",
      apiKeyResolver: () => "test-secret-key-12345",
      epochUs: () => epochUs,
      sdkFactory: (opts) => {
        createdSdk = new FakeSdk(opts);
        return createdSdk;
      },
      onFrame: () => {},
      onError: () => {},
    });

    await bridge.startSession({
      cameraConsentGranted: true,
      enableTelemetry: false,
      consentedAtIso: "2026-12-24T12:00:00.000Z",
    });

    // Normal 20 FPS (50ms) spacing passes through unchanged
    bridge.pushFrame(new ArrayBuffer(4 * 4 * 4), 4, 4, base);
    epochUs = base + 50_000;
    bridge.pushFrame(new ArrayBuffer(4 * 4 * 4), 4, 4, base + 50_000);
    expect(createdSdk?.sentFrames[1]!.tsUs - createdSdk?.sentFrames[0]!.tsUs).toBe(50_000);

    // A 3.2s freeze gap gets rebased to 33.3ms so SmartSpectra AddFrameInternal never deadlocks
    epochUs = base + 3_250_000;
    bridge.pushFrame(new ArrayBuffer(4 * 4 * 4), 4, 4, base + 3_250_000);
    epochUs = base + 3_283_333;
    bridge.pushFrame(new ArrayBuffer(4 * 4 * 4), 4, 4, base + 3_283_333);
    expect(createdSdk?.sentFrames[2]!.tsUs - createdSdk?.sentFrames[1]!.tsUs).toBe(33_333);
    expect(createdSdk?.sentFrames[3]!.tsUs - createdSdk?.sentFrames[2]!.tsUs).toBe(33_333);

    await bridge.stopSession();
  });
});
