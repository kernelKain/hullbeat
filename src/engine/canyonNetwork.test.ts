import { describe, expect, it } from 'vitest';
import {
  activeRoadAt, CANYON_FORKS, canyonBoundsAt, isInsideCanyon, resolveIslandCollision,
} from './canyonNetwork';

describe('branching canyon topology', () => {
  it('has a navigable pair of roads around one solid island in each sector', () => {
    expect(CANYON_FORKS.map(({ sector, startX, endX }) => [sector, startX, endX])).toEqual([
      [1, 340, 720], [2, 1260, 1680], [3, 2160, 2580],
    ]);
    for (const fork of CANYON_FORKS) {
      const mid = (fork.startX + fork.endX) / 2;
      const north = fork.northCenterY(mid);
      const south = fork.southCenterY(mid);
      const bounds = canyonBoundsAt(mid);
      expect(south - north).toBeGreaterThanOrEqual(170);
      expect(south - north).toBeLessThanOrEqual(210);
      expect(bounds.island!.maxY - bounds.island!.minY).toBeCloseTo(104);
      expect(isInsideCanyon(mid, north, 8)).toBe(true);
      expect(isInsideCanyon(mid, south, 8)).toBe(true);
      expect(isInsideCanyon(mid, fork.islandCenterY(mid))).toBe(false);
      expect(isInsideCanyon(mid, bounds.minY - 1)).toBe(false);
      expect(isInsideCanyon(mid, bounds.maxY + 1)).toBe(false);
    }
  });

  it('widens smoothly and rejoins the original walls at the ends of each fork', () => {
    for (const fork of CANYON_FORKS) {
      const start = canyonBoundsAt(fork.startX);
      const end = canyonBoundsAt(fork.endX);
      const mid = canyonBoundsAt((fork.startX + fork.endX) / 2);
      expect(start.island).toBeNull();
      expect(end.island).toBeNull();
      expect((mid.maxY - mid.minY) - (start.maxY - start.minY)).toBeCloseTo(230);
      expect(canyonBoundsAt(fork.startX + 0.01).minY).toBeCloseTo(start.minY, 1);
      expect(canyonBoundsAt(fork.endX - 0.01).maxY).toBeCloseTo(end.maxY, 1);
    }
  });

  it('reports a road name on each navigable side, not on the island or in the shared approach', () => {
    const fork = CANYON_FORKS[0]!;
    const x = (fork.startX + fork.endX) / 2;
    expect(activeRoadAt(x, fork.northCenterY(x))).toEqual({ side: 'NORTH', name: 'KELP SANCTUARY' });
    expect(activeRoadAt(x, fork.southCenterY(x))).toEqual({ side: 'SOUTH', name: 'SMUGGLER TRENCH' });
    expect(activeRoadAt(x, fork.islandCenterY(x))).toBeNull();
    expect(activeRoadAt(fork.startX, fork.northCenterY(fork.startX))).toBeNull();
  });

  it('keeps the current side on contact and slides along the edge without entering the island', () => {
    const fork = CANYON_FORKS[0]!;
    const x = (fork.startX + fork.endX) / 2;
    const previous = { x, y: fork.southCenterY(x) };
    const attempted = { x, y: fork.islandCenterY(x) - 4 };
    const result = resolveIslandCollision(attempted, { x: 40, y: -30 }, 8, previous);
    expect(result.player.x).toBe(x);
    expect(activeRoadAt(result.player.x, result.player.y)?.side).toBe('SOUTH');
    expect(isInsideCanyon(result.player.x, result.player.y, 8)).toBe(true);
    expect(result.velocity.x).toBeGreaterThan(0);
    expect(Math.hypot(result.velocity.x, result.velocity.y)).toBeLessThanOrEqual(50);

    const across = resolveIslandCollision({ x, y: fork.northCenterY(x) }, { x: 0, y: -400 }, 8, previous);
    expect(activeRoadAt(across.player.x, across.player.y)?.side).toBe('SOUTH');
  });
});
