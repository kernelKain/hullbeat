export const DIFFICULTY_IDS = ['casual', 'tryhard', 'no_mercy', 'skill_issue', 'touch_grass'] as const;
export type DifficultyId = typeof DIFFICULTY_IDS[number];

export interface DifficultySpec {
  label: string;
  warning: string;
  predatorSpeed: number;
  hearingBonusM: number;
  hull: number;
  retries: number;
  oxygenBurn: number;
  signalsPerGate: number;
  signalWindowMs: number;
  pulseAlertBpm: number;
  dontLookCount: number;
  scareGapMs: number;
  scareStrength: number;
}

export const DEFAULT_DIFFICULTY: DifficultyId = 'tryhard';

export const DIFFICULTIES: Readonly<Record<DifficultyId, DifficultySpec>> = {
  casual: {
    label: 'Casual',
    warning: 'One camera gesture per gate. Ramming costs one hull plate in Assist or Fixture only.',
    predatorSpeed: 0.8,
    hearingBonusM: -20,
    hull: 4,
    retries: 2,
    oxygenBurn: 0.7,
    signalsPerGate: 1,
    signalWindowMs: 10_000,
    pulseAlertBpm: 15,
    dontLookCount: 0,
    scareGapMs: 8000,
    scareStrength: 0.4,
  },
  tryhard: {
    label: 'Tryhard',
    warning: 'Pair a camera gesture with calm pulse or steady breathing at each gate. One checkpoint retry.',
    predatorSpeed: 1,
    hearingBonusM: 0,
    hull: 3,
    retries: 1,
    oxygenBurn: 1,
    signalsPerGate: 2,
    signalWindowMs: 8000,
    pulseAlertBpm: 12,
    dontLookCount: 1,
    scareGapMs: 5000,
    scareStrength: 0.6,
  },
  no_mercy: {
    label: 'No Mercy',
    warning: 'Two signals per gate, sharper hearing, and faster oxygen burn.',
    predatorSpeed: 1.15,
    hearingBonusM: 25,
    hull: 2,
    retries: 1,
    oxygenBurn: 1.25,
    signalsPerGate: 2,
    signalWindowMs: 6500,
    pulseAlertBpm: 9,
    dontLookCount: 1,
    scareGapMs: 4000,
    scareStrength: 0.8,
  },
  skill_issue: {
    label: 'Skill Issue',
    warning: 'Zero checkpoint retries, three signals per gate, and relentless hunts.',
    predatorSpeed: 1.3,
    hearingBonusM: 50,
    hull: 2,
    retries: 0,
    oxygenBurn: 1.5,
    signalsPerGate: 3,
    signalWindowMs: 5500,
    pulseAlertBpm: 7,
    dontLookCount: 2,
    scareGapMs: 3000,
    scareStrength: 0.9,
  },
  touch_grass: {
    label: 'Touch Grass',
    warning: 'Technically possible. Go outside.',
    predatorSpeed: 1.5,
    hearingBonusM: 90,
    hull: 1,
    retries: 0,
    oxygenBurn: 1.9,
    signalsPerGate: 4,
    signalWindowMs: 4500,
    pulseAlertBpm: 5,
    dontLookCount: 3,
    scareGapMs: 2500,
    scareStrength: 1,
  },
};

export function isDifficultyId(value: unknown): value is DifficultyId {
  return typeof value === 'string' && DIFFICULTY_IDS.some((id) => id === value);
}

export function nextDifficulty(id: DifficultyId): DifficultyId | null {
  const index = DIFFICULTY_IDS.indexOf(id);
  return index >= 0 && index + 1 < DIFFICULTY_IDS.length ? DIFFICULTY_IDS[index + 1]! : null;
}
