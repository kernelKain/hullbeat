import { ArrowLeft, Download, RotateCcw, Sun, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { DiveEventType, DiveSessionLog } from '../shared/contracts';
import { createSampleDiveLog } from './diveRecorder';
import type { OpticalCoaching } from './fastRedive';
import { drawStripChart, formatDiveDuration, renderStripChartPng, STRIP_HEIGHT, STRIP_WIDTH } from './stripChart';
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
  onDiveAgain: () => void;
  onReturnToConsent: () => void;
}

const EVENT_LABELS: [DiveEventType, string][] = [
  ['PING', 'Pings'], ['DECOY_WHISPER', 'Whispers'], ['CLOSE_CALL', 'Close calls'], ['DEGRADED', 'Degraded'], ['BREACH', 'Breaches'],
];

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
  onExport, onDeleteAllLogs, onDiveAgain, onReturnToConsent,
}: DebriefScreenProps) {
  const [bright, setBright] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState<{ text: string; error: boolean } | null>(null);
  const drawing = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = drawing.current?.getContext('2d');
    if (ctx) drawStripChart(ctx, log, { synthetic });
  }, [log, synthetic]);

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

  const counts = Object.fromEntries(EVENT_LABELS.map(([type]) => [type, log.events.filter((event) => event.type === type).length]));
  return <main className={`manifest-shell debrief-shell${bright ? ' manifest-bright' : ''}`}>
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
          <h1>HULLBEAT</h1><span className="manifest-badge">POST-DIVE DEBRIEF</span>
        </div>
        <button type="button" className="manifest-bright-button" aria-label="Ring light fill" aria-pressed={bright}
          onClick={() => setBright((value) => !value)}><Sun size={17} aria-hidden="true" /><span>Ring light</span></button>
      </header>

      <div className="debrief-content">
        <dl className="debrief-summary" aria-label="Dive summary">
          <div className="debrief-grade"><dt>Silent Running Grade</dt><dd data-grade={log.silentRunningGrade}>{log.silentRunningGrade}</dd></div>
          <div><dt>Outcome</dt><dd data-outcome={log.outcome}>{log.outcome.replaceAll('_', ' ')}</dd></div>
          <div><dt>Duration</dt><dd>{formatDiveDuration(log.durationSec)}</dd></div>
          <div><dt>Resting BPM</dt><dd>{log.restingBpm ?? '—'}</dd></div>
          <div><dt>Peak ΔBPM</dt><dd>+{log.peakDeltaBpm}</dd></div>
          <div><dt>Events</dt><dd>{log.events.length}</dd></div>
        </dl>
        {log.composure && <section className="debrief-mastery" aria-labelledby="debrief-mastery-title">
          <h2 id="debrief-mastery-title">Composure Mastery <strong>{log.composure.grade}</strong></h2>
          <p>{log.composure.calmSeconds}s calm · {log.composure.silentGates}/3 silent gates · {log.composure.voiceCaches}/3 voice caches
            {' · '}{log.composure.deepEchoPings} eye-shutter echoes · {log.composure.deadSilentUses} Dead Silent</p>
        </section>}
        <figure className="debrief-chart">
          <canvas ref={drawing} width={STRIP_WIDTH} height={STRIP_HEIGHT}
            aria-label="Naval sonar strip chart of the route, events, pulse, and respiration stability" role="img" />
          <figcaption>
            <span>{synthetic ? 'FIXTURE SIMULATION' : 'LOCAL DIVE RECORD'} / {STRIP_WIDTH} × {STRIP_HEIGHT} PNG</span>
            <span>{EVENT_LABELS.map(([type, label]) => `${label} ${counts[type]}`).join(' · ')}</span>
          </figcaption>
        </figure>
        {coaching && <section className="debrief-coaching" aria-labelledby="debrief-coaching-title">
          <h2 id="debrief-coaching-title">Sensor &amp; Posture Note</h2>
          {coaching.needsRecalibration
            ? <ul>{coaching.tips.map((tip) => <li key={tip}>{tip}</li>)}</ul>
            : <p>{fastLaunch ? 'Sensor lock optimal — ready for instant re-dive.' : 'No sustained camera issues detected.'}</p>}
        </section>}
      </div>

      <footer className="manifest-storage debrief-actions">
        {fastLaunch && <p className="debrief-fast-consent" id="debrief-fast-consent">
          Fast Launch grants camera access for this dive. Frames stay local and SDK telemetry stays off.
          Re-calibrating returns to the consent screen.
        </p>}
        <div className="debrief-file-actions">
          <button className="debrief-export" type="button" disabled={exporting || deleting || restarting} onClick={() => { void exportChart(); }}>
            <Download size={16} aria-hidden="true" />{exporting ? 'Exporting…' : 'Export PNG + JSON'}
          </button>
          <span>Saved local logs: {logCount ?? '—'}</span>
          <button type="button" className="manifest-delete" disabled={!onDeleteAllLogs || !logCount || deleting || exporting || restarting}
            onClick={() => { setExportStatus(null); onDeleteAllLogs?.(); }}>
            <Trash2 size={16} aria-hidden="true" />{deleting ? 'Deleting…' : 'Delete All Local Logs'}</button>
        </div>
        <div className="debrief-navigation">
          <button type="button" className={fastLaunch ? 'debrief-fast' : undefined} disabled={exporting || deleting || restarting}
            aria-describedby={fastLaunch ? 'debrief-fast-consent' : undefined} onClick={onDiveAgain}>
            <RotateCcw size={15} aria-hidden="true" />
            {restarting ? 'Opening camera…' : fastLaunch ? 'Dive Again (Fast Launch)' : 'Dive Again'}
          </button>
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
    onDiveAgain={() => { window.location.search = '?fixture=1'; }}
    onReturnToConsent={() => { window.location.search = ''; }} />;
}
