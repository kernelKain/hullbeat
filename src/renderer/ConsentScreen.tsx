import { ChevronRight, CircleAlert, Database, Eye, LockKeyhole, Radio, Radar, ShieldCheck, Trash2, Video } from 'lucide-react';
import { useState } from 'react';
import { DEFAULT_CONSENT_CONFIG, type ConsentConfig, type SensorErrorEvent } from '../shared/contracts';
import { createApprovedConsent, describeSensorError } from './consentHelpers';
import './console.css';
import './consent.css';

type ConsentError = Pick<SensorErrorEvent, 'code' | 'message'>;

interface ConsentScreenProps {
  starting: boolean;
  deleting: boolean;
  hasNativeStore: boolean;
  logCount: number | null;
  storageStatus: string | null;
  sensorError: ConsentError | null;
  onBeginLive: (config: ConsentConfig) => void;
  onLaunchFixture: () => void;
  onDeleteAllLogs: () => void;
}

const DISCLOSURES = [
  { Icon: Video, name: 'Camera-only capture', text: 'Live play uses your webcam only. Hullbeat does not request or access your microphone.' },
  { Icon: LockKeyhole, name: 'Local-only frame processing', text: 'Raw camera frames are processed in local RAM. They are never saved to disk or uploaded.' },
  { Icon: Radio, name: 'Telemetry off by default', text: 'Presage SmartSpectra telemetry stays off unless you explicitly opt in for this dive.' },
  { Icon: ShieldCheck, name: 'Non-Medical Interactive Game', text: 'Non-medical interactive game only — Hullbeat does not diagnose, treat, or evaluate any health condition.' },
  { Icon: CircleAlert, name: 'Flashing-Image & Horror Warning', text: 'Dives include sudden floodlight flickers, ambush alerts, and "Don\'t Look" encounters. Enable Reduced Motion in the console (or OS settings) to remove flashes and camera shake.' },
  { Icon: Eye, name: 'Expressions & Flinch (Off by Default)', text: 'Optional facial expression tracking (FEAR/SURPRISE flinch counter) stays disabled by default until verified on live camera.' },
] as const;

export function ConsentScreen({
  starting, deleting, hasNativeStore, logCount, storageStatus, sensorError,
  onBeginLive, onLaunchFixture, onDeleteAllLogs,
}: ConsentScreenProps) {
  const [cameraConsent, setCameraConsent] = useState(false);
  const [enableTelemetry, setEnableTelemetry] = useState(DEFAULT_CONSENT_CONFIG.enableTelemetry);
  const guidance = sensorError ? describeSensorError(sensorError.code, sensorError.message) : null;

  return (
    <main className="manifest-shell">
      <span className="hb-bezel-mark" aria-hidden="true">HB–02 / PRE-DIVE MANIFEST</span>
      <i className="hb-screw hb-screw-nw" aria-hidden="true" /><i className="hb-screw hb-screw-ne" aria-hidden="true" />
      <i className="hb-screw hb-screw-sw" aria-hidden="true" /><i className="hb-screw hb-screw-se" aria-hidden="true" />
      <div className="manifest-screen">
        <header className="manifest-header">
          <div className="manifest-brand">
            <svg className="hb-emblem" viewBox="0 0 40 40" aria-hidden="true">
              <circle cx="20" cy="20" r="17.5" />
              <circle className="hb-emblem-ring" cx="20" cy="20" r="11" />
              <path d="M5 21h8l3-6 4 12 4-14 3 8h8M20 2v5m0 26v5M2 20h5m26 0h5M20 20l10-10" />
            </svg>
            <h1>HULLBEAT</h1>
            <span className="manifest-badge">PRE-DIVE MANIFEST</span>
          </div>
        </header>

        <div className="manifest-content">
          <section aria-labelledby="manifest-intro">
            <p className="manifest-kicker"><span /> 01 / SENSOR DISCLOSURES</p>
            <h2 id="manifest-intro">Permission to dive.</h2>
            <p className="manifest-intro">Live play responds to your pulse, breathing, speech movements, and eye closure.
              Review what the sensors use before you enter the water.</p>
            <ul className="manifest-disclosures">
              {DISCLOSURES.map(({ Icon, name, text }) => (
                <li key={name}>
                  <Icon size={19} aria-hidden="true" />
                  <div><h3>{name}</h3><p>{text}</p></div>
                </li>
              ))}
            </ul>
          </section>

          <form className="manifest-approval" aria-labelledby="manifest-approval-title" onSubmit={(event) => {
            event.preventDefault();
            if (cameraConsent && !starting) onBeginLive(createApprovedConsent(enableTelemetry));
          }}>
            <p className="manifest-kicker"><span /> 02 / AUTHORIZATION</p>
            <h2 id="manifest-approval-title">Choose your dive</h2>
            <p>Approve live play or browse missions for an offline dive. The camera stays off until you launch a live mission.</p>
            {guidance && <div className="manifest-error" role="alert">
              <CircleAlert size={18} aria-hidden="true" />
              <div><strong>{guidance.title}</strong><p>{guidance.detail}</p><p>{guidance.action}</p></div>
            </div>}
            <label className="manifest-check">
              <input type="checkbox" name="cameraConsentGranted" checked={cameraConsent} required
                onChange={(event) => setCameraConsent(event.currentTarget.checked)} />
              <span><strong>I consent to camera access for this dive.</strong><small>Required for live play</small></span>
            </label>
            <label className="manifest-check manifest-optional">
              <input type="checkbox" name="enableTelemetry" checked={enableTelemetry}
                onChange={(event) => setEnableTelemetry(event.currentTarget.checked)} />
              <span><strong>Opt in to Presage SmartSpectra telemetry (OFF by default)</strong>
                <small>Optional — leave unchecked for local-only telemetry OFF (recommended)</small></span>
            </label>
            <div className="manifest-actions">
              <button className="manifest-begin" type="submit" disabled={!cameraConsent || starting}>
                <Eye size={17} aria-hidden="true" /> Continue to Mission Select <ChevronRight size={17} aria-hidden="true" />
              </button>
              <button className="manifest-offline" type="button" disabled={starting} onClick={onLaunchFixture}>
                <Radar size={17} aria-hidden="true" /> Browse Offline Missions
              </button>
            </div>
          </form>
        </div>

        <footer className="manifest-storage" aria-label="Local dive storage">
          <div className="manifest-storage-copy"><Database size={19} aria-hidden="true" /><div>
            <strong>Saved local dive logs: {logCount ?? '—'}</strong>
            <p>{hasNativeStore ? 'Only exported dive summaries and charts are stored.' : 'Local storage is available in the desktop app.'}</p>
            {storageStatus && <p role="status" className="manifest-storage-status">{storageStatus}</p>}
          </div></div>
          <button type="button" className="manifest-delete" disabled={deleting || logCount === null || logCount === 0 || !hasNativeStore}
            onClick={onDeleteAllLogs}><Trash2 size={16} aria-hidden="true" /> {deleting ? 'Deleting…' : 'Delete All Local Logs'}</button>
        </footer>
      </div>
    </main>
  );
}
