import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  CameraSelection,
  FrameTransform,
  MetricType,
  PixelFormat,
  SmartSpectraErrorCode,
  SmartSpectraLogLevel,
  SmartSpectraSDK,
  type SmartSpectraErrorCodeValue,
  type SmartSpectraOptions,
} from '@smartspectra/node-sdk';
import { decodeMetrics } from '@smartspectra/node-sdk/messages';
import {
  SENSOR_STALE_MS,
  isValidConsentConfig,
  type BiometricFrame,
  type IpcResult,
  type SensorErrorCode,
  type SensorErrorEvent,
  type SessionStartInfo,
} from '../shared/contracts';
import {
  adaptDecodedMetrics,
  createAdapterState,
  type AdapterState,
  type RawDecodedMetrics,
} from './metricsAdapter';

export const HULLBEAT_REQUESTED_METRICS: readonly number[] = Object.freeze([
  MetricType.PULSE_RATE,
  MetricType.ARTERIAL_PRESSURE_TRACE,
  MetricType.CHEST_BREATHING,
  MetricType.BREATHING_RATE,
  MetricType.FACE_LANDMARKS,
  MetricType.BLINKING,
  MetricType.TALKING,
]);

export const HULLBEAT_PULSE_ACOUSTIC_METRICS: readonly number[] = Object.freeze([
  MetricType.PULSE_RATE,
  MetricType.ARTERIAL_PRESSURE_TRACE,
  MetricType.FACE_LANDMARKS,
  MetricType.BLINKING,
  MetricType.TALKING,
]);

export interface SdkLike {
  start(): void;
  stopAsync(): Promise<void>;
  destroy(): Promise<void>;
  useCustomInput(frameTransform?: 0 | 1 | 2 | 3 | 4 | 5): unknown;
  useCamera(
    selection: typeof CameraSelection.default,
    options?: { width?: number; height?: number; fps?: number },
  ): unknown;
  sendFrame(
    buffer: Uint8Array | Buffer,
    width: number,
    height: number,
    stride: number,
    pixelFormat: 0 | 1 | 2 | 3 | 4 | 5 | 6,
    timestampUs: number,
  ): boolean;
  on(event: 'processingStatus', cb: (status: number) => void): unknown;
  on(event: 'validationStatus', cb: (code: number, tsUs: number, hint: string) => void): unknown;
  on(event: 'metrics', cb: (buf: Buffer, tsUs: number) => void): unknown;
  on(event: 'error', cb: (code: SmartSpectraErrorCodeValue, msg: string, retryable: boolean) => void): unknown;
}

export interface SensorBridgeOptions {
  captureMode?: 'custom_input' | 'sdk_camera';
  metricProfile?: 'full' | 'pulse_acoustic';
  staleTimeoutMs?: number;
  startupGraceMs?: number;
  apiKeyResolver?: () => string | null;
  sdkFactory?: (opts: SmartSpectraOptions) => SdkLike;
  metricsDecoder?: (buf: Buffer) => RawDecodedMetrics;
  nowMs?: () => number;
  epochUs?: () => number;
  onStatus?: (status: number) => void;
  onFrame: (frame: BiometricFrame) => void;
  onError: (err: SensorErrorEvent) => void;
}

function readApiKeyFromDotEnv(cwd: string): string | null {
  const envPath = path.join(cwd, '.env');
  if (!fs.existsSync(envPath)) return null;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^SMARTSPECTRA_API_KEY\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    let val = (match[1] ?? '').trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1).trim();
    }
    if (val && val !== 'your_smartspectra_api_key_here') {
      return val;
    }
  }
  return null;
}

export function resolveSmartSpectraApiKey(): string | null {
  const fromEnv = process.env.SMARTSPECTRA_API_KEY?.trim();
  if (fromEnv && fromEnv !== 'your_smartspectra_api_key_here') {
    return fromEnv;
  }
  try {
    return readApiKeyFromDotEnv(process.cwd());
  } catch {
    return null;
  }
}

export function redactSecrets(input: string, secret?: string | null): string {
  let out = input.replace(/SMARTSPECTRA_API_KEY\s*=\s*\S+/g, 'SMARTSPECTRA_API_KEY=[REDACTED]');
  if (secret && secret.length >= 6) {
    out = out.split(secret).join('[REDACTED]');
  }
  return out;
}

export function mapSdkErrorCode(code: number): SensorErrorCode {
  switch (code) {
    case SmartSpectraErrorCode.kAuthenticationFailed:
    case SmartSpectraErrorCode.kMetricNotAuthorized:
      return 'AUTH_FAILED';
    case SmartSpectraErrorCode.kCreditExhausted:
      return 'QUOTA_EXCEEDED';
    case SmartSpectraErrorCode.kInputUnavailable:
      return 'CAMERA_UNAVAILABLE';
    case SmartSpectraErrorCode.kConfigurationFailed:
      return 'SDK_INIT_FAILED';
    default:
      return 'SDK_RUNTIME_ERROR';
  }
}

export class SensorBridge {
  private readonly captureMode: 'custom_input' | 'sdk_camera';
  private readonly metricProfile: 'full' | 'pulse_acoustic';
  private readonly staleTimeoutMs: number;
  private readonly startupGraceMs: number;
  private readonly apiKeyResolver: () => string | null;
  private readonly sdkFactory: (opts: SmartSpectraOptions) => SdkLike;
  private readonly metricsDecoder: (buf: Buffer) => RawDecodedMetrics;
  private readonly nowMs: () => number;
  private readonly epochUs: () => number;
  private readonly onStatus?: (status: number) => void;
  private readonly onFrame: (frame: BiometricFrame) => void;
  private readonly onError: (err: SensorErrorEvent) => void;

  private sdk: SdkLike | null = null;
  private state: 'idle' | 'starting' | 'running' | 'stopping' = 'idle';
  private stopPromise: Promise<void> | null = null;
  private adapterState: AdapterState = createAdapterState();
  private activeSecret: string | null = null;
  private startedMonoMs = 0;
  private hasReceivedFrame = false;
  private lastMetricMonoMs = 0;
  private lastSentTsUs = 0;
  private tsShiftUs = 0;
  private sessionReadyEpochUs = 0;
  private acceptedAnyFrame = false;
  private consecutiveSendFailures = 0;
  private droppedFrames = 0;
  private staleNotified = false;
  private staleTimer: NodeJS.Timeout | null = null;

  constructor(options: SensorBridgeOptions) {
    this.captureMode = options.captureMode ?? 'custom_input';
    this.metricProfile = options.metricProfile ?? 'full';
    this.staleTimeoutMs = options.staleTimeoutMs ?? SENSOR_STALE_MS;
    this.startupGraceMs = options.startupGraceMs ?? 30000;
    this.apiKeyResolver = options.apiKeyResolver ?? resolveSmartSpectraApiKey;
    this.sdkFactory =
      options.sdkFactory ?? ((opts) => new SmartSpectraSDK(opts) as unknown as SdkLike);
    this.metricsDecoder =
      options.metricsDecoder ?? ((buf) => decodeMetrics(buf) as unknown as RawDecodedMetrics);
    this.nowMs = options.nowMs ?? (() => Math.round(performance.now()));
    this.epochUs = options.epochUs ?? (() => Date.now() * 1000);
    this.onStatus = options.onStatus;
    this.onFrame = options.onFrame;
    this.onError = options.onError;
  }

  get isActive(): boolean {
    return this.state === 'running' && this.sdk !== null;
  }

  async startSession(cfg: unknown): Promise<IpcResult<SessionStartInfo>> {
    if (!isValidConsentConfig(cfg) || !cfg.cameraConsentGranted) {
      return {
        ok: false,
        code: 'CONSENT_REQUIRED',
        message: 'Explicit camera consent is required before starting a sensor session.',
      };
    }

    if (this.state !== 'idle') {
      return {
        ok: false,
        code: 'ALREADY_RUNNING',
        message: 'A SmartSpectra sensor session is already active or transitioning.',
      };
    }

    const apiKey = this.apiKeyResolver();
    if (!apiKey) {
      return {
        ok: false,
        code: 'MISSING_API_KEY',
        message:
          'SMARTSPECTRA_API_KEY is missing. Set it in your shell or local .env file before starting a dive.',
      };
    }

    const enableTelemetry = cfg.enableTelemetry === true ? true : false;
    this.state = 'starting';
    this.activeSecret = apiKey;
    this.adapterState = createAdapterState();
    this.startedMonoMs = this.nowMs();
    this.hasReceivedFrame = false;
    this.lastMetricMonoMs = this.startedMonoMs;
    this.lastSentTsUs = 0;
    this.tsShiftUs = 0;
    this.sessionReadyEpochUs = 0;
    this.acceptedAnyFrame = false;
    this.consecutiveSendFailures = 0;
    this.droppedFrames = 0;
    this.staleNotified = false;

    const sessionId = crypto.randomUUID();
    let sdk: SdkLike;

    try {
      sdk = this.sdkFactory({
        apiKey,
        requestedMetrics: [...(this.metricProfile === 'pulse_acoustic' ? HULLBEAT_PULSE_ACOUSTIC_METRICS : HULLBEAT_REQUESTED_METRICS)],
        enableTelemetry,
        logLevel: SmartSpectraLogLevel.kWarning,
      });
    } catch (err) {
      this.state = 'idle';
      this.activeSecret = null;
      return {
        ok: false,
        code: 'SDK_INIT_FAILED',
        message: redactSecrets(
          err instanceof Error ? err.message : 'Failed to initialize SmartSpectra SDK.',
          apiKey,
        ),
      };
    }

    this.sdk = sdk;

    sdk.on('processingStatus', (status: number) => {
      if (this.sdk !== sdk) return;
      this.onStatus?.(status);
    });

    sdk.on('validationStatus', (code: number, _tsUs: number, hint: string) => {
      if (this.sdk !== sdk) return;
      this.adapterState.opticalCode = code;
      this.adapterState.opticalHint = redactSecrets(hint ?? '', this.activeSecret);
      // Give framing guidance before the first measurement, but never replay
      // cached readings or reset the missing-metrics watchdog on status alone.
      if (!this.hasReceivedFrame) this.onFrame(adaptDecodedMetrics(this.adapterState, null, this.nowMs()));
    });

    sdk.on('metrics', (buf: Buffer) => {
      if (this.sdk !== sdk) return;
      const monoMs = this.nowMs();
      try {
        const decoded = this.metricsDecoder(buf);
        const frame = adaptDecodedMetrics(this.adapterState, decoded, monoMs);
        this.hasReceivedFrame = true;
        this.lastMetricMonoMs = monoMs;
        this.staleNotified = false;
        this.onFrame(frame);
      } catch (err) {
        this.onError({
          code: 'SDK_RUNTIME_ERROR',
          message: redactSecrets(
            err instanceof Error ? err.message : 'Failed to decode SmartSpectra metrics packet.',
            this.activeSecret,
          ),
          monoMs,
          recoverable: true,
        });
      }
    });

    sdk.on('error', (code: SmartSpectraErrorCodeValue, message: string, retryable: boolean) => {
      if (this.sdk !== sdk) return;
      const mapped = mapSdkErrorCode(code);
      const baseMessage = code === SmartSpectraErrorCode.kSustainedLowFrameRate
        ? `Camera frame rate below 25 FPS (${message || 'sustained low frame rate'}).`
        : (message || `SmartSpectra SDK error (code ${code}).`);
      const safeMessage = redactSecrets(baseMessage, this.activeSecret);
      const monoMs = this.nowMs();
      const fatal = mapped === 'AUTH_FAILED' || mapped === 'QUOTA_EXCEEDED';
      const recoverable = !fatal && Boolean(retryable);

      this.onError({
        code: mapped,
        message: safeMessage,
        monoMs,
        recoverable,
      });
      if (!recoverable) {
        void this.stopSession();
      }
    });

    try {
      if (this.captureMode === 'custom_input') {
        sdk.useCustomInput(FrameTransform.kNone);
      } else {
        sdk.useCamera(CameraSelection.default, { width: 640, height: 480, fps: 30 });
      }
      sdk.start();
    } catch (err) {
      const rawCode =
        typeof err === 'object' && err !== null && 'code' in err
          ? Number((err as { code?: unknown }).code)
          : SmartSpectraErrorCode.kConfigurationFailed;
      const mapped = mapSdkErrorCode(rawCode);
      const safeMessage = redactSecrets(
        err instanceof Error ? err.message : 'SmartSpectra SDK failed to start.',
        apiKey,
      );
      await this.stopSession();
      return { ok: false, code: mapped, message: safeMessage };
    }

    this.sessionReadyEpochUs = this.epochUs();
    this.state = 'running';
    this.startStaleWatchdog();
    return {
      ok: true,
      data: { sessionId, enableTelemetry, captureMode: this.captureMode },
    };
  }

  pushFrame(rgbaBuf: ArrayBuffer | ArrayBufferView, w: number, h: number, tsUs: number): IpcResult<void> {
    if (this.state !== 'running' || !this.sdk) {
      return { ok: false, code: 'SDK_RUNTIME_ERROR', message: 'Sensor session is not running.' };
    }
    if (this.captureMode !== 'custom_input') {
      return {
        ok: false,
        code: 'INVALID_PAYLOAD',
        message: 'pushFrame is only valid in custom_input capture mode.',
      };
    }
    if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0) {
      return { ok: false, code: 'INVALID_PAYLOAD', message: 'Invalid frame dimensions.' };
    }
    const expectedBytes = w * h * 4;
    const view =
      rgbaBuf instanceof ArrayBuffer
        ? new Uint8Array(rgbaBuf)
        : ArrayBuffer.isView(rgbaBuf)
          ? new Uint8Array(rgbaBuf.buffer, rgbaBuf.byteOffset, rgbaBuf.byteLength)
          : null;
    if (!view || view.byteLength !== expectedBytes) {
      return {
        ok: false,
        code: 'INVALID_PAYLOAD',
        message: `Expected ${expectedBytes} RGBA bytes, received ${view?.byteLength ?? 0}.`,
      };
    }

    const isEpochUs = Number.isFinite(tsUs) && tsUs > 1_000_000_000_000_000;
    if (!this.acceptedAnyFrame && isEpochUs) {
      const nowEpoch = this.epochUs();
      if (tsUs < this.sessionReadyEpochUs - 200_000 || nowEpoch - tsUs > 1_000_000) {
        return { ok: true, data: undefined };
      }
    }

    let adjustedTsUs = Number.isFinite(tsUs) ? Math.floor(tsUs) + this.tsShiftUs : this.lastSentTsUs + 1;
    if (this.acceptedAnyFrame && adjustedTsUs - this.lastSentTsUs > 1_500_000) {
      const gap = adjustedTsUs - this.lastSentTsUs;
      this.tsShiftUs -= gap - 33_333;
      adjustedTsUs = this.lastSentTsUs + 33_333;
    }
    const monotonicTsUs = adjustedTsUs > this.lastSentTsUs ? adjustedTsUs : this.lastSentTsUs + 1;

    try {
      this.sdk.sendFrame(Buffer.from(view.buffer, view.byteOffset, view.byteLength), w, h, w * 4, PixelFormat.kRGBA, monotonicTsUs);
      this.lastSentTsUs = monotonicTsUs;
      this.acceptedAnyFrame = true;
      this.consecutiveSendFailures = 0;
      return { ok: true, data: undefined };
    } catch (err) {
      const rawCode = typeof err === 'object' && err !== null && 'code' in err
        ? Number((err as { code?: unknown }).code)
        : null;
      const isRetryable = typeof err === 'object' && err !== null && 'retryable' in err
        ? Boolean((err as { retryable?: unknown }).retryable)
        : false;
      const transient = isRetryable
        || rawCode === SmartSpectraErrorCode.kNonMonotonicTimestamp
        || rawCode === SmartSpectraErrorCode.kTimestampGap
        || rawCode === SmartSpectraErrorCode.kFrameConversionFailed;
      const safeMessage = redactSecrets(
        err instanceof Error ? err.message : 'sendFrame failed.',
        this.activeSecret,
      );
      this.consecutiveSendFailures += 1;
      if (transient && this.consecutiveSendFailures < 15) {
        this.droppedFrames += 1;
        if (this.droppedFrames === 1 || this.droppedFrames % 30 === 0) {
          console.warn(`[HULLBEAT FRAME DROP] count=${this.droppedFrames} code=${rawCode ?? '-'}: ${safeMessage}`);
        }
        return { ok: true, data: undefined };
      }
      return {
        ok: false,
        code: 'SDK_RUNTIME_ERROR',
        message: safeMessage,
      };
    }
  }

  async stopSession(): Promise<IpcResult<void>> {
    if (this.stopPromise) {
      await this.stopPromise;
      return { ok: true, data: undefined };
    }
    if (this.state === 'idle' && !this.sdk) {
      return { ok: true, data: undefined };
    }

    this.state = 'stopping';
    this.clearStaleWatchdog();

    const instance = this.sdk;
    this.sdk = null;

    this.stopPromise = (async () => {
      if (instance) {
        try {
          await instance.stopAsync();
        } catch {
          // Best-effort drain before destroy
        }
        try {
          await instance.destroy();
        } catch {
          // Idempotent teardown
        }
      }
      this.state = 'idle';
      this.activeSecret = null;
      this.stopPromise = null;
    })();

    await this.stopPromise;
    return { ok: true, data: undefined };
  }

  private startStaleWatchdog(): void {
    this.clearStaleWatchdog();
    const intervalMs = Math.max(250, Math.min(1000, Math.floor(this.staleTimeoutMs / 3)));
    this.staleTimer = setInterval(() => {
      if (this.state !== 'running') return;
      const now = this.nowMs();
      if (!this.hasReceivedFrame && now - this.startedMonoMs < this.startupGraceMs) {
        return;
      }
      const elapsed = now - this.lastMetricMonoMs;
      if (elapsed > this.staleTimeoutMs && !this.staleNotified) {
        this.staleNotified = true;
        this.onError({
          code: 'SENSOR_STALE',
          message: `No biometric frames received for ${(elapsed / 1000).toFixed(1)}s. Check camera lighting or connection.`,
          monoMs: now,
          recoverable: true,
        });
      }
    }, intervalMs);
    this.staleTimer.unref?.();
  }

  private clearStaleWatchdog(): void {
    if (this.staleTimer) {
      clearInterval(this.staleTimer);
      this.staleTimer = null;
    }
  }
}
