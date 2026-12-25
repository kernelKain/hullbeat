import type { ConsentConfig, SensorErrorCode } from '../shared/contracts';

export interface SensorErrorGuidance {
  title: string;
  detail: string;
  action: string;
}

export const BROWSER_BRIDGE_UNAVAILABLE =
  'Desktop Electron bridge unavailable in browser preview — launch via npm run dev or use Offline Fixture Console.';

const GUIDANCE: Record<SensorErrorCode, SensorErrorGuidance> = {
  MISSING_API_KEY: {
    title: 'Sensor key missing', detail: 'The desktop app has no SmartSpectra key configured.',
    action: 'Copy .env.example to .env, set SMARTSPECTRA_API_KEY there, and relaunch. Do not share the key.',
  },
  AUTH_FAILED: {
    title: 'Sensor authentication failed', detail: 'SmartSpectra did not accept the configured key.',
    action: 'Replace the key in your local .env with a valid one and relaunch. Do not paste the key here.',
  },
  QUOTA_EXCEEDED: {
    title: 'Sensor quota reached', detail: 'SmartSpectra cannot open another live session on the current quota.',
    action: 'Check your SmartSpectra quota before retrying, or launch the Offline Fixture Console.',
  },
  CAMERA_BUSY: {
    title: 'Camera already in use', detail: 'Hullbeat could not open the webcam.',
    action: 'Close other apps using /dev/video0 or your selected camera device, then retry.',
  },
  CAMERA_UNAVAILABLE: {
    title: 'Camera unavailable', detail: 'No usable webcam was found.',
    action: 'Connect or enable your webcam and check Linux camera permissions before relaunching.',
  },
  CONSENT_REQUIRED: {
    title: 'Camera consent required', detail: 'Camera access is off until you approve this dive.',
    action: 'Read the manifest and select the camera consent checkbox, or launch the offline fixture.',
  },
  ALREADY_RUNNING: {
    title: 'A dive is already running', detail: 'Hullbeat can use only one live sensor session at a time.',
    action: 'End the existing dive in Settings or close and relaunch the desktop app before retrying.',
  },
  SDK_INIT_FAILED: {
    title: 'Live sensors could not start', detail: 'The desktop sensor connection did not initialize.',
    action: 'Relaunch the desktop app with npm run dev and try again, or launch the Offline Fixture Console.',
  },
  SDK_RUNTIME_ERROR: {
    title: 'Sensor connection interrupted', detail: 'The live sensor session stopped responding.',
    action: 'Check the camera connection, restart the desktop app, and try again.',
  },
  SENSOR_STALE: {
    title: 'Live signal lost', detail: 'No fresh camera measurements reached the dive.',
    action: 'Check camera framing and lighting, reopen the live dive, or switch to the offline fixture.',
  },
  INVALID_PAYLOAD: {
    title: 'Unsupported data received', detail: 'Hullbeat could not read the data returned by the desktop app.',
    action: 'Restart the desktop app and retry. If the issue continues, use the offline fixture.',
  },
  STORAGE_ERROR: {
    title: 'Local storage unavailable', detail: 'Hullbeat could not complete the requested local file operation.',
    action: 'Check free disk space and write permissions for the app’s user data directory, then retry.',
  },
};

const LOW_FPS_GUIDANCE: SensorErrorGuidance = {
  title: 'Camera frame rate too low',
  detail: 'SmartSpectra stopped because camera capture fell below 25 FPS.',
  action: 'Add brighter front light so your webcam does not slow its shutter below 25 FPS, close other video apps, and retry.',
};

const CAMERA_ENDED_GUIDANCE: SensorErrorGuidance = {
  title: 'Camera stream ended',
  detail: 'The webcam stopped sending video frames during the dive.',
  action: 'Check your camera cable or close other apps using the webcam, then retry.',
};

const NETWORK_GUIDANCE: SensorErrorGuidance = {
  title: 'Sensor service unreachable',
  detail: 'SmartSpectra could not maintain its connection to the processing service.',
  action: 'Check your internet connection and firewall settings, then retry or use the Offline Fixture Console.',
};

export function describeSensorError(code: SensorErrorCode, fallbackMessage?: string): SensorErrorGuidance {
  const guidance = GUIDANCE[code];
  if (code === 'SDK_INIT_FAILED' && fallbackMessage === BROWSER_BRIDGE_UNAVAILABLE) {
    return { ...guidance, detail: BROWSER_BRIDGE_UNAVAILABLE };
  }
  if (code === 'SDK_RUNTIME_ERROR' && typeof fallbackMessage === 'string') {
    if (/frame\s*rate|below\s*25\s*fps|sustained\s*low/i.test(fallbackMessage)) return LOW_FPS_GUIDANCE;
    if (/camera\s*stream\s*ended|device\s*disconnected|track\s*ended/i.test(fallbackMessage)) return CAMERA_ENDED_GUIDANCE;
    if (/network|timeout|connect|server|unavailable|econn|enotfound/i.test(fallbackMessage)) return NETWORK_GUIDANCE;
  }
  return guidance;
}

export function createApprovedConsent(enableTelemetry = false, nowIso?: string): ConsentConfig {
  const provided = nowIso ? Date.parse(nowIso) : NaN;
  return {
    cameraConsentGranted: true,
    enableTelemetry: enableTelemetry === true,
    consentedAtIso: Number.isFinite(provided) ? new Date(provided).toISOString() : new Date().toISOString(),
  };
}

export function classifyCameraError(error: unknown): 'CAMERA_BUSY' | 'CAMERA_UNAVAILABLE' {
  const name = error && typeof error === 'object' && 'name' in error ? error.name : '';
  if (name === 'NotReadableError') return 'CAMERA_BUSY';
  if (name === 'NotFoundError' || name === 'NotAllowedError') return 'CAMERA_UNAVAILABLE';
  const message = typeof error === 'string' ? error
    : error && typeof error === 'object' && 'message' in error ? error.message : '';
  return typeof message === 'string' && !/\b(?:permissions?|denied)\b/i.test(message) && /\b(?:busy|in use)\b/i.test(message)
    ? 'CAMERA_BUSY' : 'CAMERA_UNAVAILABLE';
}
