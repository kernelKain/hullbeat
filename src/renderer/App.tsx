import { useEffect, useRef, useState } from 'react';
import {
  DEFAULT_CONSENT_CONFIG,
  type BiometricFrame,
  type SensorErrorEvent,
} from '../shared/contracts';
import { startCameraPump, type CameraPumpHandle } from './cameraCapture';

export function App() {
  const [consentChecked, setConsentChecked] = useState(false);
  const [enableTelemetry, setEnableTelemetry] = useState(DEFAULT_CONSENT_CONFIG.enableTelemetry);
  const [running, setRunning] = useState(false);
  const [statusMsg, setStatusMsg] = useState('Idle — no camera capture active.');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lowLight, setLowLight] = useState<boolean | null>(null);
  const [frame, setFrame] = useState<BiometricFrame | null>(null);
  const [frameStats, setFrameStats] = useState({ count: 0, hz: 0, talkingCount: 0, blinkingCount: 0 });

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const pumpRef = useRef<CameraPumpHandle | null>(null);
  const startedAtRef = useRef<number>(0);
  const countersRef = useRef({ count: 0, talking: 0, blinking: 0 });

  useEffect(() => {
    const api = window.hullbeat;
    if (!api) return;

    const unsubFrame = api.onBiometricFrame((f) => {
      countersRef.current.count += 1;
      if (f.isTalking) countersRef.current.talking += 1;
      if (f.isBlinking) countersRef.current.blinking += 1;
      const elapsedSec = Math.max(0.1, (performance.now() - startedAtRef.current) / 1000);
      setFrame(f);
      setFrameStats({
        count: countersRef.current.count,
        hz: countersRef.current.count / elapsedSec,
        talkingCount: countersRef.current.talking,
        blinkingCount: countersRef.current.blinking,
      });
    });

    const unsubErr = api.onSensorError((err: SensorErrorEvent) => {
      setErrorMsg(`${err.code}: ${err.message}`);
    });

    const handleBeforeUnload = () => {
      pumpRef.current?.stop();
      pumpRef.current = null;
      void api.stopSession();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      unsubFrame();
      unsubErr();
      window.removeEventListener('beforeunload', handleBeforeUnload);
      handleBeforeUnload();
    };
  }, []);

  async function handleStart() {
    const api = window.hullbeat;
    if (!api || !videoRef.current) {
      setErrorMsg('Preload IPC bridge unavailable.');
      return;
    }

    setErrorMsg(null);
    setLowLight(null);
    setStatusMsg('Starting SmartSpectra Main bridge...');
    countersRef.current = { count: 0, talking: 0, blinking: 0 };
    startedAtRef.current = performance.now();

    const startRes = await api.startSession({
      cameraConsentGranted: consentChecked,
      enableTelemetry,
      consentedAtIso: new Date().toISOString(),
    });

    if (!startRes.ok) {
      setErrorMsg(`${startRes.code}: ${startRes.message}`);
      setStatusMsg('Start failed.');
      return;
    }

    try {
      const pump = await startCameraPump({
        videoEl: videoRef.current,
        width: 640,
        height: 480,
        targetFps: 30,
        onFrameBuffer: async (rgba, w, h, tsUs) => {
          await api.pushFrame(rgba, w, h, tsUs);
        },
        onLowLightChange: setLowLight,
        onError: (msg) => setErrorMsg(msg),
      });
      pumpRef.current = pump;
      setRunning(true);
      setStatusMsg(
        `Live EP-01 running (${startRes.data.captureMode}, telemetry=${startRes.data.enableTelemetry ? 'ON' : 'OFF'}). Frame your face + upper chest until OPTICAL reads OK.`,
      );
    } catch (err) {
      await api.stopSession();
      setErrorMsg(err instanceof Error ? err.message : 'Camera capture failed.');
      setStatusMsg('Camera failed.');
    }
  }

  async function handleStop() {
    pumpRef.current?.stop();
    pumpRef.current = null;
    setLowLight(null);
    if (window.hullbeat) {
      await window.hullbeat.stopSession();
    }
    setRunning(false);
    setStatusMsg('Stopped — camera released cleanly.');
  }

  const opticalOk = frame !== null && frame.opticalCode === 0;

  return (
    <div className="hullbeat-shell">
      <main className="hullbeat-cavity ep01-grid">
        <section className="ep01-left">
          <div className="ep01-header">
            <h1>HULLBEAT // EP-01 LIVE SENSOR BRIDGE</h1>
            <span className="ep01-badge">TELEMETRY: {enableTelemetry ? 'ON' : 'OFF'}</span>
          </div>

          <div className="ep01-video-wrap">
            <video ref={videoRef} className={`ep01-video${lowLight ? ' ep01-video-boosted' : ''}`} />
            <svg className="ep01-preview-filter" width="0" height="0" aria-hidden="true">
              <filter id="ep01-preview-lift" colorInterpolationFilters="sRGB">
                <feComponentTransfer>
                  <feFuncR type="gamma" amplitude="1" exponent="0.65" offset="0" />
                  <feFuncG type="gamma" amplitude="1" exponent="0.65" offset="0" />
                  <feFuncB type="gamma" amplitude="1" exponent="0.65" offset="0" />
                </feComponentTransfer>
              </filter>
            </svg>
            <div className="ep01-guide" aria-hidden="true">
              <div className="ep01-guide-head">FACE</div>
              <div className="ep01-guide-chest">UPPER CHEST</div>
            </div>
          </div>

          <p className="ep01-status">{statusMsg}</p>
          {lowLight !== null && (
            <p className={`ep01-lighting${lowLight ? ' warn' : ''}`} role="status">
              {lowLight
                ? 'Low light: preview brightened only. Face a light source for better sensor readings.'
                : 'Camera lighting: no preview boost needed.'}
            </p>
          )}
          {errorMsg && <p className="ep01-error">{errorMsg}</p>}
        </section>

        <section className="ep01-right">
          <div className="ep01-card">
            <h2>Pre-Dive Consent Gate</h2>
            <p className="ep01-prose">
              Camera-only (zero microphone). Raw frames stay strictly in local RAM and are never
              saved or uploaded. Non-medical interactive stealth game. Raw SmartSpectra SDK defaults
              telemetry ON; Hullbeat explicitly sets <code>enableTelemetry: false</code> by default.
            </p>
            <label className="ep01-check">
              <input
                type="checkbox"
                checked={consentChecked}
                disabled={running}
                onChange={(e) => setConsentChecked(e.target.checked)}
              />
              <span>I consent to local webcam capture for this session</span>
            </label>
            <label className="ep01-check">
              <input
                type="checkbox"
                checked={enableTelemetry}
                disabled={running}
                onChange={(e) => setEnableTelemetry(e.target.checked)}
              />
              <span>Opt in to SmartSpectra SDK telemetry (default OFF)</span>
            </label>
            <div className="ep01-actions">
              <button
                type="button"
                className="ep01-btn"
                disabled={!consentChecked || running}
                onClick={() => void handleStart()}
              >
                Start Live EP-01 Probe
              </button>
              <button
                type="button"
                className="ep01-btn ep01-btn-stop"
                disabled={!running}
                onClick={() => void handleStop()}
              >
                Stop &amp; Release Camera
              </button>
            </div>
          </div>

          <div className="ep01-card">
            <h2>Live Optical &amp; Biometric Readout</h2>
            <div className={`ep01-optical ${opticalOk ? 'ok' : 'warn'}`}>
              OPTICAL [{frame?.opticalCode ?? '-'}]:{' '}
              {frame ? frame.opticalHint || 'FRAMING LOCKED — OK' : 'Waiting for session...'}
            </div>
            <dl className="ep01-metrics">
              <dt>Stream Rate</dt>
              <dd>
                {frameStats.count} pkts ({frameStats.hz.toFixed(1)} Hz)
              </dd>
              <dt>Pulse (rPPG ~12s)</dt>
              <dd>
                {frame?.pulseBpm !== null && frame?.pulseBpm !== undefined
                  ? `${frame.pulseBpm.toFixed(1)} BPM (conf ${frame.pulseConf.toFixed(0)}%, PPG ${frame.ppgTrace.length} pts)`
                  : `Warming up (PPG ${frame?.ppgTrace.length ?? 0} pts)`}
              </dd>
              <dt>Breathing (~30s)</dt>
              <dd>
                {frame?.breathBpm !== null && frame?.breathBpm !== undefined
                  ? `${frame.breathBpm.toFixed(1)} BPM (conf ${frame.breathConf.toFixed(0)}%, trace ${frame.breathTrace.length} pts)`
                  : `Warming up (trace ${frame?.breathTrace.length ?? 0} pts)`}
              </dd>
              <dt>Voice (Visual)</dt>
              <dd>
                {frame?.isTalking ? 'CABIN NOISE (TALKING)' : 'Silent'} ({frameStats.talkingCount}{' '}
                pkts)
              </dd>
              <dt>Eye Shutter / EAR</dt>
              <dd>
                {frame?.earScore !== null && frame?.earScore !== undefined
                  ? `EAR ${frame.earScore.toFixed(3)}`
                  : 'No landmarks yet'}{' '}
                | Blink: {frame?.isBlinking ? 'YES' : 'no'} ({frameStats.blinkingCount})
              </dd>
              <dt>Sensor Mode</dt>
              <dd>{frame?.sensorMode ?? 'IDLE'}</dd>
            </dl>
          </div>
        </section>
      </main>
    </div>
  );
}
