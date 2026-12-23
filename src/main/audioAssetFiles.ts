import { open } from 'node:fs/promises';
import path from 'node:path';
import { AUDIO_PATHS, MAX_AUDIO_ASSET_BYTES } from '../shared/audioCatalog';

const allowed = new Set(AUDIO_PATHS);

export async function readAudioAsset(directory: string, asset: unknown): Promise<ArrayBuffer | null> {
  if (typeof asset !== 'string' || !allowed.has(asset)) return null;
  try {
    const file = await open(path.join(directory, asset), 'r');
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size === 0 || stat.size > MAX_AUDIO_ASSET_BYTES) return null;
      const bytes = new Uint8Array(stat.size);
      const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
      return bytesRead === bytes.length ? bytes.buffer : null;
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}
