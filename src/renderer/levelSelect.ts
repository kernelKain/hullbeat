import {
  createCampaignProgress, isCampaignGrade, LEVEL_IDS,
  type BestGrades, type CampaignProgress, type LevelGradesByDifficulty, type LevelId,
} from '../engine/campaign';
import { DEFAULT_DIFFICULTY, DIFFICULTY_IDS, isDifficultyId, type DifficultyId } from '../engine/difficulty';
import type { ConsentConfig } from '../shared/contracts';

export const CAMPAIGN_STORAGE_KEY = 'hullbeat.campaign.v2';
export const LEGACY_CAMPAIGN_STORAGE_KEY = 'hullbeat.campaign.v1';
type CampaignStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export type MissionMode = 'live' | 'fixture';

export function getCampaignStorage(): CampaignStorage | null {
  try { return window.localStorage; } catch { return null; }
}

export function canLaunchMission(mode: MissionMode, consent: ConsentConfig | null): boolean {
  return mode === 'fixture' || consent?.cameraConsentGranted === true;
}

function parseBestGrades(entry: unknown): BestGrades | null {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const candidate = entry as Record<string, unknown>;
  if (!isCampaignGrade(candidate.silentRunning) || !isCampaignGrade(candidate.composure)) return null;
  return { silentRunning: candidate.silentRunning, composure: candidate.composure };
}

function parseV2(raw: string): CampaignProgress | null {
  try {
    const value = JSON.parse(raw);
    if (value?.version !== 2 || !value.completed || typeof value.completed !== 'object' || Array.isArray(value.completed)
        || Object.keys(value.completed).some((key) => !LEVEL_IDS.some((id) => String(id) === key))) {
      return null;
    }
    const completed: Partial<Record<LevelId, LevelGradesByDifficulty>> = {};
    for (const id of LEVEL_IDS) {
      const levelEntry = value.completed[id];
      if (levelEntry === undefined) continue;
      if (!levelEntry || typeof levelEntry !== 'object' || Array.isArray(levelEntry)) return null;
      const byDiff: Partial<Record<DifficultyId, BestGrades>> = {};
      for (const [key, entry] of Object.entries(levelEntry)) {
        if (!isDifficultyId(key)) return null;
        const parsed = parseBestGrades(entry);
        if (!parsed) return null;
        byDiff[key] = parsed;
      }
      if (Object.keys(byDiff).length > 0) completed[id] = byDiff;
    }
    return { version: 2, completed };
  } catch {
    return null;
  }
}

function migrateV1(raw: string): CampaignProgress | null {
  try {
    const value = JSON.parse(raw);
    if (value?.version !== 1 || !value.completed || typeof value.completed !== 'object' || Array.isArray(value.completed)
        || Object.keys(value.completed).some((key) => !LEVEL_IDS.some((id) => String(id) === key))) {
      return null;
    }
    const completed: Partial<Record<LevelId, LevelGradesByDifficulty>> = {};
    for (const id of LEVEL_IDS) {
      const entry = value.completed[id];
      if (entry === undefined) continue;
      const parsed = parseBestGrades(entry);
      if (!parsed) return null;
      completed[id] = { [DEFAULT_DIFFICULTY]: parsed };
    }
    return { version: 2, completed };
  } catch {
    return null;
  }
}

export function loadCampaignProgress(storage: CampaignStorage | null): CampaignProgress {
  try {
    const rawV2 = storage?.getItem(CAMPAIGN_STORAGE_KEY);
    if (rawV2 !== null && rawV2 !== undefined) {
      const parsed = parseV2(rawV2);
      if (parsed) return parsed;
    }
    const rawV1 = storage?.getItem(LEGACY_CAMPAIGN_STORAGE_KEY);
    if (rawV1) {
      const migrated = migrateV1(rawV1);
      if (migrated) return migrated;
    }
    return createCampaignProgress();
  } catch {
    return createCampaignProgress();
  }
}

export function saveCampaignProgress(storage: CampaignStorage | null, progress: CampaignProgress): void {
  try { storage?.setItem(CAMPAIGN_STORAGE_KEY, JSON.stringify(progress)); } catch { return; }
}

export function resetCampaignProgress(storage: CampaignStorage | null): CampaignProgress {
  const empty = createCampaignProgress();
  // Write an empty v2 record rather than removing v2 so legacy v1 stays intact without re-migrating.
  saveCampaignProgress(storage, empty);
  return empty;
}

export function hasAnySavedGrades(progress: CampaignProgress): boolean {
  return LEVEL_IDS.some((id) => DIFFICULTY_IDS.some((diff) => Boolean(progress.completed[id]?.[diff])));
}
