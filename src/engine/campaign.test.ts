import { describe, expect, it } from 'vitest';
import { CAMPAIGN_LEVELS, completeCampaignLevel, createCampaignProgress, isLevelUnlocked } from './campaign';

const clear = { outcome: 'EXTRACTED', silentRunningGrade: 'A', composure: { grade: 'B' } } as const;
const levels = [1, 2, 3] as const;
const unlocked = (progress: ReturnType<typeof createCampaignProgress>) => levels.filter(id => isLevelUnlocked(progress, id));

describe('campaign', () => {
  it('defines three missions with different terrain layouts, predator tuning, and objectives', () => {
    expect(levels.map(id => {
      const { name, difficulty, lengthM } = CAMPAIGN_LEVELS[id];
      return [name, difficulty, lengthM];
    })).toEqual([
      ['THE SUNLIT SHELF', 'Easy', 3600],
      ['THE SUNKEN GRAVEYARD', 'Medium', 4400],
      ['THE HADAL CALDERA', 'Hard', 5200],
    ]);
    const defs = levels.map(id => CAMPAIGN_LEVELS[id]);
    for (const values of [
      defs.map(level => level.forks.length), defs.map(level => level.gateXs.length),
      defs.map(level => level.predatorSpeed), defs.map(level => level.searchlightSectors.join(',')),
      defs.map(level => level.checkpointXs.join(',')), defs.map(level => level.blackouts.length),
    ]) expect(new Set<string | number>(values).size).toBe(3);
    for (const level of defs) {
      expect([...level.gateXs, ...level.checkpointXs].every(x => x > 0 && x < level.lengthM)).toBe(true);
      expect(level.forks.every((fork, i) => fork.startX < fork.endX && fork.endX < level.lengthM
        && (!i || level.forks[i - 1]!.endX < fork.startX))).toBe(true);
    }
  });

  it('only advances one mission after extraction and refuses locked or failed results', () => {
    const fresh = createCampaignProgress();
    expect(unlocked(fresh)).toEqual([1]);
    expect(completeCampaignLevel(fresh, 2, clear)).toBe(fresh);
    expect(completeCampaignLevel(fresh, 1, { ...clear, outcome: 'HULL_BREACH' })).toBe(fresh);
    const shelf = completeCampaignLevel(fresh, 1, clear);
    expect(unlocked(shelf)).toEqual([1, 2]);
    const graveyard = completeCampaignLevel(shelf, 2, clear);
    expect(unlocked(graveyard)).toEqual([1, 2, 3]);
    expect(unlocked(completeCampaignLevel(graveyard, 3, clear))).toEqual([1, 2, 3]);
  });

  it('keeps the two best grades independently across repeated extractions', () => {
    const first = completeCampaignLevel(createCampaignProgress(), 1, clear);
    const second = completeCampaignLevel(first, 1, { ...clear, silentRunningGrade: 'C', composure: { grade: 'S' } });
    expect(second.completed[1]).toEqual({ silentRunning: 'A', composure: 'S' });
    const third = completeCampaignLevel(second, 1, { ...clear, silentRunningGrade: 'S', composure: { grade: 'C' } });
    expect(third.completed[1]).toEqual({ silentRunning: 'S', composure: 'S' });
  });
});
