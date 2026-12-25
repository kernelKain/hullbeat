import { HOLD_MS, lockSignalPrompt } from '../engine/bioLock';
import { DIFFICULTIES } from '../engine/difficulty';
import type { DiveState } from '../engine/stealthEngine';
import type { MissionGuideState } from './missionGuide';

export type HudMessageKind = 'DANGER' | 'GATE' | 'PICKUP' | 'TUTORIAL' | 'RADIO';
export type HudMessageTone = 'danger' | 'warn' | 'good' | 'info';

export interface HudMessage {
  readonly kind: HudMessageKind;
  readonly tone: HudMessageTone;
  readonly title: string;
  readonly body: string;
}

export interface HudMessageInput {
  readonly dive: DiveState;
  readonly assistActive?: boolean;
  readonly deltaBpm?: number | null;
  readonly breathBpm?: number | null;
  readonly scareBanner: string | null;
  readonly guide: MissionGuideState;
  readonly showTutorial: boolean;
  readonly radioText: string | null;
  readonly pushFps?: number | null;
  readonly renderFps?: number | null;
  readonly pulseConf?: number | null;
  readonly lost?: boolean;
  readonly nowMs?: number;
}

const PICKUP_WINDOW_MS = 2500;
const GATE_PROMPT_RANGE_M = 220;

export function pickHudMessage(input: HudMessageInput): HudMessage | null {
  const { dive, scareBanner, guide, showTutorial, radioText, pushFps, renderFps, pulseConf, lost } = input;
  const elapsed = dive.elapsedMs;
  const assist = input.assistActive ?? dive.assisted;

  // 1. DANGER (highest priority)
  if (dive.dontLook.phase === 'WARN') {
    return {
      kind: 'DANGER',
      tone: 'danger',
      title: "DON'T LOOK — SHUT YOUR EYES NOW",
      body: assist ? 'Hold [SPACE] or close both eyes — Leviathan eye approaching glass.' : 'Close both eyes now — Leviathan eye crossing the viewport.',
    };
  }
  if (dive.dontLook.phase === 'PASS') {
    const pct = Math.round(dive.dontLook.progress * 100);
    return {
      kind: 'DANGER',
      tone: 'danger',
      title: `EYES SHUT · DON'T LOOK (${pct}%)`,
      body: assist ? 'Keep [SPACE] held or eyes closed (UNRANKED).' : 'Keep both eyes shut — opening >180 ms triggers a lunge.',
    };
  }
  if (dive.dontLook.phase === 'STRIKE') {
    return {
      kind: 'DANGER',
      tone: 'danger',
      title: 'YOU LOOKED · -1 HULL PLATE',
      body: 'Leviathan locked on and initiated a hunt.',
    };
  }
  if (dive.dontLook.phase === 'CLEAR') {
    return {
      kind: 'PICKUP',
      tone: 'good',
      title: 'CONTACT PASSED · EYES CLEAR',
      body: 'The Leviathan moved past the viewport. Safe to open your eyes.',
    };
  }
  if (dive.predator.searchlight?.contact === 'DETECTED') {
    return {
      kind: 'DANGER',
      tone: 'danger',
      title: 'SEARCHLIGHT CONTACT',
      body: 'Stop moving or hold breath to drop lights and evade.',
    };
  }
  if (scareBanner) {
    return {
      kind: 'DANGER',
      tone: 'danger',
      title: 'THREAT ALERT',
      body: scareBanner,
    };
  }
  if (dive.faceBlind) {
    return {
      kind: 'DANGER',
      tone: 'danger',
      title: 'FACE LOST · +60m NOISE',
      body: 'Center your face in the camera to stop blind noise.',
    };
  }
  const active = dive.listeningGates.find(g => !g.unlocked && g.id === dive.activeGateId);
  if (active) {
    const lock = active.bioLock;
    const wanted = lock.steps[lock.index]!;
    const percent = Math.floor(100 * lock.heldMs / HOLD_MS[wanted]);
    const shortcut = assist && wanted === 'VOICE' ? ' [F]' : assist && wanted === 'EYES' ? ' [SPACE]' : '';
    const ram = assist && dive.difficulty === 'casual' ? ' · ram -1 hull' : '';
    const alarm = dive.gateAlarmUntilMs > elapsed ? ' · ALARM' : '';
    let action = lockSignalPrompt(wanted);
    if (wanted === 'PULSE' && input.deltaBpm != null) {
      const delta = input.deltaBpm;
      action = `Pulse ${delta > 0 ? '+' : ''}${delta.toFixed(1)} · target ≤ +${DIFFICULTIES[dive.difficulty].pulseAlertBpm} BPM (2.5s)`;
    } else if (wanted === 'BREATH' && input.breathBpm != null) {
      action = `Steady ${input.breathBpm.toFixed(1)} · target ≤ 16/min (3s)`;
    }
    return {
      kind: 'GATE', tone: 'warn',
      title: `BIO-LOCK ${lock.index + 1}/${lock.steps.length} · ${(lock.leftMs / 1000).toFixed(1)}s${alarm}`,
      body: lock.missingSignalMs > 0 ? `${wanted} lost · switching to gesture`
        : `${action}${shortcut} · ${percent}%${ram}`,
    };
  }
  if (dive.gateAlarmUntilMs > elapsed) {
    return {
      kind: 'DANGER',
      tone: 'danger',
      title: 'BIO-LOCK ALARM · +180m',
      body: 'Gate burst alerted the Leviathan.',
    };
  }
  if (dive.blackout && dive.blackout.reveal === 'NONE') {
    return {
      kind: 'DANGER',
      tone: 'danger',
      title: 'BLACKOUT ZONE',
      body: 'Close eyes 0.5s to fire Deep Echo wireframe.',
    };
  }
  if (dive.predator.state === 'HUNT') {
    return {
      kind: 'DANGER',
      tone: 'danger',
      title: 'LEVIATHAN HUNTING',
      body: 'Silence throttle, change depth, or drop flare [Q].',
    };
  }
  if (!lost && typeof renderFps === 'number' && Number.isFinite(renderFps) && renderFps > 0 && renderFps < 25) {
    return {
      kind: 'DANGER',
      tone: 'warn',
      title: `APP SLOW (${Math.round(renderFps)} FPS)`,
      body: '3D frame time is high — resolution is scaling down automatically.',
    };
  }
  if (!lost && typeof pushFps === 'number' && Number.isFinite(pushFps) && pushFps > 0 && pushFps < 15) {
    return {
      kind: 'DANGER',
      tone: 'warn',
      title: `WEBCAM SLOW (${Math.round(pushFps)} FPS)`,
      body: 'Webcam hardware is delivering slow frames — check lighting exposure or USB load.',
    };
  }
  if (!lost && typeof pulseConf === 'number' && Number.isFinite(pulseConf) && pulseConf > 0 && pulseConf < 40) {
    return {
      kind: 'DANGER',
      tone: 'warn',
      title: `LOW PULSE CONF (${Math.round(pulseConf)}%)`,
      body: 'Face a steady light; calm O₂ bonus is paused below 40%.',
    };
  }

  // 2. BIO-LOCK GATE REQUEST
  const approachingGate = dive.listeningGates.find(
    (g) => !g.unlocked && g.x - dive.player.x > -24 && g.x - dive.player.x <= GATE_PROMPT_RANGE_M,
  );
  if (approachingGate) {
    const dist = Math.max(0, Math.round(approachingGate.x - dive.player.x));
    const lock = approachingGate.bioLock;
    const wanted = lock.steps[lock.index];
    const stepTag = `${Math.min(lock.index + 1, lock.steps.length)}/${lock.steps.length}`;
    return {
      kind: 'GATE',
      tone: 'warn',
      title: `BIO-LOCK ${stepTag} · ${dist}m`,
      body: wanted ? `Approach · ${lock.steps.join(' → ')}` : 'Gate unsealing — align and pass through.',
    };
  }

  // 3. PICKUP / TACTICAL EVENT
  if (dive.lastRespawnMs > 0 && elapsed - dive.lastRespawnMs < PICKUP_WINDOW_MS) {
    return {
      kind: 'PICKUP',
      tone: 'warn',
      title: 'CHECKPOINT RESTORED',
      body: `${dive.checkpointRetries} ${dive.checkpointRetries === 1 ? 'retry' : 'retries'} remaining.`,
    };
  }
  if (dive.lastSupplyMs > 0 && elapsed - dive.lastSupplyMs < PICKUP_WINDOW_MS) {
    return {
      kind: 'PICKUP',
      tone: 'good',
      title: 'SUPPLY & O₂ BEACON',
      body: '+30% O₂ · +1 HULL · +1 TORP',
    };
  }
  if (dive.lastCheckpointMs > 0 && elapsed - dive.lastCheckpointMs < PICKUP_WINDOW_MS) {
    return {
      kind: 'PICKUP',
      tone: 'good',
      title: 'CHECKPOINT SAVED',
      body: `${dive.checkpointRetries} ${dive.checkpointRetries === 1 ? 'retry' : 'retries'} armed.`,
    };
  }
  if (dive.lastCacheUnlockMs > 0 && elapsed - dive.lastCacheUnlockMs < PICKUP_WINDOW_MS) {
    return {
      kind: 'PICKUP',
      tone: 'good',
      title: 'VOICE CACHE UNLOCKED',
      body: '+1 TORP · +1 FLARE',
    };
  }
  if (dive.leviathanStunMs > 0) {
    return {
      kind: 'PICKUP',
      tone: 'good',
      title: 'LEVIATHAN STUNNED',
      body: 'Clear the sector while predator retreats.',
    };
  }
  if (dive.predator.searchlight?.contact === 'EVADED') {
    return {
      kind: 'PICKUP',
      tone: 'good',
      title: 'SWEEP EVADED',
      body: 'Floodlights cut — unseen in beam.',
    };
  }

  // 4. TUTORIAL (only shown on first dive unless dismissed)
  if (showTutorial && !guide.allComplete) {
    return {
      kind: 'TUTORIAL',
      tone: 'info',
      title: `[${guide.badge}] ${guide.title}`,
      body: guide.instruction,
    };
  }

  // 5. RADIO CAPTION
  if (radioText) {
    return {
      kind: 'RADIO',
      tone: 'info',
      title: 'HB–02 RADIO',
      body: radioText,
    };
  }

  return null;
}
