import { CAMPAIGN_LEVELS, type LevelId } from '../engine/campaign';
import { DIFFICULTIES, type DifficultyId } from '../engine/difficulty';
import { ArrowLeft, ArrowRight, Download, Radar, RotateCcw, Trash2, Trophy } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { DiveSessionLog } from '../shared/contracts';
import { getDebriefNavigation } from './debriefNavigation';
import { createSampleDiveLog } from './diveRecorder';
import type { OpticalCoaching } from './fastRedive';
import { InteractiveStripChart } from './InteractiveStripChart';
import { formatDiveDuration, renderStripChartPng, STRIP_HEIGHT, STRIP_WIDTH } from './stripChart';
import './consent.css';
import './debrief.css';

interface DebriefScreenProps {
  log: DiveSessionLog;
  synthetic?: boolean;
  logCount?: number | null;
  storageStatus?: string | null;
  deleting?: boolean;
  restarting?: boolean;
  fastLaunch?: boolean;
  coaching?: OpticalCoaching | null;
  onExport?: (log: DiveSessionLog, png: string) => Promise<string>;
  onDeleteAllLogs?: () => void;
  onLaunchLevel?: (id: LevelId, difficulty: DifficultyId) => void;
  onMissionSelect: () => void;
  onReturnToConsent: () => void;
}

function download(url: string, name: string) {
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  try { link.click(); } finally { link.remove(); }
}

function downloadPair(log: DiveSessionLog, png: string): string {
  const stem = `hullbeat-${log.startedAtIso.replace(/[^a-z0-9-]/gi, '-')}`;
  const json = URL.createObjectURL(new Blob([JSON.stringify(log, null, 2)], { type: 'application/json' }));
  try {
    download(png, `${stem}.png`);
    download(json, `${stem}.json`);
    return 'Requested PNG and JSON downloads.';
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(json), 5000);
  }
}

export function DebriefScreen({
  log, synthetic = false, logCount = null, storageStatus, deleting = false, restarting = false, fastLaunch = false, coaching = null,
  onExport, onDeleteAllLogs, onLaunchLevel, onMissionSelect, onReturnToConsent,
}: DebriefScreenProps) {
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState<{ text: string; error: boolean } | null>(null);
  const nav = getDebriefNavigation(log, synthetic, fastLaunch);
  const busy = exporting || deleting || restarting;
  const replay = nav.replay;
  const nextDiff = nav.nextDifficulty;
  const cleared = Boolean(nextDiff || nav.topDifficultyCleared);
  const currentDiffLabel = DIFFICULTIES[nav.difficulty].label;
  const nextDiffLabel = nextDiff ? DIFFICULTIES[nextDiff].label : null;
  const unranked = synthetic || Boolean(log.assisted || log.unranked);
  const campaignActions = <>
    {replay && onLaunchLevel && <button type="button" disabled={busy}
      aria-describedby={fastLaunch ? 'debrief-fast-consent' : undefined} onClick={() => onLaunchLevel(replay, nav.difficulty)}>
      <RotateCcw size={15} aria-hidden="true" /> Replay Level
    </button>}
    <button type="button" disabled={busy} onClick={onMissionSelect}>
      <Radar size={15} aria-hidden="true" /> Mission Select
    </button>
  </>;

  async function exportChart() {
    if (exporting) return;
    setExporting(true);
    setExportStatus(null);
    try {
      const png = renderStripChartPng(log, { synthetic });
      const text = onExport ? await onExport(log, png) : downloadPair(log, png);
      setExportStatus({ text, error: false });
    } catch {
      setExportStatus({ text: 'Export failed. Check local disk permissions or browser download settings, then retry.', error: true });
    } finally {
      setExporting(false);
    }
  }

  return <main className="manifest-shell debrief-shell">
    <span className="hb-bezel-mark" aria-hidden="true">HB–02 / POST-DIVE DEBRIEF</span>
    <i className="hb-screw hb-screw-nw" aria-hidden="true" /><i className="hb-screw hb-screw-ne" aria-hidden="true" />
    <i className="hb-screw hb-screw-sw" aria-hidden="true" /><i className="hb-screw hb-screw-se" aria-hidden="true" />
    <div className="manifest-screen debrief-screen">
      <header className="manifest-header">
        <div className="manifest-brand">
          <svg className="hb-emblem" viewBox="0 0 40 40" aria-hidden="true">
            <circle cx="20" cy="20" r="17.5" /><circle className="hb-emblem-ring" cx="20" cy="20" r="11" />
            <path d="M5 21h8l3-6 4 12 4-14 3 8h8M20 2v5m0 26v5M2 20h5m26 0h5M20 20l10-10" />
          </svg>
          <h1>HULLBEAT</h1>
          <span className="manifest-badge">POST-DIVE DEBRIEF · {currentDiffLabel.toUpperCase()}{unranked ? ' · UNRANKED' : ''}</span>
        </div>
      </header>

      <div className="debrief-content">
        {cleared && <section className="debrief-unlock" aria-label="Campaign progress">
          <Trophy size={24} aria-hidden="true" />
          <div>
            <h2>{nextDiffLabel ? `Try it on ${nextDiffLabel}` : 'TOUCH GRASS CLEARED'}</h2>
            <p>{nextDiff && replay
              ? `${CAMPAIGN_LEVELS[replay].name} cleared on ${currentDiffLabel}. ${DIFFICULTIES[nextDiff].warning}`
              : `${replay ? CAMPAIGN_LEVELS[replay].name : 'Route'} extracted on Touch Grass. Go outside.`}</p>
          </div>
          <div className="debrief-navigation">
            {nextDiff && replay && onLaunchLevel && <button type="button" className="debrief-next" disabled={busy}
              aria-describedby={nav.launch === 'fast' ? 'debrief-fast-consent' : undefined} onClick={() => onLaunchLevel(replay, nextDiff)}>
              {nav.launch === 'fast' ? `Try ${nextDiffLabel} (Fast Launch)` : nav.launch === 'fixture' ? `Try ${nextDiffLabel} (Offline Fixture)` : `Try ${nextDiffLabel}`}
              <ArrowRight size={16} aria-hidden="true" />
            </button>}
            {campaignActions}
          </div>
        </section>}
        {fastLaunch && <p className="debrief-fast-consent" id="debrief-fast-consent">
          Fast Launch starts a new camera session. Frames stay local and SDK telemetry stays off. Mission Select does not start the camera.
        </p>}
        <dl className="debrief-summary" aria-label="Dive summary">
          <div className="debrief-grade"><dt>Silent Running Grade</dt><dd data-grade={log.silentRunningGrade}>{log.silentRunningGrade}</dd></div>
          <div><dt>Outcome</dt><dd data-outcome={log.outcome}>{log.outcome.replaceAll('_', ' ')}</dd></div>
          <div><dt>Difficulty</dt><dd>{currentDiffLabel}{log.assisted ? ' (Assisted)' : ''}</dd></div>
          <div><dt>Duration</dt><dd>{formatDiveDuration(log.durationSec)}</dd></div>
          <div><dt>Resting BPM</dt><dd>{log.restingBpm ?? '—'}</dd></div>
          <div><dt>Peak ΔBPM</dt><dd>+{log.peakDeltaBpm}</dd></div>
          <div><dt>Events</dt><dd>{log.events.length}</dd></div>
        </dl>
        {log.composure && <section className="debrief-mastery" aria-labelledby="debrief-mastery-title">
          <h2 id="debrief-mastery-title">Composure Mastery <strong>{log.composure.grade}</strong></h2>
          <p>{log.composure.calmSeconds}s calm · {log.composure.silentGates}/{log.levelId ? CAMPAIGN_LEVELS[log.levelId].gateXs.length : 3} silent gates · {log.composure.voiceCaches}/3 voice caches
            {' · '}{log.composure.deepEchoPings} eye-shutter echoes · {log.composure.deadSilentUses} Dead Silent
            {((log.dontLookClears ?? 0) > 0 || (log.dontLookStrikes ?? 0) > 0) && ` · Don't Look ${log.dontLookClears ?? 0} cleared / ${log.dontLookStrikes ?? 0} struck`}
            {(log.flinchCount ?? 0) > 0 && ` · ${log.flinchCount} flinches`}
            {(log.unranked || log.assisted) && ' · UNRANKED'}</p>
          {log.gateSignals && <p className="debrief-signals">
            <b>{synthetic || log.synthetic ? 'Fixture' : unranked ? 'Unranked' : 'SmartSpectra'} · Solved iris steps</b>
            {Object.entries(log.gateSignals).map(([signal, count]) =>
              <span key={signal} data-used={count > 0}>{signal === 'VOICE' ? 'VISUAL SPEECH' : signal} {count}</span>)}
          </p>}
        </section>}
        <InteractiveStripChart key={log.startedAtIso} log={log} synthetic={synthetic} />
        {coaching && <section className="debrief-coaching" aria-labelledby="debrief-coaching-title">
          <h2 id="debrief-coaching-title">Sensor &amp; Posture Note</h2>
          {coaching.needsRecalibration
            ? <ul>{coaching.tips.map((tip) => <li key={tip}>{tip}</li>)}</ul>
            : <p>{fastLaunch ? 'Sensor lock optimal — ready for instant re-dive.' : 'No sustained camera issues detected.'}</p>}
        </section>}
      </div>

      <footer className="manifest-storage debrief-actions">
        <div className="debrief-file-actions">
          <button className="debrief-export" type="button" disabled={exporting || deleting || restarting} onClick={() => { void exportChart(); }}>
            <Download size={16} aria-hidden="true" />{exporting ? 'Exporting…' : 'Export PNG + JSON'}
          </button>
          <span>{STRIP_WIDTH} × {STRIP_HEIGHT} PNG</span>
          <span>Saved local logs: {logCount ?? '—'}</span>
          <button type="button" className="manifest-delete" disabled={!onDeleteAllLogs || !logCount || deleting || exporting || restarting}
            onClick={() => { setExportStatus(null); onDeleteAllLogs?.(); }}>
            <Trash2 size={16} aria-hidden="true" />{deleting ? 'Deleting…' : 'Delete All Local Logs'}</button>
        </div>
        <div className="debrief-navigation">
          {!cleared && campaignActions}
          <button type="button" disabled={exporting || deleting || restarting} onClick={onReturnToConsent}>
            <ArrowLeft size={15} aria-hidden="true" /> {fastLaunch ? 'Re-Calibrate Baseline (30s)' : 'Return to Consent'}
          </button>
        </div>
        {(exportStatus || storageStatus) && <p className="debrief-status" data-error={exportStatus?.error === true} role="status">
          {exportStatus?.text ?? storageStatus}
        </p>}
      </footer>
    </div>
  </main>;
}

export function DebriefPreview() {
  const [log] = useState(createSampleDiveLog);
  const [logCount, setLogCount] = useState<number | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const bridge = window.hullbeat;
  useEffect(() => {
    if (!bridge) return;
    let mounted = true;
    void bridge.listLocalLogCount().then((result) => {
      if (mounted && result.ok) setLogCount(result.data);
    }).catch(() => {});
    return () => { mounted = false; };
  }, [bridge]);

  return <DebriefScreen log={log} synthetic logCount={logCount} storageStatus={status} deleting={deleting}
    onExport={bridge && (async (summary, png) => {
      const result = await bridge.exportDive(summary, png);
      if (!result.ok) throw new Error(result.code);
      setLogCount(result.data.savedCount);
      return `Saved dive ${result.data.diveId} · ${result.data.savedCount} local logs.`;
    })}
    onDeleteAllLogs={bridge && (() => {
      setDeleting(true);
      void bridge.deleteAllLocalLogs().then((result) => {
        if (!result.ok) throw new Error(result.code);
        setLogCount(0);
        setStatus(`Deleted ${result.data} local files.`);
      }).catch(() => setStatus('Could not delete the local logs.')).finally(() => setDeleting(false));
    })}
    onMissionSelect={() => { window.location.search = ''; }}
    onReturnToConsent={() => { window.location.search = ''; }} />;
}
