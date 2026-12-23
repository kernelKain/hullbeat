import { canyonForks } from '../engine/canyonNetwork';
import type { DiveState } from '../engine/stealthEngine';

export function junctionReadout({ player, activeRoad, listeningGates, resonanceCaches, levelId }: Pick<
  DiveState, 'player' | 'activeRoad' | 'listeningGates' | 'resonanceCaches' | 'levelId'
>) {
  const fork = canyonForks(levelId).find((f) => player.x < f.endX && f.startX - player.x <= 370);
  const gate = listeningGates.find((g) => !g.unlocked && g.x - player.x >= -14 && g.x - player.x <= 300);
  const cacheDistance = Math.min(Infinity, ...resonanceCaches.filter((c) => !c.unlocked)
    .map((c) => Math.hypot(c.x - player.x, c.y - player.y)));
  return {
    fork: fork ? {
      distance: Math.max(0, Math.round(fork.startX - player.x)),
      north: fork.north.name,
      south: fork.south.name,
      activeSide: activeRoad?.side ?? null,
    } : null,
    gateDistance: gate ? Math.max(0, Math.round(gate.x - player.x)) : null,
    cacheDistance: cacheDistance <= 220 ? Math.round(cacheDistance) : null,
  };
}
