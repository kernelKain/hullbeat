import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readAudioAsset } from './audioAssetFiles';

describe('readAudioAsset', () => {
  it('reads only exact paths for known bundled audio, returning null for missing and arbitrary files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hullbeat-audio-test-'));
    try {
      await mkdir(join(dir, 'voice'));
      await writeFile(join(dir, 'voice/sector_1.mp3'), 'ID3asset');
      expect(new TextDecoder().decode((await readAudioAsset(dir, 'voice/sector_1.mp3'))!)).toBe('ID3asset');
      expect(await readAudioAsset(dir, 'voice/sector_2.mp3')).toBeNull();
      expect(await readAudioAsset(dir, 'voice/../voice/sector_1.mp3')).toBeNull();
      expect(await readAudioAsset(dir, '/voice/sector_1.mp3')).toBeNull();
      expect(await readAudioAsset(dir, {})).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
