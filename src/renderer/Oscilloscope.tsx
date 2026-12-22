import { HeartPulse, Waves } from 'lucide-react';
import type { Ref } from 'react';
import type { ConsoleFrame } from './fixtureDive';

interface OscilloscopeProps {
  kind: 'pulse' | 'breath';
  view: ConsoleFrame;
  canvasRef: Ref<HTMLCanvasElement>;
}

export function Oscilloscope({ kind, view, canvasRef }: OscilloscopeProps) {
  const pulse = kind === 'pulse';
  const Icon = pulse ? HeartPulse : Waves;
  const { dive, frame, deltaBpm } = view;
  const lost = dive.status === 'SENSOR_STALE';
  const label = pulse ? 'Pulse' : 'Respiration';
  const value = pulse ? frame.pulseBpm : frame.breathBpm;
  const delta = Math.round(deltaBpm ?? 0);
  const note = lost ? 'SIGNAL OFFLINE' : pulse
    ? deltaBpm === null ? 'NO BASELINE' : `Δ ${delta >= 0 ? '+' : '−'}${Math.abs(delta)} BPM`
    : dive.respiratoryLockPaused ? 'LOCK PAUSED' : frame.breathConf < 45 ? 'LOW CONFIDENCE' : 'BALLAST LOCK';
  return (
    <section className={`hb-scope hb-scope-${kind}`} aria-label={`${label} oscilloscope`}>
      <div className="hb-scope-readout">
        <div className="hb-instrument-label"><Icon size={16} /> <span>{label}</span></div>
        <div className="hb-scope-number"><strong>{lost || value === null ? '—' : Math.round(value)}</strong>
          <span>{pulse ? 'BPM' : 'RPM'}</span></div>
        <div className="hb-scope-note"><i />{note}</div>
      </div>
      <div className="hb-scope-plot"><canvas ref={canvasRef} aria-hidden="true" /></div>
    </section>
  );
}
