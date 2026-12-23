import { createCampaignProgress, isCampaignGrade, isLevelUnlocked, LEVEL_IDS,
  type BestGrades, type CampaignProgress, type LevelId } from '../engine/campaign';
import type { ConsentConfig } from '../shared/contracts';

export const CAMPAIGN_STORAGE_KEY = 'hullbeat.campaign.v1';
type CampaignStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export type MissionMode = 'live' | 'fixture';

export function getCampaignStorage(): CampaignStorage | null {
  try { return window.localStorage; } catch { return null; }
}

export function canLaunchMission(progress: CampaignProgress, id: LevelId, mode: MissionMode, consent: ConsentConfig | null): boolean {
  return isLevelUnlocked(progress, id) && (mode === 'fixture' || consent?.cameraConsentGranted === true);
}

export function loadCampaignProgress(storage: CampaignStorage | null): CampaignProgress {
  try {
    const raw = storage?.getItem(CAMPAIGN_STORAGE_KEY);
    if (!raw) return createCampaignProgress();
    const value = JSON.parse(raw);
    if (value?.version !== 1 || !value.completed || typeof value.completed !== 'object' || Array.isArray(value.completed)
        || Object.keys(value.completed).some(key => !LEVEL_IDS.some(id => String(id) === key))) {
      return createCampaignProgress();
    }
    const completed: Partial<Record<LevelId, BestGrades>> = {};
    let gap = false;
    for (const id of LEVEL_IDS) {
      const entry = value.completed[id];
      if (entry === undefined) gap = true;
      else {
        if (gap || !isCampaignGrade(entry?.silentRunning) || !isCampaignGrade(entry?.composure)) return createCampaignProgress();
        completed[id] = { silentRunning: entry.silentRunning, composure: entry.composure };
      }
    }
    return { version: 1, completed };
  } catch {
    return createCampaignProgress();
  }
}

export function saveCampaignProgress(storage: CampaignStorage | null, progress: CampaignProgress): void {
  try { storage?.setItem(CAMPAIGN_STORAGE_KEY, JSON.stringify(progress)); } catch { return; }
}

export function resetCampaignProgress(storage: CampaignStorage | null): CampaignProgress {
  try { storage?.removeItem(CAMPAIGN_STORAGE_KEY); } catch { return createCampaignProgress(); }
  return createCampaignProgress();
}
