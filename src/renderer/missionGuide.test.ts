import { describe, expect, it } from 'vitest';
import { createDive } from '../engine/stealthEngine';
import { MissionGuideTracker } from './missionGuide';

describe('MissionGuideTracker', () => {
  it('waits for exactly 50m of forward or reverse displacement from the initial position', () => {
    const dive = createDive();
    for (const direction of [-1, 1]) {
      const tracker = new MissionGuideTracker(1230);
      expect(tracker.update({ ...dive, player: { x: 1230 + direction * 49.99, y: 180 } }, false)).toMatchObject({
        stepIndex: 0, badge: '01/04', title: 'STEER & THROTTLE',
        instruction: 'Steer with WASD / Arrows. Hold SHIFT for Flank Boost (faster, louder).',
      });
      expect(tracker.update({ ...dive, player: { x: 1230 + direction * 50, y: 180 } }, false)).toMatchObject({
        stepIndex: 1, completed: [true, false, false, false],
      });
    }
  });

  it('advances through ping and decoy to silent running, then only completes on extraction', () => {
    const tracker = new MissionGuideTracker();
    let dive = { ...createDive(), player: { x: 130, y: 0 } };
    expect(tracker.update(dive, false)).toMatchObject({ stepIndex: 1, title: 'ACTIVE SONAR' });
    dive = { ...dive, elapsedMs: 5000, pingUntilMs: 4500 };
    expect(tracker.update(dive, false)).toMatchObject({ stepIndex: 2, title: 'DECOY WHISPER' });
    dive = { ...dive, echo: { x: 130, y: 0, expiresMs: 10_000 } };
    expect(tracker.update(dive, false)).toMatchObject({
      stepIndex: 3, title: 'SILENT RUNNING', completed: [true, true, true, false],
      instruction: 'Use Thermal Plumes (-50% noise), O₂ Vents, Salvage Pods, Torpedoes [E] & Flares [Q] to reach Extraction (3,000m).',
    });
    expect(tracker.update({ ...dive, echo: null, outcome: 'HULL_BREACH' }, false).allComplete).toBe(false);
    expect(tracker.update({ ...dive, echo: null, outcome: 'EXTRACTED' }, false)).toMatchObject({
      stepIndex: 3, badge: '04/04', completed: [true, true, true, true], allComplete: true,
    });
  });

  it.each([
    [true, 'Close eyes 0.5s or press SPACE to fire a 3D sonar shockwave & reveal mines.',
      'Whisper aloud to drop an amber Decoy Echo & lure the Leviathan away.'],
    [false, 'Press SPACE to fire a 3D sonar shockwave & reveal hidden mines & predator.',
      'Press F (or whisper live) to drop an amber Decoy Echo & lure the Leviathan.'],
  ] as const)('describes the correct sonar and decoy inputs for live=%s', (live, ping, whisper) => {
    const tracker = new MissionGuideTracker();
    const dive = { ...createDive(), player: { x: 50, y: 0 } };
    expect(tracker.update(dive, live).instruction).toBe(ping);
    expect(tracker.update({ ...dive, pingUntilMs: 4000 }, live).instruction).toBe(whisper);
  });

  it('credits early actions, keeps the first unfinished step active, and resets at a new spawn', () => {
    const tracker = new MissionGuideTracker();
    const dive = createDive();
    const early = tracker.update({ ...dive, pingUntilMs: 4000, echo: { x: 0, y: 0, expiresMs: 5000 } }, false);
    expect(early).toMatchObject({ stepIndex: 0, completed: [false, true, true, false] });
    expect(tracker.update({ ...dive, player: { x: 121, y: 0 } }, false)).toMatchObject({ stepIndex: 3 });
    expect(early.completed).toEqual([false, true, true, false]);
    tracker.reset(1230);
    expect(tracker.update({ ...dive, player: { x: 1230, y: 90 } }, false)).toMatchObject({
      stepIndex: 0, completed: [false, false, false, false], allComplete: false,
    });
  });
});
