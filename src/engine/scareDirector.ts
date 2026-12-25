import type { PredatorState } from '../shared/contracts';
import { DEFAULT_DIFFICULTY, DIFFICULTIES, type DifficultyId } from './difficulty';
import type { Sector } from './predatorAi';

export type ScareEventType =
  | 'AMBUSH_LUNGE'
  | 'SILHOUETTE_PASS'
  | 'BROWNOUT_FLICKER'
  | 'HULL_CREAK_STING'
  | 'BIOMETRIC_FEAR_CALLOUT';

export type ScareStinger = 'ambush' | 'silhouette' | 'brownout';

export interface ScareDirectorInput {
  nowMs: number;
  sector: Sector;
  predatorState: PredatorState;
  predatorDist: number;
  hull: number;
  oxygen: number;
  deltaBpm: number | null;
  breathStd: number | null;
  reducedMotion: boolean;
  difficulty?: DifficultyId;
  active: boolean;
}

export interface ScareEvent {
  type: Exclude<ScareEventType, 'BIOMETRIC_FEAR_CALLOUT'>;
  stinger: ScareStinger;
  intensity: number;
  strobeFlash: boolean;
  label: string;
}

export interface BiometricFearCallout {
  type: 'BIOMETRIC_FEAR_CALLOUT';
  label: string;
  deltaRiseBpm: number;
  expiresMs: number;
}

export interface ScareSnapshot {
  triggered: ScareEvent | null;
  callout: BiometricFearCallout | null;
  shakeIntensity: number;
  brownoutFactor: number;
  silhouetteProgress: number | null;
  redAlertAlpha: number;
  bannerText: string | null;
}

interface FearWindow {
  untilMs: number;
  baselineDeltaBpm: number;
  baselineBreathStd: number;
  emitted: boolean;
}

const AMBUSH_RANGE = 70;
const AMBUSH_COOLDOWN_MS = 18_000;
const AMBUSH_DURATION_MS = 1200;
const SILHOUETTE_MIN_DIST = 220;
const SILHOUETTE_DURATION_MS = 2800;
const BROWNOUT_COOLDOWN_MS = 22_000;
const BROWNOUT_DURATION_MS = 2200;
const CREAK_COOLDOWN_MS = 28_000;
const GLOBAL_SPACING_MS = 4000;
const FEAR_WINDOW_MS = 5000;
const CALLOUT_DURATION_MS = 4000;

const IDLE_SNAPSHOT: ScareSnapshot = {
  triggered: null,
  callout: null,
  shakeIntensity: 0,
  brownoutFactor: 1,
  silhouetteProgress: null,
  redAlertAlpha: 0,
  bannerText: null,
};

export class ScareDirector {
  private lastScareMs = -Infinity;
  private lastAmbushMs = -Infinity;
  private lastBrownoutMs = -Infinity;
  private lastCreakMs = -Infinity;
  private ambushUntilMs = -Infinity;
  private brownoutStartMs = -Infinity;
  private brownoutUntilMs = -Infinity;
  private silhouetteStartMs = -Infinity;
  private silhouetteUntilMs = -Infinity;
  private activeBanner: { text: string; untilMs: number } | null = null;
  private activeCallout: BiometricFearCallout | null = null;
  private fearWindow: FearWindow | null = null;
  private readonly silhouetteSectors = new Set<2 | 3>();

  reset(): void {
    this.lastScareMs = -Infinity;
    this.lastAmbushMs = -Infinity;
    this.lastBrownoutMs = -Infinity;
    this.lastCreakMs = -Infinity;
    this.ambushUntilMs = -Infinity;
    this.brownoutStartMs = -Infinity;
    this.brownoutUntilMs = -Infinity;
    this.silhouetteStartMs = -Infinity;
    this.silhouetteUntilMs = -Infinity;
    this.activeBanner = null;
    this.activeCallout = null;
    this.fearWindow = null;
    this.silhouetteSectors.clear();
  }

  update(input: ScareDirectorInput): ScareSnapshot {
    if (!input.active || !Number.isFinite(input.nowMs)) return IDLE_SNAPSHOT;
    const { nowMs, sector, predatorState, predatorDist, hull, oxygen, deltaBpm, breathStd, reducedMotion } = input;

    if (this.activeCallout && nowMs >= this.activeCallout.expiresMs) this.activeCallout = null;
    if (this.activeBanner && nowMs >= this.activeBanner.untilMs) this.activeBanner = null;

    // 1. Evaluate post-scare biometric response window (within 5s of a scare)
    if (this.fearWindow) {
      if (nowMs > this.fearWindow.untilMs) {
        this.fearWindow = null;
      } else if (!this.fearWindow.emitted) {
        const bpmRise = deltaBpm !== null && Number.isFinite(deltaBpm)
          ? Math.round(deltaBpm - this.fearWindow.baselineDeltaBpm)
          : 0;
        const breathSpiked = breathStd !== null && Number.isFinite(breathStd)
          && breathStd >= 0.45 && breathStd - this.fearWindow.baselineBreathStd >= 0.25;
        if (bpmRise >= 4 || breathSpiked) {
          const label = bpmRise >= 4 && breathSpiked
            ? `FEAR SPIKE +${bpmRise} BPM — BREATH SPIKE`
            : bpmRise >= 4
              ? `FEAR SPIKE +${bpmRise} BPM — STEADY BREATHING`
              : 'BREATH SPIKE DETECTED — STEADY BALLAST';
          this.activeCallout = {
            type: 'BIOMETRIC_FEAR_CALLOUT',
            label,
            deltaRiseBpm: Math.max(0, bpmRise),
            expiresMs: nowMs + CALLOUT_DURATION_MS,
          };
          this.fearWindow.emitted = true;
        }
      }
    }

    // 2. Check eligible scare triggers (fair cooldowns + global spacing)
    let triggered: ScareEvent | null = null;
    const diffSpec = DIFFICULTIES[input.difficulty ?? DEFAULT_DIFFICULTY];
    const isCalm = deltaBpm !== null && Number.isFinite(deltaBpm) && deltaBpm <= 4;
    const effectiveGap = Math.max(GLOBAL_SPACING_MS, Math.round(diffSpec.scareGapMs * (isCalm ? 0.72 : 1)));
    const strength = diffSpec.scareStrength;
    const globalReady = nowMs - this.lastScareMs >= effectiveGap;

    if (predatorState === 'HUNT' && Number.isFinite(predatorDist) && predatorDist < AMBUSH_RANGE
        && nowMs - this.lastAmbushMs >= AMBUSH_COOLDOWN_MS) {
      const baseIntensity = Math.max(0.65, Math.min(1, 1 - predatorDist / 100));
      const intensity = Math.max(0.45, Math.min(1, baseIntensity * Math.min(1.15, 0.35 + strength)));
      triggered = {
        type: 'AMBUSH_LUNGE',
        stinger: 'ambush',
        intensity,
        strobeFlash: !reducedMotion,
        label: 'CONTACT CLOSE — LEVIATHAN LUNGE',
      };
      this.lastAmbushMs = nowMs;
      this.ambushUntilMs = nowMs + AMBUSH_DURATION_MS;
    } else if (globalReady && (sector === 2 || sector === 3)
        && !this.silhouetteSectors.has(sector)
        && Number.isFinite(predatorDist) && predatorDist > SILHOUETTE_MIN_DIST) {
      triggered = {
        type: 'SILHOUETTE_PASS',
        stinger: 'silhouette',
        intensity: Math.min(1, 0.72 * Math.max(0.5, strength)),
        strobeFlash: false,
        label: 'UNIDENTIFIED SHADOW ACROSS FLOODLIGHTS',
      };
      this.silhouetteSectors.add(sector);
      this.silhouetteStartMs = nowMs;
      this.silhouetteUntilMs = nowMs + SILHOUETTE_DURATION_MS;
    } else if (globalReady && (hull <= 1 || (deltaBpm !== null && Number.isFinite(deltaBpm) && deltaBpm >= 12))
        && nowMs - this.lastBrownoutMs >= BROWNOUT_COOLDOWN_MS) {
      triggered = {
        type: 'BROWNOUT_FLICKER',
        stinger: 'brownout',
        intensity: hull <= 1 ? 0.9 : 0.7,
        strobeFlash: !reducedMotion,
        label: hull <= 1 ? 'HULL CRITICAL — FLOODLIGHT BROWNOUT' : 'ELEVATED PULSE — BULKHEAD POWER DIP',
      };
      this.lastBrownoutMs = nowMs;
      this.brownoutStartMs = nowMs;
      this.brownoutUntilMs = nowMs + BROWNOUT_DURATION_MS;
    } else if (globalReady && sector >= 2 && (hull <= 2 || oxygen < 35)
        && nowMs - this.lastCreakMs >= CREAK_COOLDOWN_MS) {
      triggered = {
        type: 'HULL_CREAK_STING',
        stinger: 'silhouette',
        intensity: 0.45,
        strobeFlash: false,
        label: 'DEEP PRESSURE GROAN — STAY CALM',
      };
      this.lastCreakMs = nowMs;
    }

    if (triggered) {
      this.lastScareMs = nowMs;
      this.activeBanner = { text: triggered.label, untilMs: nowMs + 3200 };
      this.fearWindow = {
        untilMs: nowMs + FEAR_WINDOW_MS,
        baselineDeltaBpm: deltaBpm !== null && Number.isFinite(deltaBpm) ? deltaBpm : 0,
        baselineBreathStd: breathStd !== null && Number.isFinite(breathStd) ? breathStd : 0,
        emitted: false,
      };
    }

    // 3. Compute continuous visual output parameters for 3D scene & HUD
    let shakeIntensity = 0;
    if (!reducedMotion && nowMs < this.ambushUntilMs) {
      shakeIntensity = Math.max(0, (this.ambushUntilMs - nowMs) / AMBUSH_DURATION_MS) * 0.85 * Math.min(1.15, 0.35 + strength);
    } else if (!reducedMotion && nowMs < this.brownoutUntilMs) {
      shakeIntensity = Math.max(0, (this.brownoutUntilMs - nowMs) / BROWNOUT_DURATION_MS) * 0.25;
    }

    let brownoutFactor = 1;
    if (nowMs < this.brownoutUntilMs) {
      if (reducedMotion) {
        brownoutFactor = 0.62;
      } else {
        const phase = (nowMs - this.brownoutStartMs) / 95;
        const flicker = Math.abs(Math.sin(phase * 3.1) * Math.cos(phase * 1.7));
        brownoutFactor = 0.22 + flicker * 0.58;
      }
    }

    const silhouetteProgress = nowMs >= this.silhouetteStartMs && nowMs < this.silhouetteUntilMs
      ? Math.max(0, Math.min(1, (nowMs - this.silhouetteStartMs) / SILHOUETTE_DURATION_MS))
      : null;

    let redAlertAlpha = 0;
    if (!reducedMotion) {
      if (nowMs < this.ambushUntilMs) {
        redAlertAlpha = Math.max(0, (this.ambushUntilMs - nowMs) / AMBUSH_DURATION_MS) * 0.45;
      } else if (nowMs < this.brownoutUntilMs) {
        redAlertAlpha = (0.2 + 0.15 * Math.sin((nowMs - this.brownoutStartMs) / 140));
      }
    }

    return {
      triggered,
      callout: this.activeCallout,
      shakeIntensity,
      brownoutFactor,
      silhouetteProgress,
      redAlertAlpha,
      bannerText: this.activeCallout?.label ?? this.activeBanner?.text ?? null,
    };
  }
}
