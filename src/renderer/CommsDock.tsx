import { Activity, Eye, ScanFace, Waves, X } from 'lucide-react';
import type { DiveState } from '../engine/stealthEngine';
import type { HudMessage } from './hudMessages';

interface CommsDockProps {
  message: HudMessage | null;
  dive: DiveState;
  onDismissTutorial?: () => void;
}

const SIGNAL_ICONS = [
  { kind: 'PULSE', label: 'Pulse', Icon: Activity },
  { kind: 'BREATH', label: 'Breath', Icon: Waves },
  { kind: 'SPEECH', label: 'Visual speech', Icon: ScanFace },
  { kind: 'SHUTTER', label: 'Eyes', Icon: Eye },
] as const;

const FLASH_MS = 4500;

export function CommsDock({ message, dive, onDismissTutorial }: CommsDockProps) {
  const activeGate = dive.listeningGates.find(g => !g.unlocked && g.id === dive.activeGateId);
  const lock = activeGate?.bioLock;
  const gateProgress = activeGate ? Math.max(activeGate.syncProgress, activeGate.bypassProgress) : 0;

  return (
    <aside className="hb-comms-dock" data-lock={Boolean(lock)} data-tone={message?.tone ?? 'idle'} aria-label="Comms dock">
      <div className="hb-comms-signals" aria-label="Active body signals">
        {SIGNAL_ICONS.map(({ kind, label, Icon }) => {
          const event = dive.signalImpacts[kind];
          const active = Boolean(event && dive.elapsedMs < event.atMs + FLASH_MS);
          return (
            <span key={kind} className="hb-comms-sig" data-signal={kind} data-active={active} title={label}>
              <Icon size={12} aria-hidden="true" />
              <span className="sr-only">{label}</span>
            </span>
          );
        })}
        {lock && <div className="hb-lock-sequence" aria-live="polite">
          {lock.steps.map((step, index) => <span key={index} aria-current={index === lock.index ? 'step' : undefined}
            data-complete={index < lock.index}>{step}</span>)}
        </div>}
        {message?.kind === 'TUTORIAL' && onDismissTutorial && (
          <button type="button" className="hb-comms-dismiss" aria-label="Dismiss tutorial" onClick={onDismissTutorial}>
            <X size={12} aria-hidden="true" />
          </button>
        )}
      </div>
      {message ? (
        <div className="hb-comms-msg" aria-live={message.kind === 'GATE' ? 'off' : 'polite'}>
          <strong>{message.title}</strong>
          <p>{message.body}</p>
        </div>
      ) : (
        <div className="hb-comms-msg hb-comms-idle">
          <strong>{dive.deadSilentActive ? 'DEAD SILENT · 10m' : dive.silentBallastActive ? 'SILENT BALLAST' : `SYNC ${Math.round(dive.calmSync * 100)}%`}</strong>
        </div>
      )}
      {activeGate && (
        <div className="hb-comms-gate-bar" role="progressbar" aria-valuenow={Math.round(gateProgress * 100)} aria-label="Bio-Lock progress">
          <i style={{ width: `${Math.round(gateProgress * 100)}%` }} />
        </div>
      )}
    </aside>
  );
}
