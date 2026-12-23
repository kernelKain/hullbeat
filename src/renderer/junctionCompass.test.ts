import { describe, expect, it } from 'vitest';
import { CANYON_FORKS } from '../engine/canyonNetwork';
import { createDive } from '../engine/stealthEngine';
import { junctionReadout } from './junctionCompass';

describe('junction compass', () => {
  it('shows the next fork during the approach and omits markers already passed', () => {
    const dive = { ...createDive(), player: { x: 1230, y: 90, z: 0 } };
    expect(junctionReadout(dive)).toMatchObject({
      fork: { distance: 30, north: 'FREIGHTER GRAVEYARD', south: 'WRECK BYPASS', activeSide: null },
      gateDistance: null,
    });
  });

  it('shows an active branch, plus nearby gates and caches on the route', () => {
    const fork = CANYON_FORKS[1]!;
    const x = 1490;
    const dive = { ...createDive(), player: { x, y: fork.southCenterY(x), z: 0 }, activeRoad: fork.south };
    expect(junctionReadout(dive)).toMatchObject({
      fork: { distance: 0, activeSide: 'SOUTH' }, gateDistance: 250, cacheDistance: expect.any(Number),
    });
  });
});
