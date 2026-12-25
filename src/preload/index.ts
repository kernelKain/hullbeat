import { contextBridge, ipcRenderer } from 'electron';
import type {
  BiometricFrame,
  ConsentConfig,
  DiveSessionLog,
  ExportDiveResult,
  FRAME_PORT_CHANNEL,
  IPC_CHANNELS,
  IpcResult,
  PreloadAPI,
  SensorErrorEvent,
  SessionStartInfo,
} from '../shared/contracts';

const CHANNELS = {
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
} as const satisfies typeof IPC_CHANNELS;

const FRAME_PORT: typeof FRAME_PORT_CHANNEL = 'hullbeat:frame-port';

interface PageMessage { source: unknown; data: unknown; ports: NonNullable<Parameters<typeof ipcRenderer.postMessage>[2]> }
declare const window: { addEventListener(type: 'message', listener: (event: PageMessage) => void): void };

// Message ports cannot cross contextBridge, so the page posts them to this window.
window.addEventListener('message', (event) => {
  const port = event.ports[0];
  if (event.source === window && event.data === FRAME_PORT && port) ipcRenderer.postMessage(FRAME_PORT, null, [port]);
});

const api: PreloadAPI = {
  startSession: (cfg: ConsentConfig): Promise<IpcResult<SessionStartInfo>> =>
    ipcRenderer.invoke(CHANNELS.START_SESSION, cfg),

  stopSession: (): Promise<IpcResult<void>> =>
    ipcRenderer.invoke(CHANNELS.STOP_SESSION),

  pushFrame: (
    rgbaBuf: ArrayBuffer,
    w: number,
    h: number,
    tsUs: number,
  ): Promise<IpcResult<void>> =>
    ipcRenderer.invoke(CHANNELS.PUSH_FRAME, rgbaBuf, w, h, tsUs),

  onBiometricFrame: (cb: (frame: BiometricFrame) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, frame: BiometricFrame) => {
      cb(frame);
    };
    ipcRenderer.on(CHANNELS.BIOMETRIC_FRAME, listener);
    return () => {
      ipcRenderer.removeListener(CHANNELS.BIOMETRIC_FRAME, listener);
    };
  },

  onSensorError: (cb: (err: SensorErrorEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, err: SensorErrorEvent) => {
      cb(err);
    };
    ipcRenderer.on(CHANNELS.SENSOR_ERROR, listener);
    return () => {
      ipcRenderer.removeListener(CHANNELS.SENSOR_ERROR, listener);
    };
  },

  exportDive: (
    json: DiveSessionLog,
    pngDataUrl: string,
  ): Promise<IpcResult<ExportDiveResult>> =>
    ipcRenderer.invoke(CHANNELS.EXPORT_DIVE, json, pngDataUrl),

  listLocalLogCount: (): Promise<IpcResult<number>> =>
    ipcRenderer.invoke(CHANNELS.LIST_LOCAL_LOG_COUNT),

  deleteAllLocalLogs: (): Promise<IpcResult<number>> =>
    ipcRenderer.invoke(CHANNELS.DELETE_ALL_LOCAL_LOGS),

  holdCameraFrameRate: (cameraLabel: string): Promise<boolean> =>
    ipcRenderer.invoke(CHANNELS.HOLD_CAMERA_FRAME_RATE, cameraLabel),

  readAudioAsset: (asset): Promise<ArrayBuffer | null> =>
    ipcRenderer.invoke(CHANNELS.READ_AUDIO_ASSET, asset),
};

contextBridge.exposeInMainWorld('hullbeat', api);
