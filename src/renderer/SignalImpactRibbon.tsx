import type { SignalImpactEvent, SignalImpacts } from '../engine/biometricGameplay';

const KINDS = ['PULSE', 'BREATH', 'SPEECH', 'SHUTTER'] as const;
const DISPLAY_MS = 12_000;
const EFFECTS: Record<SignalImpactEvent['effect'], string> = {
  AGGRO_INCREASED: 'PREDATOR ALERTED',
  IRIS_SYNC: 'IRIS UNLOCKING',
  SILENT_BALLAST: 'SILENT BALLAST',
  DEAD_SILENT: 'DEAD SILENT',
  SEARCHLIGHT_EVADED: 'SWEEP EVADED',
  DECOY_DEPLOYED: 'DECOY DEPLOYED',
  VAULT_UNLOCKED: 'VAULT UNLOCKED',
  DEEP_ECHO: 'DEEP ECHO',
  BLACKOUT_REVEALED: 'BLACKOUT REVEALED',
};

export function SignalImpactRibbon({ impacts, elapsedMs }: { impacts: SignalImpacts; elapsedMs: number }) {
  return <section className="hb-impact-ribbon" aria-label="SmartSpectra Signal Impact">
    {KINDS.map(kind => {
      const event = impacts[kind];
      const active = event && elapsedMs < event.atMs + DISPLAY_MS;
      const signal = !active ? kind
        : event.kind === 'PULSE' ? `PULSE +${Math.round(event.deltaBpm)}`
          : event.kind === 'BREATH' && event.effect === 'IRIS_SYNC' ? 'BREATH STEADY'
            : event.kind === 'SPEECH' ? 'VISUAL SPEECH' : event.kind === 'SHUTTER' ? 'EYE SHUTTER' : kind;
      return <div key={kind} data-signal={kind} data-effect={active ? event.effect : undefined}>
        <strong>{signal}</strong><span>{active ? `→ ${EFFECTS[event.effect]}` : '—'}</span>
      </div>;
    })}
  </section>;
}
