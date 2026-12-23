import { contextBridge, ipcRenderer } from 'electron';
import type {
  BiometricFrame,
  ConsentConfig,
  DiveSessionLog,
  ExportDiveResult,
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
} as const satisfies typeof IPC_CHANNELS;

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

  readAudioAsset: (asset): Promise<ArrayBuffer | null> =>
    ipcRenderer.invoke(CHANNELS.READ_AUDIO_ASSET, asset),
};

contextBridge.exposeInMainWorld('hullbeat', api);
