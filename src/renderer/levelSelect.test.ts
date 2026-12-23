import { describe, expect, it } from 'vitest';
import { completeCampaignLevel, createCampaignProgress, isLevelUnlocked } from '../engine/campaign';
import { createApprovedConsent } from './consentHelpers';
import { CAMPAIGN_STORAGE_KEY, canLaunchMission, loadCampaignProgress, resetCampaignProgress, saveCampaignProgress } from './levelSelect';

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

describe('mission selection', () => {
  it('requires consent for live launch but keeps the same sequential locks in the fixture', () => {
    const progress = createCampaignProgress();
    const consent = createApprovedConsent(false);
    expect(canLaunchMission(progress, 1, 'live', null)).toBe(false);
    expect(canLaunchMission(progress, 1, 'live', consent)).toBe(true);
    expect(canLaunchMission(progress, 1, 'fixture', null)).toBe(true);
    expect(canLaunchMission(progress, 2, 'live', consent)).toBe(false);
    expect(canLaunchMission(progress, 3, 'fixture', null)).toBe(false);
  });

  it('restores grades and unlocks from storage and resets only campaign progression', () => {
    const storage = memoryStorage();
    storage.setItem('other-app-setting', 'kept');
    const cleared = completeCampaignLevel(createCampaignProgress(), 1, {
      outcome: 'EXTRACTED', silentRunningGrade: 'A', composure: { grade: 'B' },
    });
    saveCampaignProgress(storage, cleared);
    const restored = loadCampaignProgress(storage);
    expect(restored).toEqual(cleared);
    expect(canLaunchMission(restored, 2, 'fixture', null)).toBe(true);
    expect(canLaunchMission(restored, 3, 'fixture', null)).toBe(false);
    expect(resetCampaignProgress(storage)).toEqual(createCampaignProgress());
    expect(loadCampaignProgress(storage)).toEqual(createCampaignProgress());
    expect(storage.getItem('other-app-setting')).toBe('kept');
  });

  it('recovers safely from missing, corrupt, and nonsequential stored progress', () => {
    const storage = memoryStorage();
    for (const value of [null, '{"version":99}', '{', '{"version":1,"completed":{"2":{"silentRunning":"S","composure":"A"}}}']) {
      if (value !== null) storage.setItem(CAMPAIGN_STORAGE_KEY, value);
      const progress = loadCampaignProgress(storage);
      expect([1, 2, 3].map(id => isLevelUnlocked(progress, id as 1 | 2 | 3))).toEqual([true, false, false]);
    }
  });
});
