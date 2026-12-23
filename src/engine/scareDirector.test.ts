import { describe, expect, it } from 'vitest';
import { ScareDirector, type ScareDirectorInput } from './scareDirector';

function input(nowMs: number, overrides: Partial<ScareDirectorInput> = {}): ScareDirectorInput {
  return {
    nowMs,
    sector: 1,
    predatorState: 'PATROL',
    predatorDist: 450,
    hull: 3,
    oxygen: 85,
    deltaBpm: 2,
    breathStd: 0.12,
    reducedMotion: false,
    active: true,
    ...overrides,
  };
}

describe('ScareDirector', () => {
  it('triggers AMBUSH_LUNGE inside 70m during HUNT with an 18s cooldown', () => {
    const director = new ScareDirector();
    expect(director.update(input(1000, { predatorState: 'HUNT', predatorDist: 80 })).triggered).toBeNull();

    const hit = director.update(input(2000, { predatorState: 'HUNT', predatorDist: 62 }));
    expect(hit.triggered).toMatchObject({
      type: 'AMBUSH_LUNGE',
      stinger: 'ambush',
      strobeFlash: true,
    });
    expect(hit.triggered!.intensity).toBeGreaterThan(0.6);
    expect(hit.shakeIntensity).toBeGreaterThan(0.5);

    // Cooldown prevents spamming inside 18s
    const blocked = director.update(input(19_500, { predatorState: 'HUNT', predatorDist: 45 }));
    expect(blocked.triggered).toBeNull();

    // Eligible again after 18s cooldown
    const second = director.update(input(20_100, { predatorState: 'HUNT', predatorDist: 55 }));
    expect(second.triggered?.type).toBe('AMBUSH_LUNGE');
  });

  it('triggers SILHOUETTE_PASS once per Sector 2 and Sector 3 entry when Leviathan is far (>220m)', () => {
    const director = new ScareDirector();
    expect(director.update(input(1000, { sector: 1, predatorDist: 400 })).triggered).toBeNull();

    // Sector 2 while predator is too close does not fire yet
    expect(director.update(input(2000, { sector: 2, predatorDist: 180 })).triggered).toBeNull();

    // Fires once when far (>220m) in Sector 2
    const s2 = director.update(input(3000, { sector: 2, predatorDist: 310 }));
    expect(s2.triggered).toMatchObject({ type: 'SILHOUETTE_PASS', stinger: 'silhouette' });
    expect(s2.silhouetteProgress).toBeGreaterThanOrEqual(0);

    // Never fires a second time in Sector 2
    expect(director.update(input(30_000, { sector: 2, predatorDist: 350 })).triggered).toBeNull();

    // Fires once upon entering Sector 3 when far (>220m)
    const s3 = director.update(input(35_000, { sector: 3, predatorDist: 280 }));
    expect(s3.triggered).toMatchObject({ type: 'SILHOUETTE_PASS', stinger: 'silhouette' });
    expect(director.update(input(60_000, { sector: 3, predatorDist: 300 })).triggered).toBeNull();
  });

  it('triggers BROWNOUT_FLICKER when hull is 1 or live deltaBpm >= 12 with a 22s cooldown', () => {
    const director = new ScareDirector();
    const stress = director.update(input(1000, { deltaBpm: 14 }));
    expect(stress.triggered).toMatchObject({
      type: 'BROWNOUT_FLICKER',
      stinger: 'brownout',
      strobeFlash: true,
    });
    expect(stress.brownoutFactor).toBeLessThan(1);

    // Cooldown prevents re-trigger within 22s
    expect(director.update(input(22_000, { hull: 1, deltaBpm: 15 })).triggered).toBeNull();

    // Triggers again after 22s when hull is 1
    const hullCrit = director.update(input(23_500, { hull: 1, deltaBpm: 3 }));
    expect(hullCrit.triggered?.type).toBe('BROWNOUT_FLICKER');
  });

  it('emits an honest BIOMETRIC_FEAR_CALLOUT when SmartSpectra pulse or breath spikes within 5s of a scare', () => {
    const director = new ScareDirector();
    director.update(input(2000, { predatorState: 'HUNT', predatorDist: 55, deltaBpm: 3, breathStd: 0.1 }));
    // Within 5s window, player heart rate jumps +9 BPM (from 3 -> 12)
    const spike = director.update(input(4200, { predatorState: 'RETREAT', predatorDist: 160, deltaBpm: 12, breathStd: 0.15 }));
    expect(spike.callout).not.toBeNull();
    expect(spike.callout!.type).toBe('BIOMETRIC_FEAR_CALLOUT');
    expect(spike.callout!.label).toBe('FEAR SPIKE +9 BPM — STEADY BREATHING');
  });

  it('emits a breath-spike fear callout when breathing destabilizes right after a scare', () => {
    const director = new ScareDirector();
    director.update(input(2000, { sector: 2, predatorDist: 320, deltaBpm: 4, breathStd: 0.1 }));
    const spike = director.update(input(4500, { sector: 2, predatorDist: 320, deltaBpm: 5, breathStd: 0.65 }));
    expect(spike.callout).not.toBeNull();
    expect(spike.callout!.label).toContain('BREATH SPIKE');
  });

  it('respects reducedMotion by suppressing screen shake and strobe flashes while keeping audio and narrative', () => {
    const director = new ScareDirector();
    const hit = director.update(input(2000, {
      predatorState: 'HUNT',
      predatorDist: 50,
      reducedMotion: true,
    }));
    expect(hit.triggered).toMatchObject({
      type: 'AMBUSH_LUNGE',
      stinger: 'ambush',
      strobeFlash: false,
    });
    expect(hit.shakeIntensity).toBe(0);
    expect(hit.redAlertAlpha).toBe(0);
    expect(hit.callout).toBeNull();
  });

  it('stays silent when inactive and resets cleanly between dives', () => {
    const director = new ScareDirector();
    expect(director.update(input(2000, { active: false, predatorState: 'HUNT', predatorDist: 40 })).triggered).toBeNull();
    director.update(input(3000, { sector: 2, predatorDist: 300 }));
    director.reset();
    expect(director.update(input(3500, { sector: 2, predatorDist: 300 })).triggered?.type).toBe('SILHOUETTE_PASS');
  });
});
