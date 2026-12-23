import path from 'node:path';
import { app, BrowserWindow, ipcMain, session } from 'electron';
import {
  IPC_CHANNELS,
  type BiometricFrame,
  type IpcResult,
  type SensorErrorEvent,
  type SessionStartInfo,
} from '../shared/contracts';
import { readAudioAsset } from './audioAssetFiles';
import { DiveStore } from './diveStore';
import { SensorBridge } from './sensorBridge';

let mainWindow: BrowserWindow | null = null;
let pushedFrames = 0;
let emittedFrames = 0;
let lastEmittedFrame: BiometricFrame | null = null;
let pulseFrames = 0;
let lastValidPulseBpm: number | null = null;
let lastValidPulseConf = 0;
let lastValidPpgLen = 0;
let breathFrames = 0;
let lastValidBreathBpm: number | null = null;
let lastValidBreathConf = 0;
let lastValidBreathTraceLen = 0;
let minEar = Number.POSITIVE_INFINITY;
let maxEar = Number.NEGATIVE_INFINITY;
let talkingFrames = 0;
let blinkingFrames = 0;
let sessionStartedMs = 0;
let lastLoggedOptical = '';

function resetTelemetrySummary(): void {
  pushedFrames = 0;
  emittedFrames = 0;
  lastEmittedFrame = null;
  pulseFrames = 0;
  lastValidPulseBpm = null;
  lastValidPulseConf = 0;
  lastValidPpgLen = 0;
  breathFrames = 0;
  lastValidBreathBpm = null;
  lastValidBreathConf = 0;
  lastValidBreathTraceLen = 0;
  minEar = Number.POSITIVE_INFINITY;
  maxEar = Number.NEGATIVE_INFINITY;
  talkingFrames = 0;
  blinkingFrames = 0;
  sessionStartedMs = performance.now();
  lastLoggedOptical = '';
}

function logRedactedSummary(): void {
  if (sessionStartedMs === 0) return;
  const elapsedSec = Math.max(0.1, (performance.now() - sessionStartedMs) / 1000);
  const hz = emittedFrames / elapsedSec;
  const earRange = Number.isFinite(minEar) ? `${minEar.toFixed(3)}..${maxEar.toFixed(3)}` : 'none';
  console.log(
    `[HULLBEAT SESSION SUMMARY] elapsed=${elapsedSec.toFixed(1)}s pushed=${pushedFrames} emitted=${emittedFrames} (${hz.toFixed(1)} Hz) `
    + `pulse=${lastEmittedFrame?.pulseBpm ?? 'null'}(conf=${lastEmittedFrame?.pulseConf ?? 0},ppg=${lastEmittedFrame?.ppgTrace.length ?? 0}) `
    + `breath=${lastEmittedFrame?.breathBpm ?? 'null'}(conf=${lastEmittedFrame?.breathConf ?? 0},trace=${lastEmittedFrame?.breathTrace.length ?? 0}) `
    + `pulseFrames=${pulseFrames} lastValidPulseBpm=${lastValidPulseBpm ?? 'null'} lastValidPulseConf=${lastValidPulseConf} lastValidPpgLen=${lastValidPpgLen} `
    + `breathFrames=${breathFrames} lastValidBreathBpm=${lastValidBreathBpm ?? 'null'} lastValidBreathConf=${lastValidBreathConf} lastValidBreathTraceLen=${lastValidBreathTraceLen} `
    + `talking=${talkingFrames} blinking=${blinkingFrames} ear=${earRange} optical=${lastEmittedFrame?.opticalCode ?? '-'}:${lastEmittedFrame?.opticalHint || 'OK'}`,
  );
  sessionStartedMs = 0;
}

function sendToRenderer<T>(channel: string, payload: T): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send(channel, payload);
}

const sensorBridge = new SensorBridge({
  captureMode: 'custom_input',
  onStatus: (status) => {
    console.log(`[HULLBEAT SDK STATUS] processingStatus=${status}`);
  },
  onFrame: (frame: BiometricFrame) => {
    emittedFrames += 1;
    lastEmittedFrame = frame;
    if (frame.pulseBpm !== null) {
      pulseFrames += 1;
      lastValidPulseBpm = frame.pulseBpm;
      lastValidPulseConf = frame.pulseConf;
      lastValidPpgLen = frame.ppgTrace.length;
    }
    if (frame.breathBpm !== null) {
      breathFrames += 1;
      lastValidBreathBpm = frame.breathBpm;
      lastValidBreathConf = frame.breathConf;
      lastValidBreathTraceLen = frame.breathTrace.length;
    }
    if (frame.isTalking) talkingFrames += 1;
    if (frame.isBlinking) blinkingFrames += 1;
    if (frame.earScore !== null) {
      minEar = Math.min(minEar, frame.earScore);
      maxEar = Math.max(maxEar, frame.earScore);
    }
    const optKey = `${frame.opticalCode}:${frame.opticalHint || 'OK'}`;
    if (optKey !== lastLoggedOptical) {
      lastLoggedOptical = optKey;
      console.log(`[HULLBEAT OPTICAL] ${optKey}`);
    }
    sendToRenderer(IPC_CHANNELS.BIOMETRIC_FRAME, frame);
  },
  onError: (err: SensorErrorEvent) => {
    console.error(`[HULLBEAT SENSOR ERROR] ${err.code}: ${err.message}`);
    sendToRenderer(IPC_CHANNELS.SENSOR_ERROR, err);
  },
});

function registerIpcHandlers(): void {
  const diveStore = new DiveStore(path.join(app.getPath('userData'), 'dives'));
  const audioDirectory = process.env.HULLBEAT_DEV_URL
    ? path.join(app.getAppPath(), 'public', 'audio')
    : path.join(__dirname, '..', '..', 'renderer', 'audio');

  ipcMain.handle(IPC_CHANNELS.READ_AUDIO_ASSET, (_event, asset: unknown) => readAudioAsset(audioDirectory, asset));

  ipcMain.handle(
    IPC_CHANNELS.START_SESSION,
    async (_event, cfg: unknown): Promise<IpcResult<SessionStartInfo>> => {
      resetTelemetrySummary();
      const res = await sensorBridge.startSession(cfg);
      if (res.ok) {
        console.log(
          `[HULLBEAT SESSION START] mode=${res.data.captureMode} enableTelemetry=${res.data.enableTelemetry}`,
        );
      }
      return res;
    },
  );

  ipcMain.handle(IPC_CHANNELS.STOP_SESSION, async (): Promise<IpcResult<void>> => {
    logRedactedSummary();
    return sensorBridge.stopSession();
  });

  ipcMain.handle(
    IPC_CHANNELS.PUSH_FRAME,
    async (
      _event,
      rgbaBuf: ArrayBuffer | ArrayBufferView,
      w: number,
      h: number,
      tsUs: number,
    ): Promise<IpcResult<void>> => {
      pushedFrames += 1;
      return sensorBridge.pushFrame(rgbaBuf, w, h, tsUs);
    },
  );

  ipcMain.handle(IPC_CHANNELS.LIST_LOCAL_LOG_COUNT, () => diveStore.listLocalLogCount());
  ipcMain.handle(IPC_CHANNELS.DELETE_ALL_LOCAL_LOGS, () => diveStore.deleteAllLocalLogs());
  ipcMain.handle(IPC_CHANNELS.EXPORT_DIVE, (_event, json: unknown, pngDataUrl: unknown) =>
    diveStore.exportDive(json, pngDataUrl));
}

function configureSecurity(isDev: boolean): void {
  const csp = isDev
    ? "default-src 'self' http://127.0.0.1:5173 ws://127.0.0.1:5173; script-src 'self' 'unsafe-inline' http://127.0.0.1:5173; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' http://127.0.0.1:5173 ws://127.0.0.1:5173;"
    : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self';";

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp],
      },
    });
  });

  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    const url = details?.requestingUrl || wc?.getURL() || '';
    const isAllowedOrigin = url.startsWith('file://') || url.startsWith('http://127.0.0.1:5173');
    callback(permission === 'media' && isAllowedOrigin);
  });
}

function createMainWindow(): BrowserWindow {
  const preloadPath = path.join(__dirname, '..', 'preload', 'index.js');
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1280,
    minHeight: 720,
    backgroundColor: '#07110D',
    title: 'HULLBEAT',
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  const devUrl = process.env.HULLBEAT_DEV_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    const rendererIndex = path.join(__dirname, '..', '..', 'renderer', 'index.html');
    void win.loadFile(rendererIndex);
  }

  win.on('closed', () => {
    mainWindow = null;
    logRedactedSummary();
    void sensorBridge.stopSession();
  });

  return win;
}

app.whenReady().then(() => {
  const isDev = Boolean(process.env.HULLBEAT_DEV_URL);
  configureSecurity(isDev);
  registerIpcHandlers();
  mainWindow = createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createMainWindow();
    }
  });
});

app.on('before-quit', () => {
  logRedactedSummary();
  void sensorBridge.stopSession();
});

app.on('window-all-closed', () => {
  logRedactedSummary();
  void sensorBridge.stopSession().finally(() => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
});
