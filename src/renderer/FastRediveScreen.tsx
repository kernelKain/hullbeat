import { X } from 'lucide-react';
import { FAST_REDIVE_RELOCK_MS, type FastRediveBaseline } from './fastRedive';
import './consent.css';
import './equalization.css';

export function FastRediveScreen({ baseline, notice, onCancel }: {
  baseline: FastRediveBaseline;
  notice: string | null;
  onCancel: () => void;
}) {
  return <main className="manifest-shell">
    <span className="hb-bezel-mark" aria-hidden="true">HB–02 / DIVE-BELL RE-LOCK</span>
    <div className="manifest-screen fast-redive-screen">
      <section className="manifest-approval fast-redive-card" aria-labelledby="fast-redive-title">
        <p className="manifest-kicker"><span /> PRESSURE CHECK / FAST LAUNCH</p>
        <h2 id="fast-redive-title">Re-locking dive bell</h2>
        <p role="status">Checking camera framing for 2.5 seconds. Live readings will refresh in the dive.</p>
        <div className="fast-redive-meter" aria-hidden="true">
          <span style={{ animationDuration: `${FAST_REDIVE_RELOCK_MS}ms` }} />
        </div>
        <p>Previous baseline: {Math.round(baseline.restingBpm)} BPM
          {baseline.breathBpm !== null && ` · ${Math.round(baseline.breathBpm)} RPM`}</p>
        {notice && <p role="status">{notice}</p>}
        <button type="button" onClick={onCancel}><X size={15} aria-hidden="true" /> Cancel and release camera</button>
      </section>
    </div>
  </main>;
}
