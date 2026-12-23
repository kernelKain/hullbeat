import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { ConsentConfig, IpcResult, PreloadAPI, SensorErrorEvent } from '../shared/contracts';
import { startCameraPump, type CameraPumpHandle } from './cameraCapture';
import { ConsentScreen } from './ConsentScreen';
import { BROWSER_BRIDGE_UNAVAILABLE, classifyCameraError } from './consentHelpers';
import { EqualizationTracker, INITIAL_EQUALIZATION } from './equalization';
import { EqualizationScreen } from './EqualizationScreen';
import { SonarConsole } from './SonarConsole';

type Screen = 'CONSENT_REQUIRED' | 'EQUALIZING' | 'ACTIVE_DIVE' | 'OFFLINE_FIXTURE';
type ConsentError = Pick<SensorErrorEvent, 'code' | 'message'>;
type Handoff = ReturnType<EqualizationTracker['handOff']>;

interface LiveSession {
  bridge: PreloadAPI;
  tracker: EqualizationTracker;
  captureAbort: AbortController;
  stage: 'OPENING_CAMERA' | 'EQUALIZING' | 'ACTIVE_DIVE';
  pump?: CameraPumpHandle;
  offFrame?: () => void;
  offError?: () => void;
  lowLight: boolean;
  canLaunch: boolean;
}

const STORE_ERROR: ConsentError = { code: 'STORAGE_ERROR', message: '' };
const START_ERROR: ConsentError = { code: 'SDK_INIT_FAILED', message: '' };
const RUNTIME_ERROR: ConsentError = { code: 'SDK_RUNTIME_ERROR', message: '' };

function releaseSession(session: LiveSession) {
  session.offFrame?.();
  session.offError?.();
  session.captureAbort.abort();
  session.pump?.stop();
  return session.bridge.stopSession();
}

export function HullbeatApp() {
  const [screen, setScreen] = useState<Screen>('CONSENT_REQUIRED');
  const [logCount, setLogCount] = useState<number | null>(null);
  const [starting, setStarting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [storageStatus, setStorageStatus] = useState<string | null>(null);
  const [sensorError, setSensorError] = useState<ConsentError | null>(null);
  const [snapshot, setSnapshot] = useState(INITIAL_EQUALIZATION);
  const [lowLight, setLowLight] = useState(false);
  const [liveStream, setLiveStream] = useState<MediaStream | null>(null);
  const [handoff, setHandoff] = useState<Handoff | null>(null);
  const [equalizationNotice, setEqualizationNotice] = useState<string | null>(null);
  const mounted = useRef(false);
  const opening = useRef(false);
  const deletingFiles = useRef(false);
  const activeSession = useRef<LiveSession | null>(null);
  const captureVideoRef = useRef<HTMLVideoElement>(null);
  const initialCount = useRef<Promise<IpcResult<number>> | null>(null);
  const bridge = window.hullbeat;

  useEffect(() => {
    mounted.current = true;
    let observing = true;
    if (bridge) {
      initialCount.current ??= bridge.listLocalLogCount();
      void initialCount.current.then((result) => {
        if (!observing) return;
        if (result.ok) setLogCount(result.data);
        else setSensorError({ code: result.code, message: result.message });
      }).catch(() => { if (observing) setSensorError(STORE_ERROR); });
    }
    return () => {
      mounted.current = false;
      observing = false;
      const active = activeSession.current;
      activeSession.current = null;
      if (active) void releaseSession(active).catch(() => {});
    };
  }, [bridge]);

  async function beginLive(config: ConsentConfig) {
    if (!config.cameraConsentGranted || opening.current) return;
    if (!bridge) {
      setSensorError({ ...START_ERROR, message: BROWSER_BRIDGE_UNAVAILABLE });
      return;
    }
    opening.current = true;
    // Keep the same capture element mounted from the approved startup through gameplay.
    flushSync(() => {
      setSensorError(null);
      setStarting(true);
      setSnapshot(INITIAL_EQUALIZATION);
      setLowLight(false);
      setEqualizationNotice(null);
    });
    try {
      const result = await bridge.startSession(config);
      if (!mounted.current) {
        if (result.ok) void bridge.stopSession().catch(() => {});
        return;
      }
      if (!result.ok) {
        setSensorError({ code: result.code, message: result.message });
        return;
      }

      const session: LiveSession = {
        bridge, tracker: new EqualizationTracker(), captureAbort: new AbortController(),
        stage: 'OPENING_CAMERA', lowLight: false, canLaunch: false,
      };
      activeSession.current = session;
      session.offError = bridge.onSensorError((error) => {
        if (activeSession.current !== session) return;
        if (!error.recoverable) void stopLive(error);
        else if (session.stage !== 'ACTIVE_DIVE') setEqualizationNotice(error.message || 'Waiting for a stronger live signal.');
      });
      session.offFrame = bridge.onBiometricFrame((frame) => {
        if (activeSession.current !== session || session.stage !== 'EQUALIZING') return;
        const next = session.tracker.update(frame, session.lowLight);
        session.canLaunch = next.canLaunchEarly;
        setEqualizationNotice(null);
        setSnapshot(next);
        if (next.readyToDive) enterDive();
      });

      try {
        const videoEl = captureVideoRef.current;
        if (!videoEl) throw new Error('Camera capture view unavailable.');
        const pump = await startCameraPump({
          videoEl, width: 640, height: 480, targetFps: 30, signal: session.captureAbort.signal,
          onFrameBuffer: async (buffer, width, height, tsUs) => {
            if (activeSession.current !== session) return;
            const pushed = await bridge.pushFrame(buffer, width, height, tsUs);
            if (!pushed.ok && activeSession.current === session) void stopLive(pushed);
          },
          onLowLightChange: (dim) => {
            if (activeSession.current !== session) return;
            session.lowLight = dim;
            setLowLight(dim);
          },
          onError: () => { if (activeSession.current === session) void stopLive(RUNTIME_ERROR); },
        });
        if (activeSession.current !== session) {
          pump.stop();
          return;
        }
        session.pump = pump;
        session.stage = 'EQUALIZING';
        setLiveStream(pump.stream);
        setScreen('EQUALIZING');
      } catch (error) {
        if (activeSession.current === session) await stopLive({ code: classifyCameraError(error), message: '' });
      }
    } catch {
      if (activeSession.current) await stopLive(START_ERROR);
      else if (mounted.current) setSensorError(START_ERROR);
    } finally {
      opening.current = false;
      if (mounted.current) setStarting(false);
    }
  }

  function enterDive() {
    const active = activeSession.current;
    if (active?.stage !== 'EQUALIZING' || !active.canLaunch) return;
    active.stage = 'ACTIVE_DIVE';
    active.offFrame?.();
    active.offFrame = undefined;
    setHandoff(active.tracker.handOff());
    setScreen('ACTIVE_DIVE');
  }

  async function stopLive(reason: ConsentError | null = null) {
    const active = activeSession.current;
    if (!active) return;
    activeSession.current = null;
    setLiveStream(null);
    setHandoff(null);
    let error = reason;
    try {
      const result = await releaseSession(active);
      if (!result.ok) error ??= result;
    } catch {
      error ??= RUNTIME_ERROR;
    }
    try {
      const count = await active.bridge.listLocalLogCount();
      if (mounted.current) setLogCount(count.ok ? count.data : null);
      if (!count.ok) error ??= count;
    } catch {
      if (mounted.current) setLogCount(null);
      error ??= STORE_ERROR;
    }
    if (mounted.current) {
      setSensorError(error);
      setScreen('CONSENT_REQUIRED');
    }
  }

  async function deleteAllLogs() {
    if (!bridge || !logCount || deletingFiles.current) return;
    deletingFiles.current = true;
    setDeleting(true);
    setStorageStatus(null);
    setSensorError(null);
    try {
      const result = await bridge.deleteAllLocalLogs();
      if (!mounted.current) return;
      if (result.ok) {
        setLogCount(0);
        setStorageStatus(`Deleted ${result.data} local log ${result.data === 1 ? 'file' : 'files'}. 0 files remaining.`);
      } else {
        setSensorError({ code: result.code, message: result.message });
        const count = await bridge.listLocalLogCount();
        if (mounted.current) setLogCount(count.ok ? count.data : null);
      }
    } catch {
      if (mounted.current) setSensorError(STORE_ERROR);
    } finally {
      deletingFiles.current = false;
      if (mounted.current) setDeleting(false);
    }
  }

  const capturing = starting || screen === 'EQUALIZING' || screen === 'ACTIVE_DIVE';
  return <>
    {capturing && <video ref={captureVideoRef} className="hb-hidden-capture" muted playsInline aria-hidden="true" />}
    {screen === 'EQUALIZING' && <EqualizationScreen snapshot={snapshot} liveStream={liveStream} lowLight={lowLight}
      notice={equalizationNotice} onEnter={enterDive} onAbort={() => { void stopLive(); }} />}
    {screen === 'ACTIVE_DIVE' && handoff && <SonarConsole mode="live" initialSector={1} liveStream={liveStream}
      initialSensor={handoff.sensor} initialSample={handoff.sample} onAbort={() => { void stopLive(); }} />}
    {screen === 'OFFLINE_FIXTURE' &&
      <SonarConsole mode="fixture" initialSector={2} onAbort={() => setScreen('CONSENT_REQUIRED')} />}
    {screen === 'CONSENT_REQUIRED' && <ConsentScreen starting={starting} deleting={deleting} hasNativeStore={!!bridge}
      logCount={logCount} storageStatus={storageStatus} sensorError={sensorError} onBeginLive={beginLive}
      onDeleteAllLogs={deleteAllLogs} onLaunchFixture={() => { setSensorError(null); setScreen('OFFLINE_FIXTURE'); }} />}
  </>;
}
