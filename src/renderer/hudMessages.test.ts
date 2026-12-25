import { describe, expect, it } from 'vitest';
import { createDive } from '../engine/stealthEngine';
import { pickHudMessage } from './hudMessages';
import type { MissionGuideState } from './missionGuide';

const guide: MissionGuideState = {
  stepIndex: 0,
  completed: [false, false, false, false],
  allComplete: false,
  title: 'STEER & THROTTLE',
  instruction: 'W/S throttle · A/D steer.',
  badge: '01/04',
};

describe('pickHudMessage', () => {
  it('shows measured pulse against the difficulty target, not just a generic calm instruction', () => {
    const base = createDive(0, 1, 'tryhard');
    const gate = base.listeningGates[0]!;
    const dive = { ...base, activeGateId: gate.id, listeningGates: [
      { ...gate, bioLock: { ...gate.bioLock, index: 1 } },
    ] };
    const message = pickHudMessage({ dive, guide, scareBanner: null, radioText: null, showTutorial: false, deltaBpm: 14 });
    expect(message?.body).toContain('+14');
    expect(message?.body).toContain('+12');
  });
  it('keeps an engaged lock actionable during alarms and low FPS', () => {
    const base = createDive(0, 1);
    const gate = base.listeningGates[0]!;
    const dive = { ...base, activeGateId: gate.id, gateAlarmUntilMs: 5000,
      player: { x: gate.x - 20, y: gate.apertureY, z: 0 },
      listeningGates: [{ ...gate, bioLock: { ...gate.bioLock, heldMs: 250, leftMs: 3700 } }] };
    const message = pickHudMessage({ dive, guide, scareBanner: null, radioText: null, showTutorial: false, renderFps: 18 });
    expect(message?.title).toContain('3.7s');
    expect(message?.body).toContain('50%');
    expect(message?.body).not.toContain('ram');
  });
  it('returns one message prioritizing danger > gate > pickup > tutorial > radio', () => {
    const base = createDive(0, 1, 'tryhard');
    const gate = base.listeningGates[0]!;
    const nearGate = {
      ...base,
      elapsedMs: 5000,
      lastSupplyMs: 4500,
      player: { x: gate.x - 60, y: gate.apertureY, z: 0 },
    };

    // Searchlight danger beats gate, pickup, tutorial, and radio
    const searchlightDive = {
      ...nearGate,
      predator: {
        ...nearGate.predator,
        searchlight: { headingRad: 0, range: 120, halfAngleRad: 0.3, altitude: 0, contact: 'DETECTED' as const },
      },
    };
    expect(pickHudMessage({
      dive: searchlightDive, scareBanner: null, guide, showTutorial: true, radioText: 'Radio line',
    })).toMatchObject({ kind: 'DANGER', title: 'SEARCHLIGHT CONTACT' });

    // Gate beats pickup, tutorial, and radio
    expect(pickHudMessage({
      dive: nearGate, scareBanner: null, guide, showTutorial: true, radioText: 'Radio line',
    })?.kind).toBe('GATE');

    // Pickup beats tutorial and radio when no danger or nearby gate
    const pickupOnly = { ...base, elapsedMs: 5000, lastSupplyMs: 4500 };
    expect(pickHudMessage({
      dive: pickupOnly, scareBanner: null, guide, showTutorial: true, radioText: 'Radio line',
    })?.kind).toBe('PICKUP');

    // Tutorial beats radio when showTutorial is true
    expect(pickHudMessage({
      dive: base, scareBanner: null, guide, showTutorial: true, radioText: 'Radio line',
    })?.kind).toBe('TUTORIAL');

    // Radio shows when tutorial is hidden
    expect(pickHudMessage({
      dive: base, scareBanner: null, guide, showTutorial: false, radioText: 'Radio line',
    })).toMatchObject({ kind: 'RADIO', body: 'Radio line' });
  });

  it('surfaces CAM FPS or PULSE CONF in the dock only when bad', () => {
    const base = createDive(0, 1, 'tryhard');
    expect(pickHudMessage({
      dive: base, scareBanner: null, guide, showTutorial: false, radioText: null, pushFps: 30, pulseConf: 88,
    })).toBeNull();
    expect(pickHudMessage({
      dive: base, scareBanner: null, guide, showTutorial: false, radioText: null, pushFps: 10, pulseConf: 88,
    })?.kind).toBe('DANGER');
    expect(pickHudMessage({
      dive: base, scareBanner: null, guide, showTutorial: false, radioText: null, pushFps: 30, pulseConf: 28,
    })?.kind).toBe('DANGER');
  });

  it('distinguishes APP SLOW (low renderFps) from WEBCAM SLOW (low pushFps) and FACE LOST', () => {
    const dive = createDive(0, 1, 'tryhard');
    const appSlow = pickHudMessage({
      dive, scareBanner: null, guide: { allComplete: true, badge: '', title: '', instruction: '' } as never,
      showTutorial: false, radioText: null, pushFps: 30, renderFps: 18,
    });
    expect(appSlow?.title).toContain('APP SLOW');

    const camSlow = pickHudMessage({
      dive, scareBanner: null, guide: { allComplete: true, badge: '', title: '', instruction: '' } as never,
      showTutorial: false, radioText: null, pushFps: 10, renderFps: 60,
    });
    expect(camSlow?.title).toContain('WEBCAM SLOW');

    const faceLost = pickHudMessage({
      dive: { ...dive, faceBlind: true }, scareBanner: null, guide: { allComplete: true, badge: '', title: '', instruction: '' } as never,
      showTutorial: false, radioText: null, pushFps: 10, renderFps: 18,
    });
    expect(faceLost?.title).toContain('FACE LOST');
  });
});
