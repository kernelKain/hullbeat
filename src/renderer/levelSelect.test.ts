import { describe, expect, it } from 'vitest';
import { completeCampaignLevel, createCampaignProgress, getBestGrades } from '../engine/campaign';
import { createApprovedConsent } from './consentHelpers';
import {
  CAMPAIGN_STORAGE_KEY, canLaunchMission, LEGACY_CAMPAIGN_STORAGE_KEY,
  loadCampaignProgress, resetCampaignProgress, saveCampaignProgress,
} from './levelSelect';

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

describe('mission selection', () => {
  it('does not save an explicitly unranked extraction even without an assist flag', () => {
    const progress = createCampaignProgress();
    expect(completeCampaignLevel(progress, 1, {
      outcome: 'EXTRACTED', silentRunningGrade: 'S', unranked: true,
    })).toEqual(progress);
  });
  it('opens all missions and still requires consent for live launch', () => {
    const consent = createApprovedConsent(false);
    expect(canLaunchMission('live', null)).toBe(false);
    expect(canLaunchMission('live', consent)).toBe(true);
    expect(canLaunchMission('fixture', null)).toBe(true);
  });

  it('saves and restores grades per level and difficulty under v2 and resets cleanly', () => {
    const storage = memoryStorage();
    storage.setItem('other-app-setting', 'kept');
    const first = completeCampaignLevel(createCampaignProgress(), 3, {
      outcome: 'EXTRACTED', silentRunningGrade: 'A', composure: { grade: 'S' },
    }, 'touch_grass');
    saveCampaignProgress(storage, first);
    const restored = loadCampaignProgress(storage);
    expect(restored).toEqual(first);
    expect(getBestGrades(restored, 3, 'touch_grass')).toEqual({ silentRunning: 'A', composure: 'S' });
    expect(resetCampaignProgress(storage)).toEqual(createCampaignProgress());
    expect(loadCampaignProgress(storage)).toEqual(createCampaignProgress());
    expect(storage.getItem('other-app-setting')).toBe('kept');
  });

  it('migrates v1 grades into tryhard while leaving v1 untouched in storage', () => {
    const storage = memoryStorage();
    const legacy = JSON.stringify({
      version: 1,
      completed: { 1: { silentRunning: 'A', composure: 'B' }, 2: { silentRunning: 'S', composure: 'A' } },
    });
    storage.setItem(LEGACY_CAMPAIGN_STORAGE_KEY, legacy);
    const migrated = loadCampaignProgress(storage);
    expect(getBestGrades(migrated, 1, 'tryhard')).toEqual({ silentRunning: 'A', composure: 'B' });
    expect(getBestGrades(migrated, 2, 'tryhard')).toEqual({ silentRunning: 'S', composure: 'A' });
    expect(storage.getItem(LEGACY_CAMPAIGN_STORAGE_KEY)).toBe(legacy);
    // Resetting clears v2 and does not re-import v1 or delete v1.
    resetCampaignProgress(storage);
    expect(loadCampaignProgress(storage)).toEqual(createCampaignProgress());
    expect(storage.getItem(LEGACY_CAMPAIGN_STORAGE_KEY)).toBe(legacy);
  });

  it('recovers safely from missing or corrupt v2 storage', () => {
    const storage = memoryStorage();
    for (const value of [null, '{"version":99}', '{', '{"version":2,"completed":{"1":{"bogus":{"silentRunning":"S","composure":"A"}}}}']) {
      if (value !== null) storage.setItem(CAMPAIGN_STORAGE_KEY, value);
      expect(loadCampaignProgress(storage)).toEqual(createCampaignProgress());
    }
  });
});
