import { useEffect, useRef, useState } from 'react';
import type { ConsentConfig, IpcResult, PreloadAPI, SensorErrorEvent } from '../shared/contracts';
import { ConsentScreen } from './ConsentScreen';
import { BROWSER_BRIDGE_UNAVAILABLE } from './consentHelpers';
import { SonarConsole } from './SonarConsole';

type Screen = 'CONSENT_REQUIRED' | 'LIVE_DIVE' | 'OFFLINE_FIXTURE';
type ConsentError = Pick<SensorErrorEvent, 'code' | 'message'>;

const STORE_ERROR: ConsentError = { code: 'STORAGE_ERROR', message: '' };
const START_ERROR: ConsentError = { code: 'SDK_INIT_FAILED', message: '' };

export function HullbeatApp() {
  const [screen, setScreen] = useState<Screen>('CONSENT_REQUIRED');
  const [logCount, setLogCount] = useState<number | null>(null);
  const [starting, setStarting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [storageStatus, setStorageStatus] = useState<string | null>(null);
  const [sensorError, setSensorError] = useState<ConsentError | null>(null);
  const mounted = useRef(false);
  const opening = useRef(false);
  const deletingFiles = useRef(false);
  const activeSession = useRef<PreloadAPI | null>(null);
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
      if (active) void active.stopSession().catch(() => {});
    };
  }, [bridge]);

  async function beginLive(config: ConsentConfig) {
    if (!config.cameraConsentGranted || opening.current) return;
    if (!bridge) {
      setSensorError({ ...START_ERROR, message: BROWSER_BRIDGE_UNAVAILABLE });
      return;
    }
    opening.current = true;
    setSensorError(null);
    setStarting(true);
    try {
      const result = await bridge.startSession(config);
      if (!mounted.current) {
        if (result.ok) void bridge.stopSession().catch(() => {});
      } else if (result.ok) {
        activeSession.current = bridge;
        setScreen('LIVE_DIVE');
      } else {
        setSensorError({ code: result.code, message: result.message });
      }
    } catch {
      if (mounted.current) setSensorError(START_ERROR);
    } finally {
      opening.current = false;
      if (mounted.current) setStarting(false);
    }
  }

  async function stopLive() {
    const active = activeSession.current;
    if (!active) return;
    activeSession.current = null;
    let error: ConsentError | null = null;
    try {
      const result = await active.stopSession();
      if (!result.ok) error = result;
    } catch {
      error = { code: 'SDK_RUNTIME_ERROR', message: '' };
    }
    try {
      const count = await active.listLocalLogCount();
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

  if (screen === 'LIVE_DIVE') return <SonarConsole mode="live" initialSector={1} onAbort={stopLive} />;
  if (screen === 'OFFLINE_FIXTURE') {
    return <SonarConsole mode="fixture" initialSector={2} onAbort={() => setScreen('CONSENT_REQUIRED')} />;
  }
  return <ConsentScreen starting={starting} deleting={deleting} hasNativeStore={!!bridge} logCount={logCount}
    storageStatus={storageStatus} sensorError={sensorError} onBeginLive={beginLive} onDeleteAllLogs={deleteAllLogs}
    onLaunchFixture={() => { setSensorError(null); setScreen('OFFLINE_FIXTURE'); }} />;
}
