import path from 'node:path';
import { app, BrowserWindow, ipcMain, session } from 'electron';
import {
  IPC_CHANNELS,
  isValidConsentConfig,
  type IpcResult,
  type SessionStartInfo,
} from '../shared/contracts';

let mainWindow: BrowserWindow | null = null;

function registerIpcHandlers(): void {
  ipcMain.handle(
    IPC_CHANNELS.START_SESSION,
    async (_event, cfg: unknown): Promise<IpcResult<SessionStartInfo>> => {
      if (!isValidConsentConfig(cfg) || !cfg.cameraConsentGranted) {
        return {
          ok: false,
          code: 'CONSENT_REQUIRED',
          message: 'Explicit camera consent is required before starting a sensor session.',
        };
      }
      return {
        ok: false,
        code: 'SDK_INIT_FAILED',
        message: 'SensorBridge is wired in Step S2 (EP-01).',
      };
    },
  );

  ipcMain.handle(IPC_CHANNELS.STOP_SESSION, async (): Promise<IpcResult<void>> => ({
    ok: true,
    data: undefined,
  }));

  ipcMain.handle(IPC_CHANNELS.PUSH_FRAME, async (): Promise<IpcResult<void>> => ({
    ok: false,
    code: 'SDK_INIT_FAILED',
    message: 'SensorBridge is wired in Step S2 (EP-01).',
  }));

  ipcMain.handle(IPC_CHANNELS.LIST_LOCAL_LOG_COUNT, async (): Promise<IpcResult<number>> => ({
    ok: true,
    data: 0,
  }));

  ipcMain.handle(IPC_CHANNELS.DELETE_ALL_LOCAL_LOGS, async (): Promise<IpcResult<number>> => ({
    ok: true,
    data: 0,
  }));

  ipcMain.handle(IPC_CHANNELS.EXPORT_DIVE, async () => ({
    ok: false,
    code: 'STORAGE_ERROR' as const,
    message: 'Local dive store is wired in Step S7/S10.',
  }));
}

function configureCsp(isDev: boolean): void {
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
  });

  return win;
}

app.whenReady().then(() => {
  const isDev = Boolean(process.env.HULLBEAT_DEV_URL);
  configureCsp(isDev);
  registerIpcHandlers();
  mainWindow = createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
