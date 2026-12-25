import { describe, expect, it, vi } from 'vitest';
import { AudioAssetBank, diveCallouts, MUSIC_STEMS, SFX_MANIFEST, VOICE_LINES } from './audioAssets';
import { createDive } from '../engine/stealthEngine';

describe('AudioAssetBank', () => {
  it('asks for steady breathing, not a breath hold, at the iris', () => {
    expect(Object.values(VOICE_LINES).join(' ')).not.toMatch(/breath hold/i);
  });
  it('defines 25 voice scripts, 15 effects, and 9 studio 60s music stems', () => {
    expect(Object.keys(VOICE_LINES)).toHaveLength(25);
    expect(Object.values(VOICE_LINES).every((text) => text.length > 8)).toBe(true);
    expect(Object.keys(SFX_MANIFEST)).toHaveLength(15);
    expect(Object.keys(MUSIC_STEMS)).toHaveLength(9);
    expect(Object.values(MUSIC_STEMS).every((m) => m.seconds === 60)).toBe(true);
  });

  it('guards active speech and imposes a per-line cooldown', () => {
    const bank = new AudioAssetBank();
    expect(bank.canSpeak('silent_ballast', 1000)).toBe(true);
    bank.markSpoken('silent_ballast', 1000, 2200);
    expect(bank.canSpeak('gate_approach', 2000)).toBe(false);
    expect(bank.canSpeak('silent_ballast', 4000)).toBe(false);
    expect(bank.canSpeak('gate_approach', 3600)).toBe(true);
  });

  it('prioritizes urgent pending calls, drops duplicates, and clears on voice mute', () => {
    const bank = new AudioAssetBank();
    const fallback = vi.fn(() => 800);
    bank.playVoice('sector_1', 0);
    bank.playVoice('gate_approach', 0);
    bank.playVoice('hull_hit', 0);
    bank.playVoice('hull_hit', 0);
    expect(bank.tickVoice(0, fallback)?.id).toBe('hull_hit');
    expect(bank.tickVoice(500, fallback)).toBeNull();
    expect(bank.tickVoice(1100, fallback)?.id).toBe('gate_approach');
    bank.setVoiceEnabled(false);
    bank.playVoice('predator_hunt', 2000);
    bank.setVoiceEnabled(true);
    expect(bank.tickVoice(2500, fallback)).toBeNull();
    expect(fallback.mock.calls).toHaveLength(2);
  });

  it('returns a procedural fallback for absent Web Audio or missing files without retrying each frame', async () => {
    const load = vi.fn(async () => { throw Error('Not available'); });
    const bank = new AudioAssetBank({ load });
    expect(bank.playSfx('key_switch')).toBe(false);
    await bank.preload();
    await bank.preload();
    expect(load).not.toHaveBeenCalled();
    bank.playVoice('sector_1', 0);
    expect(bank.tickVoice(0, () => 500)).toMatchObject({ id: 'sector_1', durationMs: 500 });
  });

  it('decodes each path once, uses radio DSP for voice, loops stems, and stops active audio on mute', async () => {
    const buffer = { duration: 1.2 } as AudioBuffer;
    const sources: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; loop: boolean }[] = [];
    const filters: { type: string; frequency: { value: number } }[] = [];
    const node = () => ({ connect: vi.fn(), disconnect: vi.fn() });
    const param = () => ({ value: 0, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() });
    const ctx = {
      state: 'running', currentTime: 5,
      decodeAudioData: vi.fn(async () => buffer),
      createGain: () => ({ ...node(), gain: param() }),
      createBiquadFilter: () => {
        const filter = { ...node(), type: '', frequency: param() };
        filters.push(filter);
        return filter;
      },
      createWaveShaper: () => ({ ...node(), curve: null }),
      createOscillator: () => ({ ...node(), frequency: param(), start: vi.fn(), stop: vi.fn() }),
      createBufferSource: () => {
        const source = { ...node(), loop: false, start: vi.fn(), stop: vi.fn() };
        sources.push(source);
        return source;
      },
    } as unknown as AudioContext;
    const load = vi.fn(async (path: string) => path.includes('key_steer') ? null : new ArrayBuffer(6));
    const bank = new AudioAssetBank({ context: ctx, sfxDestination: node() as unknown as AudioNode,
      voiceDestination: node() as unknown as AudioNode, load });
    expect(bank.playSfx('key_switch')).toBe(false);
    await Promise.all([bank.preload(), bank.preload()]);
    expect(load).toHaveBeenCalledTimes(49);
    expect(bank.playSfx('key_switch')).toBe(true);
    expect(bank.playSfx('key_steer')).toBe(false);
    bank.playVoice('sector_1', 0);
    expect(bank.tickVoice(0, () => 500)?.durationMs).toBe(1235);
    expect(filters.map((f) => [f.type, f.frequency.value])).toEqual([['highpass', 340], ['lowpass', 3200]]);
    expect(sources[1]?.start).toHaveBeenCalledWith(5.035);
    expect(bank.playStem('hunt_l1', node() as unknown as AudioNode, 0.3)).not.toBeNull();
    expect(sources[2]?.loop).toBe(true);
    expect(sources[2]?.start).toHaveBeenCalledWith(5, 0.3);
    bank.setSfxEnabled(false);
    bank.setVoiceEnabled(false);
    expect(sources[0]?.stop).toHaveBeenCalled();
    expect(sources[1]?.stop).toHaveBeenCalled();
    expect(sources[2]?.stop).not.toHaveBeenCalled();
    bank.dispose();
    expect(sources[2]?.stop).toHaveBeenCalled();
  });

  it('treats every file as optional: missing or corrupt/un-decodable files fall back cleanly to procedural audio', async () => {
    const node = () => ({ connect: vi.fn(), disconnect: vi.fn() });
    const ctx = {
      state: 'running', currentTime: 0,
      decodeAudioData: vi.fn(async (buf: ArrayBuffer) => {
        if (buf.byteLength < 4) throw Error('Corrupt MP3');
        return { duration: 60 } as AudioBuffer;
      }),
      createGain: () => ({ ...node(), gain: { value: 0 } }),
      createBufferSource: () => ({ ...node(), loop: false, start: vi.fn(), stop: vi.fn() }),
    } as unknown as AudioContext;
    const load = vi.fn(async (p: string) => {
      if (p === 'music/explore_l1.mp3') return new ArrayBuffer(2); // corrupt MP3
      if (p === 'sfx/leviathan_roar.mp3') return null; // missing file
      return new ArrayBuffer(16);
    });
    const bank = new AudioAssetBank({ context: ctx, sfxDestination: node() as unknown as AudioNode, load });
    await bank.preload();
    // Corrupt explore_l1 and missing leviathan_roar return null/false so Task 5 procedural sound plays instead
    expect(bank.playStem('explore_l1', node() as unknown as AudioNode, 0)).toBeNull();
    expect(bank.playSfx('leviathan_roar')).toBe(false);
    // Healthy sibling file still plays
    expect(bank.playStem('hunt_l1', node() as unknown as AudioNode, 0)).not.toBeNull();
    bank.dispose();
  });
});

describe('diveComputer callouts', () => {
  it('calls out actual dive edges without repeating steady states', () => {
    const dive = createDive();
    expect(diveCallouts(dive, dive, true, false)).toEqual(['dive_start', 'sector_1']);
    const approached = { ...dive, player: { x: 675, y: 0, z: 0 } };
    expect(diveCallouts(dive, approached, true, true)).toEqual(['gate_approach']);
    expect(diveCallouts(approached, approached, true, true)).toEqual([]);
    const change = { ...approached, sector: 2 as const, silentBallastActive: true, deadSilentActive: true, deepEchoPings: 1,
      gateAlarmUntilMs: 7000, lastCacheUnlockMs: 550, oxygen: 24,
      predator: { ...dive.predator, state: 'HUNT' as const }, hull: 2 };
    expect(diveCallouts(approached, change, true, true)).toEqual(expect.arrayContaining(
      ['sector_2', 'silent_ballast', 'dead_silent', 'deep_echo', 'gate_alarm', 'voice_cache', 'predator_hunt', 'oxygen_low', 'hull_hit'],
    ));
    expect(diveCallouts(change, { ...change, outcome: 'EXTRACTED' }, false, true)).toEqual(['extracted']);
  });
});
