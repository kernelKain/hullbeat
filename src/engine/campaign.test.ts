import { describe, expect, it } from 'vitest';
import { CAMPAIGN_LEVELS, completeCampaignLevel, countClearedLevels, createCampaignProgress, getBestGrades } from './campaign';

const clear = { outcome: 'EXTRACTED', silentRunningGrade: 'A', composure: { grade: 'B' } } as const;
const levels = [1, 2, 3] as const;

describe('campaign', () => {
  it('defines three open missions with distinct terrain layouts, predator tuning, and no fixed difficulty tags', () => {
    expect(levels.map(id => {
      const { name, lengthM } = CAMPAIGN_LEVELS[id];
      return [name, lengthM];
    })).toEqual([
      ['THE SUNLIT SHELF', 3600],
      ['THE SUNKEN GRAVEYARD', 4400],
      ['THE HADAL CALDERA', 5200],
    ]);
    const defs = levels.map(id => CAMPAIGN_LEVELS[id]);
    for (const level of defs) {
      expect('difficulty' in level).toBe(false);
      expect([...level.gateXs, ...level.checkpointXs].every(x => x > 0 && x < level.lengthM)).toBe(true);
      expect(level.forks.every((fork, i) => fork.startX < fork.endX && fork.endX < level.lengthM
        && (!i || level.forks[i - 1]!.endX < fork.startX))).toBe(true);
    }
    for (const values of [
      defs.map(level => level.forks.length), defs.map(level => level.gateXs.length),
      defs.map(level => level.predatorSpeed), defs.map(level => level.searchlightSectors.join(',')),
      defs.map(level => level.checkpointXs.join(',')), defs.map(level => level.blackouts.length),
    ]) expect(new Set<string | number>(values).size).toBe(3);
  });

  it('records extractions on any level and difficulty independently while ignoring failed or assisted runs', () => {
    const fresh = createCampaignProgress();
    expect(completeCampaignLevel(fresh, 3, { ...clear, outcome: 'HULL_BREACH' }, 'touch_grass')).toBe(fresh);
    expect(completeCampaignLevel(fresh, 2, { ...clear, assisted: true }, 'tryhard')).toBe(fresh);
    expect(completeCampaignLevel(fresh, 2, { ...clear, synthetic: true }, 'tryhard')).toBe(fresh);
    const caldera = completeCampaignLevel(fresh, 3, clear, 'no_mercy');
    expect(getBestGrades(caldera, 3, 'no_mercy')).toEqual({ silentRunning: 'A', composure: 'B' });
    expect(getBestGrades(caldera, 3, 'tryhard')).toBeUndefined();
    expect(countClearedLevels(caldera, 'no_mercy')).toBe(1);
    expect(countClearedLevels(caldera, 'tryhard')).toBe(0);
    expect(countClearedLevels(caldera)).toBe(1);
  });

  it('keeps the two best grades independently per level and difficulty across repeated extractions', () => {
    const first = completeCampaignLevel(createCampaignProgress(), 1, clear, 'tryhard');
    const second = completeCampaignLevel(first, 1, { ...clear, silentRunningGrade: 'C', composure: { grade: 'S' } }, 'tryhard');
    expect(getBestGrades(second, 1, 'tryhard')).toEqual({ silentRunning: 'A', composure: 'S' });
    const third = completeCampaignLevel(second, 1, { ...clear, silentRunningGrade: 'S', composure: { grade: 'C' } }, 'tryhard');
    expect(getBestGrades(third, 1, 'tryhard')).toEqual({ silentRunning: 'S', composure: 'S' });
  });
});
