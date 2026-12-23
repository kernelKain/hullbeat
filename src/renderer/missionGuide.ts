import type { DiveState } from '../engine/stealthEngine';

export interface MissionGuideState {
  stepIndex: 0 | 1 | 2 | 3;
  completed: [boolean, boolean, boolean, boolean];
  allComplete: boolean;
  title: string;
  instruction: string;
  badge: string;
}

const STEPS = [
  ['STEER & THROTTLE', 'Steer with WASD / Arrows. Hold SHIFT for Flank Boost (faster, louder).'],
  ['ACTIVE SONAR', 'Press SPACE to fire a 3D sonar shockwave & reveal hidden mines & predator.',
    'Close eyes 0.5s or press SPACE to fire a 3D sonar shockwave & reveal mines.'],
  ['DECOY WHISPER', 'Press F (or whisper live) to drop an amber Decoy Echo & lure the Leviathan.',
    'Whisper aloud to drop an amber Decoy Echo & lure the Leviathan away.'],
  ['SILENT RUNNING', 'Use Thermal Plumes (-50% noise), O₂ Vents, Salvage Pods, Torpedoes [E] & Flares [Q] to reach Extraction (3,000m).'],
] as const;

export class MissionGuideTracker {
  private completed: MissionGuideState['completed'] = [false, false, false, false];

  constructor(private startX = 0) {}

  reset(startX: number): void {
    this.startX = startX;
    this.completed = [false, false, false, false];
  }

  update(dive: DiveState, liveMode: boolean): MissionGuideState {
    const done = this.completed;
    done[0] ||= Math.abs(dive.player.x - this.startX) >= 50;
    done[1] ||= dive.pingUntilMs > 0;
    done[2] ||= dive.echo !== null;
    done[3] ||= dive.outcome === 'EXTRACTED';
    const stepIndex = !done[0] ? 0 : !done[1] ? 1 : !done[2] ? 2 : 3;
    const [title, fixtureInstruction, liveInstruction] = STEPS[stepIndex];
    return {
      stepIndex, completed: [...done], allComplete: done.every(Boolean), title,
      instruction: (liveMode && liveInstruction) || fixtureInstruction,
      badge: `0${stepIndex + 1}/04`,
    };
  }
}
