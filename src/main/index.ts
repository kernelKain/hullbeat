import path from 'node:path';
import { app, BrowserWindow, ipcMain, session, type MessagePortMain } from 'electron';
import {
  FRAME_PORT_CHANNEL,
  IPC_CHANNELS,
  type BiometricFrame,
  type IpcResult,
  type SensorErrorEvent,
  type SessionStartInfo,
} from '../shared/contracts';
import { readAudioAsset } from './audioAssetFiles';
import { holdCameraFrameRate } from './cameraFrameRate';
import { DiveStore } from './diveStore';
import { SensorBridge } from './sensorBridge';

let mainWindow: BrowserWindow | null = null;
let framePort: MessagePortMain | null = null;
let pushedFrames = 0;
let emittedFrames = 0;
let sessionStartedMs = 0;
let fpsWindowStartMs = 0;
let fpsWindowFrames = 0;

function resetTelemetrySummary(): void {
  pushedFrames = 0;
  emittedFrames = 0;
  sessionStartedMs = performance.now();
  fpsWindowStartMs = sessionStartedMs;
  fpsWindowFrames = 0;
}

function logRedactedSummary(): void {
  if (sessionStartedMs === 0) return;
  const elapsedSec = Math.max(0.1, (performance.now() - sessionStartedMs) / 1000);
  const pushFps = pushedFrames / elapsedSec;
  const hz = emittedFrames / elapsedSec;
  console.log(
    `[HULLBEAT SESSION SUMMARY] elapsed=${elapsedSec.toFixed(1)}s pushed=${pushedFrames} (${pushFps.toFixed(1)} FPS) emitted=${emittedFrames} (${hz.toFixed(1)} Hz)`,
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
    sendToRenderer(IPC_CHANNELS.BIOMETRIC_FRAME, frame);
  },
  onError: (err: SensorErrorEvent) => {
    console.error(`[HULLBEAT SENSOR ERROR] ${err.code}: ${err.message}`);
    sendToRenderer(IPC_CHANNELS.SENSOR_ERROR, err);
  },
});

function acceptFrame(rgba: ArrayBuffer | ArrayBufferView, width: number, height: number, tsUs: number): IpcResult<void> {
  pushedFrames += 1;
  fpsWindowFrames += 1;
  const now = performance.now();
  if (now - fpsWindowStartMs >= 5000) {
    console.log(`[HULLBEAT CAPTURE] t=${((now - sessionStartedMs) / 1000).toFixed(0)}s fps=${(fpsWindowFrames * 1000 / (now - fpsWindowStartMs)).toFixed(1)}`);
    fpsWindowStartMs = now;
    fpsWindowFrames = 0;
  }
  const res = sensorBridge.pushFrame(rgba, width, height, tsUs);
  if (!res.ok) console.error(`[HULLBEAT FRAME REJECTED] ${res.code}: ${res.message}`);
  return res;
}

function registerIpcHandlers(): void {
  const diveStore = new DiveStore(path.join(app.getPath('userData'), 'dives'));
  const audioDirectory = process.env.HULLBEAT_DEV_URL
    ? path.join(app.getAppPath(), 'public', 'audio')
    : path.join(__dirname, '..', '..', 'renderer', 'audio');

  ipcMain.handle(IPC_CHANNELS.READ_AUDIO_ASSET, (_event, asset: unknown) => readAudioAsset(audioDirectory, asset));

  ipcMain.handle(IPC_CHANNELS.HOLD_CAMERA_FRAME_RATE, async (_event, label: unknown) => {
    const held = await holdCameraFrameRate(label);
    console.log(`[HULLBEAT CAMERA] slow webcam detected; frame-rate hold ${held ? 'applied' : 'unavailable'}`);
    return held;
  });

  ipcMain.on(FRAME_PORT_CHANNEL, (event) => {
    const port = event.ports[0];
    if (!port) return;
    framePort?.close();
    framePort = port;
    port.on('message', ({ data }) => {
      // The camera warms up before SmartSpectra starts; those frames are acknowledged and dropped.
      port.postMessage(sensorBridge.isActive ? acceptFrame(data?.rgba, data?.width, data?.height, data?.tsUs) : { ok: true });
    });
    port.start();
  });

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
      return acceptFrame(rgbaBuf, w, h, tsUs);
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

  win.on('close', () => {
    framePort?.close();
    framePort = null;
    logRedactedSummary();
    void sensorBridge.stopSession();
  });

  win.on('closed', () => {
    mainWindow = null;
    framePort?.close();
    framePort = null;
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

let quittingAfterStop = false;
app.on('before-quit', (event) => {
  if (quittingAfterStop) return;
  framePort?.close();
  framePort = null;
  if (sensorBridge.isActive) {
    event.preventDefault();
    quittingAfterStop = true;
    logRedactedSummary();
    void sensorBridge.stopSession().finally(() => {
      app.quit();
    });
  }
});

app.on('window-all-closed', () => {
  logRedactedSummary();
  void sensorBridge.stopSession().finally(() => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
});
