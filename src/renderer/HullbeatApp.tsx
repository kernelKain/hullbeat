import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { completeCampaignLevel, type LevelId } from '../engine/campaign';
import { DEFAULT_DIFFICULTY, type DifficultyId } from '../engine/difficulty';
import { loadAssistMode, saveAssistMode } from './assistMode';
import { MenuAudio } from './menuAudio';
import type { ConsentConfig, DiveSessionLog, IpcResult, PreloadAPI, SensorErrorEvent } from '../shared/contracts';
import { FRAME_PORT_CHANNEL } from '../shared/contracts';
import { startCameraPump, type CameraPumpHandle } from './cameraCapture';
import type { CameraLightStats, CameraPreset } from './cameraOptimizer';
import { ConsentScreen } from './ConsentScreen';
import { BROWSER_BRIDGE_UNAVAILABLE, classifyCameraError, createApprovedConsent } from './consentHelpers';
import { DebriefScreen } from './DebriefScreen';
import { EqualizationTracker, INITIAL_EQUALIZATION } from './equalization';
import { EqualizationScreen } from './EqualizationScreen';
import {
  createFastRediveBaseline, DiveOpticalMonitor, FAST_REDIVE_RELOCK_MS, getFastRediveDecision,
  summarizeDiveOpticalFeedback, type FastRediveBaseline, type OpticalCoaching,
} from './fastRedive';
import { FastRediveScreen } from './FastRediveScreen';
import { LevelSelectScreen } from './LevelSelectScreen';
import { canLaunchMission, getCampaignStorage, loadCampaignProgress, resetCampaignProgress,
  saveCampaignProgress, type MissionMode } from './levelSelect';
import { SonarConsole } from './SonarConsole';

type Screen = 'CONSENT_REQUIRED' | 'LEVEL_SELECT' | 'EQUALIZING' | 'RELOCKING' | 'ACTIVE_DIVE' | 'OFFLINE_FIXTURE' | 'DEBRIEF';
type ConsentError = Pick<SensorErrorEvent, 'code' | 'message'>;
type Handoff = ReturnType<EqualizationTracker['handOff']>;

interface LiveSession {
  bridge: PreloadAPI;
  tracker: EqualizationTracker;
  captureAbort: AbortController;
  stage: 'OPENING_CAMERA' | 'EQUALIZING' | 'RELOCKING' | 'ACTIVE_DIVE';
  pump?: CameraPumpHandle;
  offFrame?: () => void;
  offError?: () => void;
  lowLight: boolean;
  backlit: boolean;
  canLaunch: boolean;
  optics: DiveOpticalMonitor;
  relockTimer?: number;
}

const STORE_ERROR: ConsentError = { code: 'STORAGE_ERROR', message: '' };
const START_ERROR: ConsentError = { code: 'SDK_INIT_FAILED', message: '' };
const RUNTIME_ERROR: ConsentError = { code: 'SDK_RUNTIME_ERROR', message: '' };
const LOW_FPS_ERROR: ConsentError = { code: 'SDK_RUNTIME_ERROR', message: 'Camera frame rate below 25 FPS.' };
const RELOCK_FALLBACK_NOTICE = 'Could not confirm framing. Center your face and continue with full equalization.';

function releaseSession(session: LiveSession) {
  if (session.relockTimer !== undefined) window.clearTimeout(session.relockTimer);
  session.offFrame?.();
  session.offError?.();
  session.captureAbort.abort();
  session.pump?.stop();
  return session.bridge.stopSession();
}

export function HullbeatApp() {
  const [screen, setScreen] = useState<Screen>('CONSENT_REQUIRED');
  const [progress, setProgress] = useState(() => loadCampaignProgress(getCampaignStorage()));
  const [levelId, setLevelId] = useState<LevelId>(1);
  const [difficulty, setDifficulty] = useState<DifficultyId>(DEFAULT_DIFFICULTY);
  const [assistMode, setAssistMode] = useState<boolean>(() => loadAssistMode());
  const menuAudioRef = useRef<MenuAudio | null>(null);
  useEffect(() => {
    const ma = new MenuAudio();
    menuAudioRef.current = ma;
    const onGesture = () => ma.unlockFromGesture();
    window.addEventListener('pointerdown', onGesture, { passive: true });
    window.addEventListener('keydown', onGesture, { passive: true });
    const onUnload = () => {
      if (activeSession.current) {
        void releaseSession(activeSession.current);
        activeSession.current = null;
      } else {
        void window.hullbeat?.stopSession();
      }
    };
    window.addEventListener('beforeunload', onUnload);
    window.addEventListener('pagehide', onUnload);
    return () => {
      window.removeEventListener('pointerdown', onGesture);
      window.removeEventListener('keydown', onGesture);
      window.removeEventListener('beforeunload', onUnload);
      window.removeEventListener('pagehide', onUnload);
      ma.dispose();
      menuAudioRef.current = null;
    };
  }, []);
  useEffect(() => {
    menuAudioRef.current?.setTheme(screen === 'DEBRIEF' ? 'debrief' : 'menu');
    menuAudioRef.current?.setEnabled(screen !== 'ACTIVE_DIVE' && screen !== 'OFFLINE_FIXTURE');
  }, [screen]);
  function toggleAssistMode(next: boolean) { setAssistMode(next); saveAssistMode(next); }
  const [recommendedLevel, setRecommendedLevel] = useState<LevelId | null>(null);
  const [approvedConsent, setApprovedConsent] = useState<ConsentConfig | null>(null);
  const [missionBaseline, setMissionBaseline] = useState<FastRediveBaseline | null>(null);
  const [logCount, setLogCount] = useState<number | null>(null);
  const [starting, setStarting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [storageStatus, setStorageStatus] = useState<string | null>(null);
  const [sensorError, setSensorError] = useState<ConsentError | null>(null);
  const [snapshot, setSnapshot] = useState(INITIAL_EQUALIZATION);
  const [lowLight, setLowLight] = useState(false);
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>('auto');
  const [lightStats, setLightStats] = useState<CameraLightStats | null>(null);
  const [liveStream, setLiveStream] = useState<MediaStream | null>(null);
  const [handoff, setHandoff] = useState<Handoff | null>(null);
  const [relockBaseline, setRelockBaseline] = useState<FastRediveBaseline | null>(null);
  const [equalizationNotice, setEqualizationNotice] = useState<string | null>(null);
  const [debrief, setDebrief] = useState<{
    log: DiveSessionLog;
    synthetic: boolean;
    coaching: OpticalCoaching | null;
    fastBaseline: FastRediveBaseline | null;
  } | null>(null);
  const mounted = useRef(false);
  const opening = useRef(false);
  const deletingFiles = useRef(false);
  const activeSession = useRef<LiveSession | null>(null);
  const terminalRelease = useRef<Promise<{ error: ConsentError | null; coaching: OpticalCoaching }> | null>(null);
  const cachedBaselineRef = useRef<FastRediveBaseline | null>(null);
  const completing = useRef(false);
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

  async function beginLive(config: ConsentConfig, baseline?: FastRediveBaseline) {
    if (!config.cameraConsentGranted || opening.current || activeSession.current) return;
    if (!bridge) {
      setSensorError({ ...START_ERROR, message: BROWSER_BRIDGE_UNAVAILABLE });
      return;
    }
    opening.current = true;
    terminalRelease.current = null;
    // Keep the same capture element mounted from the approved startup through gameplay.
    flushSync(() => {
      setSensorError(null);
      setStarting(true);
      setSnapshot(INITIAL_EQUALIZATION);
      setLowLight(false);
      setLightStats(null);
      setEqualizationNotice(null);
    });
    try {
      const session: LiveSession = {
        bridge, tracker: new EqualizationTracker(baseline?.restingBpm), captureAbort: new AbortController(),
        stage: 'OPENING_CAMERA', lowLight: false, backlit: false, canLaunch: false, optics: new DiveOpticalMonitor(),
      };
      activeSession.current = session;
      let sdkRunning = false;
      let lastSensorError: ConsentError | null = null;

      try {
        const videoEl = captureVideoRef.current;
        if (!videoEl) throw new Error('Camera capture view unavailable.');
        const pump = await startCameraPump({
          videoEl, width: 640, height: 480, targetFps: 30, preset: cameraPreset, signal: session.captureAbort.signal,
          onFrameBuffer: async (buffer, width, height, tsUs) => {
            if (activeSession.current !== session || !sdkRunning) return;
            const pushed = await bridge.pushFrame(buffer, width, height, tsUs);
            if (!pushed.ok && activeSession.current === session) void stopLive(lastSensorError ?? pushed);
          },
          onLowLightChange: (dim) => {
            if (activeSession.current !== session) return;
            session.lowLight = dim;
            setLowLight(dim);
          },
          onLightStats: (stats) => {
            if (activeSession.current !== session) return;
            session.backlit = stats.backlit;
            setLightStats(stats);
          },
          connectFramePort: (port) => window.postMessage(FRAME_PORT_CHANNEL, '*', [port]),
          onFrameRejected: (code, message) => {
            console.error("[HULLBEAT FRAME REJECTED]", code, message);
            if (activeSession.current === session && sdkRunning) void stopLive(lastSensorError ?? { code: (code || 'SDK_RUNTIME_ERROR') as ConsentError['code'], message });
          },
          holdFrameRate: async (label) => await bridge.holdCameraFrameRate?.(label) ?? false,
          onError: (message) => {
            console.error("[HULLBEAT CAMERA ERROR]", message);
            if (activeSession.current === session) void stopLive(lastSensorError ?? { code: 'SDK_RUNTIME_ERROR', message });
          },
        });
        if (!mounted.current || activeSession.current !== session) {
          pump.stop();
          return;
        }
        session.pump = pump;

        session.offError = bridge.onSensorError((error) => {
          if (activeSession.current !== session) return;
          lastSensorError = error;
          if (!error.recoverable) void stopLive(error);
          else if (session.stage !== 'ACTIVE_DIVE') setEqualizationNotice(error.message || 'Waiting for a stronger live signal.');
        });
        session.offFrame = bridge.onBiometricFrame((frame) => {
          if (activeSession.current !== session || session.stage === 'OPENING_CAMERA') return;
          if (session.stage === 'ACTIVE_DIVE') {
            session.optics.observe(frame, session.lowLight || session.backlit);
            return;
          }
          const next = session.tracker.update(frame, session.lowLight);
          if (session.stage === 'RELOCKING') return;
          session.canLaunch = next.canLaunchEarly;
          setEqualizationNotice((notice) => notice === RELOCK_FALLBACK_NOTICE && !next.framingOk ? notice : null);
          setSnapshot(next);
          if (next.readyToDive) enterDive();
        });

        const fastEnough = await pump.ready;
        if (activeSession.current !== session) return;
        if (!fastEnough) {
          await stopLive(LOW_FPS_ERROR);
          return;
        }

        const result = await bridge.startSession(config);
        if (!mounted.current || activeSession.current !== session) {
          pump.stop();
          if (result.ok) void bridge.stopSession().catch(() => {});
          return;
        }
        if (!result.ok) {
          await stopLive({ code: result.code, message: result.message });
          return;
        }
        sdkRunning = true;
        setLiveStream(pump.stream);
        if (baseline) {
          session.stage = 'RELOCKING';
          setDebrief(null);
          setRelockBaseline(baseline);
          setScreen('RELOCKING');
          const startedAt = performance.now();
          const settleRelock = () => {
            if (activeSession.current !== session || session.stage !== 'RELOCKING') return;
            const elapsed = performance.now() - startedAt;
            const next = session.tracker.handOff();
            const decision = getFastRediveDecision(elapsed, next.frame);
            if (decision === 'WAIT') {
              session.relockTimer = window.setTimeout(settleRelock, Math.ceil(FAST_REDIVE_RELOCK_MS - elapsed));
              return;
            }
            session.relockTimer = undefined;
            setRelockBaseline(null);
            if (decision === 'LAUNCH') {
              launchDive(session, { ...next, earThresholds: baseline.earThresholds ?? next.earThresholds });
            } else {
              cachedBaselineRef.current = null;
              session.tracker = new EqualizationTracker();
              session.stage = 'EQUALIZING';
              setEqualizationNotice(RELOCK_FALLBACK_NOTICE);
              setScreen('EQUALIZING');
            }
          };
          session.relockTimer = window.setTimeout(settleRelock, FAST_REDIVE_RELOCK_MS);
        } else {
          session.stage = 'EQUALIZING';
          setScreen('EQUALIZING');
        }
      } catch (error) {
        if (activeSession.current === session) await stopLive({ code: classifyCameraError(error), message: '' });
      }
    } catch {
      if (activeSession.current) await stopLive(START_ERROR);
      else if (mounted.current) {
        setSensorError(START_ERROR);
        if (baseline) setMissionBaseline(null);
      }
    } finally {
      opening.current = false;
      if (mounted.current) setStarting(false);
    }
  }

  function enterDive() {
    const active = activeSession.current;
    if (active?.stage !== 'EQUALIZING' || !active.canLaunch) return;
    const next = active.tracker.handOff();
    cachedBaselineRef.current = createFastRediveBaseline(next.sample?.restingBpm ?? null, next.frame, next.earThresholds);
    launchDive(active, next);
  }

  function launchDive(active: LiveSession, next: Handoff) {
    active.stage = 'ACTIVE_DIVE';
    setApprovedConsent(null);
    setMissionBaseline(null);
    setHandoff(next);
    setScreen('ACTIVE_DIVE');
  }

  async function stopLive(reason: ConsentError | null = null) {
    const active = activeSession.current;
    if (!active) return;
    activeSession.current = null;
    cachedBaselineRef.current = null;
    setLiveStream(null);
    setLightStats(null);
    setHandoff(null);
    setRelockBaseline(null);
    setDebrief(null);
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
      setApprovedConsent(null);
      setMissionBaseline(null);
      setScreen('CONSENT_REQUIRED');
    }
  }

  const releaseCompletedDive = useCallback(() => {
    const active = activeSession.current;
    if (!active) return;
    activeSession.current = null;
    setLiveStream(null);
    terminalRelease.current = (async () => {
      const coaching = summarizeDiveOpticalFeedback(active.optics.counts);
      try {
        const result = await releaseSession(active);
        return { coaching, error: result.ok ? null : { code: result.code, message: result.message } };
      } catch {
        return { coaching, error: RUNTIME_ERROR };
      }
    })();
  }, []);

  async function completeDive(log: DiveSessionLog, synthetic: boolean) {
    if (completing.current) return;
    completing.current = true;
    try {
      if (!synthetic) releaseCompletedDive();
      const released = !synthetic && terminalRelease.current ? await terminalRelease.current : null;
      const error = released?.error ?? null;
      if (!mounted.current) return;
      if (log.levelId === levelId && !synthetic) {
        const next = completeCampaignLevel(progress, levelId, log, log.difficulty ?? difficulty);
        if (next !== progress) {
          saveCampaignProgress(getCampaignStorage(), next);
          setProgress(next);
        }
      }
      setHandoff(null);
      setLogCount(null);
      setStorageStatus(error ? 'Camera released. The desktop sensor session did not confirm shutdown.' : null);
      setDebrief({
        log, synthetic, coaching: released?.coaching ?? null,
        fastBaseline: released && !error ? cachedBaselineRef.current : null,
      });
      setScreen('DEBRIEF');
      if (bridge) {
        try {
          const count = await bridge.listLocalLogCount();
          if (mounted.current && count.ok) setLogCount(count.data);
        } catch {
          if (mounted.current && !error) setStorageStatus('Could not read the saved log count.');
        }
      }
    } finally {
      completing.current = false;
    }
  }

  async function exportDive(log: DiveSessionLog, png: string): Promise<string> {
    if (!bridge) throw new Error('Local export unavailable');
    const result = await bridge.exportDive(log, png);
    if (!result.ok) throw new Error(result.code);
    setLogCount(result.data.savedCount);
    setStorageStatus(null);
    return `Saved dive ${result.data.diveId} · ${result.data.savedCount} local logs.`;
  }

  function returnToConsent() {
    cachedBaselineRef.current = null;
    setApprovedConsent(null);
    setMissionBaseline(null);
    setSensorError(null);
    setRecommendedLevel(null);
    setScreen('CONSENT_REQUIRED');
    setDebrief(null);
  }

  function selectMission(config: ConsentConfig | null, baseline: FastRediveBaseline | null = null) {
    setApprovedConsent(config?.cameraConsentGranted ? config : null);
    setMissionBaseline(baseline);
    setSensorError(null);
    setDebrief(null);
    setScreen('LEVEL_SELECT');
  }

  function launchMission(id: LevelId, mode: MissionMode, nextDifficulty: DifficultyId = difficulty) {
    if (screen !== 'LEVEL_SELECT' || opening.current || !canLaunchMission(mode, approvedConsent)) return;
    setLevelId(id);
    setDifficulty(nextDifficulty);
    setRecommendedLevel(null);
    if (mode === 'live' && approvedConsent) {
      void beginLive(approvedConsent, missionBaseline ?? undefined);
    } else if (mode === 'fixture') {
      setApprovedConsent(null);
      setMissionBaseline(null);
      setScreen('OFFLINE_FIXTURE');
    }
  }

  function launchFromDebrief(id: LevelId, nextDifficulty: DifficultyId = difficulty) {
    if (!debrief || screen !== 'DEBRIEF' || opening.current) return;
    setDifficulty(nextDifficulty);
    if (debrief.synthetic) {
      setLevelId(id);
      setDebrief(null);
      setScreen('OFFLINE_FIXTURE');
    } else if (debrief.fastBaseline) {
      const consent = createApprovedConsent();
      const baseline = debrief.fastBaseline;
      setRecommendedLevel(id);
      setLevelId(id);
      selectMission(consent, baseline);
      void beginLive(consent, baseline);
    } else {
      returnToConsent();
      setRecommendedLevel(id);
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
        setStorageStatus('Could not delete all local logs.');
        const count = await bridge.listLocalLogCount();
        if (mounted.current) setLogCount(count.ok ? count.data : null);
      }
    } catch {
      if (mounted.current) {
        setSensorError(STORE_ERROR);
        setStorageStatus('Could not delete all local logs.');
      }
    } finally {
      deletingFiles.current = false;
      if (mounted.current) setDeleting(false);
    }
  }

  const changeCameraPreset = useCallback((next: CameraPreset) => {
    setCameraPreset(next);
    activeSession.current?.pump?.setPreset(next);
  }, []);

  const capturing = starting || screen === 'EQUALIZING' || screen === 'RELOCKING' || screen === 'ACTIVE_DIVE';
  return <>
    {capturing && <video ref={captureVideoRef} className="hb-hidden-capture" muted playsInline aria-hidden="true" />}
    {screen === 'LEVEL_SELECT' && <LevelSelectScreen progress={progress} difficulty={difficulty} liveApproved={approvedConsent !== null}
      fastLaunch={missionBaseline !== null} starting={starting} sensorError={sensorError} recommendedLevel={recommendedLevel}
      onDifficultyChange={setDifficulty} assistMode={assistMode} onAssistModeChange={toggleAssistMode} onLaunch={launchMission} onBack={returnToConsent}
      onReset={() => setProgress(resetCampaignProgress(getCampaignStorage()))} />}
    {screen === 'EQUALIZING' && <EqualizationScreen snapshot={snapshot} liveStream={liveStream} lowLight={lowLight}
      cameraPreset={cameraPreset} lightStats={lightStats} onCameraPresetChange={changeCameraPreset}
      notice={equalizationNotice} onEnter={enterDive} onAbort={() => { void stopLive(); }} />}
    {screen === 'RELOCKING' && relockBaseline && <FastRediveScreen baseline={relockBaseline}
      notice={equalizationNotice} onCancel={() => { void stopLive(); }} />}
    {screen === 'ACTIVE_DIVE' && handoff && <SonarConsole mode="live" initialSector={1} levelId={levelId} difficulty={difficulty} liveStream={liveStream}
      cameraPreset={cameraPreset} lightStats={lightStats} onCameraPresetChange={changeCameraPreset}
      initialSensor={handoff.sensor} initialSample={handoff.sample} earThresholds={handoff.earThresholds} assistMode={assistMode} onAssistModeChange={toggleAssistMode} onAbort={() => { void stopLive(); }}
      onTerminal={releaseCompletedDive} onComplete={(log) => { void completeDive(log, false); }} />}
    {screen === 'OFFLINE_FIXTURE' &&
      <SonarConsole mode="fixture" initialSector={1} levelId={levelId} difficulty={difficulty} onAbort={() => selectMission(null)}
        onComplete={(log) => { void completeDive(log, true); }} />}
    {screen === 'DEBRIEF' && debrief && <DebriefScreen log={debrief.log} synthetic={debrief.synthetic} logCount={logCount}
      storageStatus={storageStatus} deleting={deleting} onExport={bridge ? exportDive : undefined}
      onDeleteAllLogs={bridge ? () => { void deleteAllLogs(); } : undefined}
      coaching={debrief.coaching} restarting={starting} fastLaunch={debrief.fastBaseline !== null}
      onLaunchLevel={launchFromDebrief} onMissionSelect={() => {
        setRecommendedLevel(null);
        if (debrief.fastBaseline) selectMission(approvedConsent ?? createApprovedConsent(), debrief.fastBaseline);
        else selectMission(!debrief.synthetic ? (approvedConsent ?? createApprovedConsent()) : approvedConsent);
      }}
      onReturnToConsent={returnToConsent} />}
    {screen === 'CONSENT_REQUIRED' && <ConsentScreen starting={starting} deleting={deleting} hasNativeStore={!!bridge}
      logCount={logCount} storageStatus={storageStatus} sensorError={sensorError} onBeginLive={selectMission}
      onDeleteAllLogs={deleteAllLogs} onLaunchFixture={() => selectMission(null)} />}
  </>;
}
