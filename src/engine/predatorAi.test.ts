import { describe, expect, it } from 'vitest';
import { centerY, spawnPredator, stepPredator } from './predatorAi';

describe('predator AI', () => {
  const player = { x: 560, y: 60 };
  const step = { dtMs: 50, elapsedMs: 50, sector: 1, player, ringR: 65, echo: null } as const;

  it('extends effective detection radius when pulse rises without changing the input sonar ring', () => {
    const p = spawnPredator(1);
    const input = { ...step, player: { x: p.x + 96, y: p.y }, ringR: 72 };
    expect(stepPredator(p, { ...input, deltaBpm: 4 }).state).toBe('PATROL');
    expect(stepPredator(p, { ...input, deltaBpm: 12 }).state).toBe('INVESTIGATE_ECHO');
  });

  it('pursues at least 15% faster at +12 BPM than at +4 BPM', () => {
    const target = { x: 660, y: 60 };
    const p = { ...spawnPredator(1), state: 'HUNT' as const, target, loudMs: 1600 };
    const input = { ...step, player: target, ringR: 200 };
    const calm = stepPredator(p, { ...input, deltaBpm: 4 });
    const panic = stepPredator(p, { ...input, deltaBpm: 12 });
    expect(panic.x - p.x).toBeGreaterThan((calm.x - p.x) * 1.15);
  });

  it('detects a moving or lit sub in the sweeping cone but spares unlit stationary and Dead Silent subs', () => {
    const p = spawnPredator(2);
    const input = { ...step, sector: 2 as const, elapsedMs: 0, player: { x: p.x - 68, y: p.y, z: 0 },
      ringR: 30, searchlightEnabled: true, playerMoving: false, playerLit: true };
    const lit = stepPredator(p, input);
    expect(lit).toMatchObject({ state: 'INVESTIGATE_ECHO', searchlight: { contact: 'DETECTED' } });
    expect(stepPredator(p, { ...input, playerLit: false, playerMoving: true }).searchlight?.contact).toBe('DETECTED');
    expect(stepPredator(p, { ...input, playerLit: false }).searchlight?.contact).toBe('CLEAR');
    expect(stepPredator(p, { ...input, deadSilent: true, playerMoving: true }).searchlight?.contact).toBe('EVADED');
    expect(stepPredator(p, { ...input, player: { ...input.player, y: p.y + 85 } }).searchlight?.contact).toBe('CLEAR');
    expect(stepPredator(p, { ...input, searchlightEnabled: false }).searchlight).toBeUndefined();
    expect(stepPredator(p, { ...input, elapsedMs: 1600 }).searchlight?.headingRad).not.toBe(lit.searchlight?.headingRad);
  });

  it('spawns per sector and patrols around home without changing its interest target', () => {
    expect(spawnPredator(2)).toMatchObject({ x: 1500, y: 60, state: 'PATROL', target: null });
    expect(centerY(250)).toBeCloseTo(90);
    const home = Object.freeze(spawnPredator(1));
    const moved = stepPredator(home, { ...step, ringR: 30, elapsedMs: 3500 });
    expect(moved).toMatchObject({ state: 'PATROL', target: null });
    expect(moved.x).toBeGreaterThan(home.x);
    expect(moved.y).toBeLessThan(home.y);
    expect(Math.hypot(moved.x - home.x, moved.y - home.y)).toBeCloseTo(1.9);
    expect(home.x).toBe(500);
  });

  it('investigates, hunts after 1.5 seconds loud, retreats after 3 seconds quiet, then patrols', () => {
    let predator = spawnPredator(1);
    let elapsedMs = 0;
    function advance(steps: number, ringR: number) {
      for (let i = 0; i < steps; i += 1) {
        elapsedMs += 50;
        predator = stepPredator(predator, { ...step, elapsedMs, ringR });
      }
      return predator;
    }

    expect(advance(1, 65)).toMatchObject({ state: 'INVESTIGATE_ECHO', target: player });
    expect(advance(28, 65).state).toBe('INVESTIGATE_ECHO');
    expect(advance(1, 65).state).toBe('HUNT');
    expect(advance(59, 30).state).toBe('HUNT');
    expect(advance(1, 30).state).toBe('RETREAT');
    expect(advance(40, 30)).toMatchObject({ state: 'PATROL', target: null, quietMs: 0 });
  });

  it('holds the first investigation point and resets pursuit timers through interruptions', () => {
    let predator = stepPredator(spawnPredator(1), { ...step, dtMs: 1450 });
    const movedPlayer = { x: 565, y: 65 };
    expect(predator).toMatchObject({ state: 'INVESTIGATE_ECHO', target: player, loudMs: 1450 });
    predator = stepPredator(predator, { ...step, player: movedPlayer, ringR: 30 });
    expect(predator).toMatchObject({ target: player, loudMs: 0, quietMs: 50 });
    predator = stepPredator(predator, { ...step, player: movedPlayer, dtMs: 1450 });
    expect(predator).toMatchObject({ state: 'INVESTIGATE_ECHO', target: player, quietMs: 0 });
    expect(stepPredator(predator, { ...step, player: movedPlayer })).toMatchObject({
      state: 'HUNT', target: movedPlayer,
    });
  });

  it('ignores echoes outside hearing range', () => {
    const home = spawnPredator(1);
    expect(stepPredator(home, { ...step, ringR: 30, echo: { x: 781, y: 60 } })).toMatchObject({
      state: 'PATROL', target: null,
    });
    expect(stepPredator(home, { ...step, ringR: 30, echo: { x: 780, y: 60 } })).toMatchObject({
      state: 'INVESTIGATE_ECHO', target: { x: 780, y: 60 },
    });
  });

  it('lets a fresh audible echo override a hunt and clears pursuit timers', () => {
    const hunting = Object.freeze({
      ...spawnPredator(1), state: 'HUNT' as const, target: Object.freeze(player), loudMs: 1800, quietMs: 50,
    });
    const echo = Object.freeze({ x: 490, y: 60 });
    const investigating = stepPredator(hunting, { ...step, echo });
    expect(investigating).toMatchObject({
      x: 497.1, state: 'INVESTIGATE_ECHO', target: echo, loudMs: 0, quietMs: 0,
    });
    expect(investigating.target).not.toBe(echo);
    expect(stepPredator(investigating, { ...step, player: { x: 570, y: 60 } })?.target).toEqual(echo);
  });

  it('ignores invalid time and stops exactly at its target rather than overshooting', () => {
    const home = spawnPredator(1);
    expect(stepPredator(home, { ...step, dtMs: -1 })).toBe(home);
    expect(stepPredator(home, { ...step, elapsedMs: Number.NaN })).toBe(home);
    expect(stepPredator(home, { ...step, echo: { x: 499, y: 60 } })).toMatchObject({ x: 499, y: 60 });
  });

  it('forces RETREAT while stunned and ignores player noise until stun clears', () => {
    const hunting = { ...spawnPredator(1), x: 560, y: 60, state: 'HUNT' as const, target: player, loudMs: 2000, quietMs: 0 };
    const stunned = stepPredator(hunting, { ...step, ringR: 220, stunMs: 5000 });
    expect(stunned.state).toBe('RETREAT');
    expect(stunned.target).toBeNull();
    expect(stunned.x).toBeLessThan(hunting.x);
  });

  it('distracts and slows a hunting predator when a bright countermeasure flare is nearby', () => {
    const hunting = { ...spawnPredator(1), x: 580, y: 60, state: 'HUNT' as const, target: { x: 640, y: 60 }, loudMs: 2000, quietMs: 0 };
    const flare = { x: 500, y: 60 };
    const distracted = stepPredator(hunting, { ...step, player: { x: 640, y: 60 }, ringR: 120, flare });
    expect(distracted.state).toBe('INVESTIGATE_ECHO');
    expect(distracted.target).toEqual(flare);
    expect(distracted.x).toBeLessThan(hunting.x);
    expect(hunting.x - distracted.x).toBeLessThan(69 * 0.05);
  });

  it('triggers a close-range ambush lunge speed burst during HUNT', () => {
    const nearPredator = { ...spawnPredator(1), x: 500, y: 60, state: 'HUNT' as const, target: { x: 560, y: 60 }, loudMs: 2000, quietMs: 0 };
    const farPredator = { ...spawnPredator(1), x: 350, y: 60, state: 'HUNT' as const, target: { x: 560, y: 60 }, loudMs: 2000, quietMs: 0 };
    const nearStep = stepPredator(nearPredator, { ...step, player: { x: 560, y: 60 }, ringR: 120 });
    const farStep = stepPredator(farPredator, { ...step, player: { x: 560, y: 60 }, ringR: 120 });
    expect(nearStep.x - nearPredator.x).toBeGreaterThan((farStep.x - farPredator.x) * 1.15);
  });

  it('uses a 60 m hearing threshold so 67 m cruise is heard and 44 m calm cruise is unheard (B8)', () => {
    const p = spawnPredator(1);
    const near = { ...step, player: { x: p.x + 62, y: p.y } };
    expect(stepPredator(p, { ...near, ringR: 44 }).state).toBe('PATROL');
    expect(stepPredator(p, { ...near, ringR: 59.9 }).state).toBe('PATROL');
    expect(stepPredator(p, { ...near, ringR: 60 }).state).toBe('INVESTIGATE_ECHO');
    expect(stepPredator(p, { ...near, ringR: 67 }).state).toBe('INVESTIGATE_ECHO');
  });
});
