import type { LevelId } from '../engine/campaign';
import type { DiveSessionLog } from '../shared/contracts';

export function getDebriefNavigation(log: Pick<DiveSessionLog, 'levelId' | 'outcome'>, synthetic: boolean, fastLaunch: boolean) {
  const replay = log.levelId ?? null;
  const extracted = log.outcome === 'EXTRACTED';
  const next: LevelId | null = !extracted ? null : replay === 1 ? 2 : replay === 2 ? 3 : null;
  return {
    replay,
    next,
    campaignCleared: extracted && replay === 3,
    launch: synthetic ? 'fixture' : fastLaunch ? 'fast' : 'approval',
  } as const;
}
