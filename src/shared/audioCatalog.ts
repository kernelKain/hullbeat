import manifest from './audioManifest.json';

export const VOICE_LINES = manifest.voice;
export const SFX_MANIFEST = manifest.sfx;
export const MUSIC_STEMS = manifest.music;
export const AUDIO_PATHS = Object.entries(manifest)
  .flatMap(([group, items]) => Object.keys(items).map((id) => `${group}/${id}.mp3`));
export const MAX_AUDIO_ASSET_BYTES = 3_000_000;
