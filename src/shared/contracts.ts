export type AppSessionState =
  | 'CONSENT_REQUIRED'
  | 'EQUALIZING'
  | 'ACTIVE_DIVE'
  | 'DEBRIEF'
  | 'SENSOR_ERROR';

export type SensorMode =
  | 'IDLE'
  | 'WARMING_UP'
  | 'FULL_TELEMETRY'
  | 'PULSE_ACOUSTIC_DEGRADED';

export type PredatorState = 'PATROL' | 'INVESTIGATE_ECHO' | 'HUNT' | 'RETREAT';

export type ShutterState = 'EYES_OPEN' | 'SHUTTER_ARMED' | 'PING_FIRED' | 'COOLDOWN';

export type SilentRunningGrade = 'S' | 'A' | 'B' | 'C' | 'BREACH';
export type ComposureGrade = Exclude<SilentRunningGrade, 'BREACH'>;

export type DiveOutcome = 'EXTRACTED' | 'HULL_BREACH' | 'O2_DEPLETED' | 'ABORTED';

export const DIVE_EVENT_TYPES = ['PING', 'DECOY_WHISPER', 'DEGRADED', 'CLOSE_CALL', 'BREACH', 'CHECKPOINT', 'SILENT_GATE'] as const;
export type DiveEventType = typeof DIVE_EVENT_TYPES[number];

export type SensorErrorCode =
  | 'CONSENT_REQUIRED'
  | 'ALREADY_RUNNING'
  | 'MISSING_API_KEY'
  | 'AUTH_FAILED'
  | 'QUOTA_EXCEEDED'
  | 'CAMERA_BUSY'
  | 'CAMERA_UNAVAILABLE'
  | 'SDK_INIT_FAILED'
  | 'SDK_RUNTIME_ERROR'
  | 'SENSOR_STALE'
  | 'INVALID_PAYLOAD'
  | 'STORAGE_ERROR';

export interface ConsentConfig {
  cameraConsentGranted: boolean;
  enableTelemetry: boolean;
  consentedAtIso: string;
}

export const DEFAULT_CONSENT_CONFIG: Readonly<ConsentConfig> = Object.freeze({
  cameraConsentGranted: false,
  enableTelemetry: false,
  consentedAtIso: '',
});

export interface BiometricFrame {
  seq: number;
  monoMs: number;
  pulseBpm: number | null;
  pulseMs?: number | null;
  pulseConf: number;
  pulseStable: boolean;
  ppgTrace: number[];
  breathBpm: number | null;
  breathConf: number;
  breathStable: boolean;
  breathTrace: number[];
  breathTraceMs?: number | null;
  talkingMs?: number | null;
  eyeMs?: number | null;
  isTalking: boolean;
  isBlinking: boolean;
  earScore: number | null;
  faceDetected?: boolean;
  opticalCode: number;
  opticalHint: string;
  sensorMode: SensorMode;
}

export interface SensorErrorEvent {
  code: SensorErrorCode;
  message: string;
  monoMs: number;
  recoverable: boolean;
}

export type IpcResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: SensorErrorCode; message: string };

export interface SessionStartInfo {
  sessionId: string;
  enableTelemetry: boolean;
  captureMode: 'custom_input' | 'sdk_camera';
}

export interface ExportDiveResult {
  diveId: string;
  jsonPath: string;
  pngPath: string;
  savedCount: number;
}

export interface DiveTrackPoint {
  t: number;
  x: number;
  y: number;
  z?: number;
  ringR: number;
  predatorDist: number;
}

export interface DiveBioSample {
  t: number;
  bpm: number | null;
  breathStd: number | null;
  mode: SensorMode;
}

export interface DiveEvent {
  t: number;
  type: DiveEventType;
  x: number;
  y: number;
}

export type DifficultyId = 'casual' | 'tryhard' | 'no_mercy' | 'skill_issue' | 'touch_grass';

export interface DiveSessionLog {
  levelId?: 1 | 2 | 3;
  difficulty?: DifficultyId;
  assisted?: boolean;
  synthetic?: boolean;
  gateSignals?: Record<'EYES' | 'VOICE' | 'BREATH' | 'PULSE', number>;
  unranked?: boolean;
  dontLookClears?: number;
  dontLookStrikes?: number;
  flinchCount?: number;
  schemaVersion: '1.0';
  startedAtIso: string;
  durationSec: number;
  restingBpm: number | null;
  peakDeltaBpm: number;
  silentRunningGrade: SilentRunningGrade;
  outcome: DiveOutcome;
  sectorReached: 1 | 2 | 3;
  track: DiveTrackPoint[];
  bioSeries: DiveBioSample[];
  events: DiveEvent[];
  composure?: {
    grade: ComposureGrade;
    calmSeconds: number;
    silentGates: number;
    voiceCaches: number;
    deepEchoPings: number;
    deadSilentUses: number;
  };
}

export interface PreloadAPI {
  startSession(cfg: ConsentConfig): Promise<IpcResult<SessionStartInfo>>;
  stopSession(): Promise<IpcResult<void>>;
  pushFrame(rgbaBuf: ArrayBuffer, w: number, h: number, tsUs: number): Promise<IpcResult<void>>;
  onBiometricFrame(cb: (frame: BiometricFrame) => void): () => void;
  onSensorError(cb: (err: SensorErrorEvent) => void): () => void;
  exportDive(json: DiveSessionLog, pngDataUrl: string): Promise<IpcResult<ExportDiveResult>>;
  listLocalLogCount(): Promise<IpcResult<number>>;
  deleteAllLocalLogs(): Promise<IpcResult<number>>;
  holdCameraFrameRate?(cameraLabel: string): Promise<boolean>;
  readAudioAsset?(asset: string): Promise<ArrayBuffer | null>;
}

/** window.postMessage tag and IPC channel used to hand a camera frame port to the main process. */
export const FRAME_PORT_CHANNEL = 'hullbeat:frame-port';

export const IPC_CHANNELS = {
  START_SESSION: 'hullbeat:start-session',
  STOP_SESSION: 'hullbeat:stop-session',
  PUSH_FRAME: 'hullbeat:push-frame',
  BIOMETRIC_FRAME: 'hullbeat:biometric-frame',
  SENSOR_ERROR: 'hullbeat:sensor-error',
  EXPORT_DIVE: 'hullbeat:export-dive',
  LIST_LOCAL_LOG_COUNT: 'hullbeat:list-local-log-count',
  DELETE_ALL_LOCAL_LOGS: 'hullbeat:delete-all-local-logs',
  READ_AUDIO_ASSET: 'hullbeat:read-audio-asset',
  HOLD_CAMERA_FRAME_RATE: 'hullbeat:hold-camera-frame-rate',
} as const;

export const MAX_TRACE_SAMPLES = 64;
export const MAX_EXPORT_PNG_BYTES = 5 * 1024 * 1024;
export const MAX_EXPORT_JSON_BYTES = 250 * 1024;
export const SENSOR_STALE_MS = 3000;
export const DEGRADED_HYSTERESIS_MS = 3000;
export const PULSE_BPM_RANGE = { min: 35, max: 180 } as const;
export const BREATH_BPM_RANGE = { min: 3, max: 50 } as const;

export function sanitizeFiniteNumber(
  value: unknown,
  min: number,
  max: number,
): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }
  if (value < min || value > max) {
    return null;
  }
  return value;
}

export function clampConfidence(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(100, value));
}

export function capTraceSamples(
  samples: readonly number[],
  maxLen: number = MAX_TRACE_SAMPLES,
): number[] {
  const clean: number[] = [];
  const start = Math.max(0, samples.length - maxLen);
  for (let i = start; i < samples.length; i += 1) {
    const v = samples[i];
    if (typeof v === 'number' && Number.isFinite(v)) {
      clean.push(v);
    }
  }
  return clean;
}

export function isValidConsentConfig(value: unknown): value is ConsentConfig {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.cameraConsentGranted === 'boolean' &&
    typeof candidate.enableTelemetry === 'boolean' &&
    typeof candidate.consentedAtIso === 'string'
  );
}
