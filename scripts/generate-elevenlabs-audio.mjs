import { constants } from 'node:fs';
import { access, mkdir, mkdtemp, open, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(await readFile(path.join(root, 'src/shared/audioManifest.json'), 'utf8'));
const audioRoot = path.join(root, 'public/audio');
const limit = { voice: 2_500_000, sfx: 2_500_000, music: 13_000_000 };
const totalLimit = 18_000_000;
const host = 'https://api.elevenlabs.io/v1';
const format = 'mp3_44100_128';
const stockVoice = 'onwK4e9ZLuTAKqWW03F9';
const MUSIC_CREDITS_PER_MIN = 900;
const jobs = Object.entries(manifest).flatMap(([group, items]) => Object.entries(items)
  .map(([id, spec]) => ({ group, id, spec })));

const voiceChars = Object.values(manifest.voice).reduce((count, text) => count + Array.from(text).length, 0);
const sfxCredits = Object.values(manifest.sfx).reduce((count, spec) => count + Math.max(100, Math.ceil(spec.seconds * 40)), 0);
const musicSeconds = Object.values(manifest.music).reduce((count, spec) => count + spec.seconds, 0);
const musicCredits = Object.values(manifest.music).reduce((count, spec) => count + Math.ceil((spec.seconds / 60) * MUSIC_CREDITS_PER_MIN), 0);
const estimatedCredits = voiceChars + sfxCredits + musicCredits;
const args = process.argv.slice(2);

function report() {
  console.log(`${Object.keys(manifest.voice).length} voice lines · ${voiceChars} characters (~${voiceChars} credits)`);
  console.log(`${Object.keys(manifest.sfx).length} sound effects (~${sfxCredits} credits)`);
  console.log(`${Object.keys(manifest.music).length} music tracks · ${musicSeconds}s total (~${musicCredits} credits @ ${MUSIC_CREDITS_PER_MIN}/min via POST /v1/music, force_instrumental: true)`);
  console.log(`Estimated total: ${estimatedCredits} / 30,000 Starter credits.`);
  console.log(`Estimate only; verify current ElevenLabs pricing and plan access before approving. To acknowledge this estimate: --generate --approve-estimate=${estimatedCredits}`);
}

async function readMp3(response, maxBytes) {
  if (!response.body || !response.headers.get('content-type')?.match(/^audio\/(?:mpeg|mp3)\b/i)) throw Error('Expected MP3 audio');
  const parts = [];
  let size = 0;
  for await (const part of response.body) {
    size += part.length;
    if (size >= maxBytes) throw Error('Audio size budget exceeded');
    parts.push(part);
  }
  const bytes = Buffer.concat(parts, size);
  const id3 = bytes.subarray(0, 3).toString('ascii') === 'ID3';
  if (size < 16 || (!id3 && !(bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0))) throw Error('Invalid MP3 audio');
  return bytes;
}

async function generate() {
  const dotenvPath = path.join(root, '.env');
  const env = await readFile(dotenvPath, 'utf8').then(parseEnv, (error) => {
    if (error.code === 'ENOENT') return {};
    throw Error('Could not read local .env');
  });
  const key = env.ELEVENLABS_API_KEY?.trim() || process.env.ELEVENLABS_API_KEY?.trim();
  const voice = env.ELEVENLABS_VOICE_ID?.trim() || process.env.ELEVENLABS_VOICE_ID?.trim() || stockVoice;
  if (!key) throw Error('ELEVENLABS_API_KEY must be configured locally before generation');
  if (!/^[A-Za-z0-9]{16,40}$/.test(voice)) throw Error('ELEVENLABS_VOICE_ID is not a valid voice identifier');
  if (/[\r\n]/.test(key)) throw Error('Invalid local key format');
  const lockPath = path.join(root, '.hullbeat-audio-generation.lock');
  const lock = await open(lockPath, 'wx', 0o600).catch(() => { throw Error('Could not acquire the audio generation lock'); });
  let staged;
  try {
    await access(audioRoot, constants.F_OK).then(
      () => { throw Error('public/audio already exists; no assets were replaced or regenerated'); },
      (error) => { if (error.code !== 'ENOENT') throw Error('Could not inspect the target audio directory'); },
    );
    staged = await mkdtemp(path.join(root, '.hullbeat-audio-'));
    for (const group of Object.keys(manifest)) await mkdir(path.join(staged, group));
    let total = 0;
    const sizes = { voice: 0, sfx: 0, music: 0 };
    for (const { group, id, spec } of jobs) {
      const endpoint = group === 'voice'
        ? `text-to-speech/${voice}`
        : group === 'music'
          ? 'music'
          : 'sound-generation';
      const body = group === 'voice'
        ? { text: spec, model_id: 'eleven_multilingual_v2', voice_settings: { stability: 0.76, similarity_boost: 0.75 } }
        : group === 'music'
          ? { prompt: spec.prompt, music_length_ms: Math.round(spec.seconds * 1000), force_instrumental: true }
          : { text: spec.prompt, duration_seconds: spec.seconds, prompt_influence: 0.4, loop: false };
      let response;
      try {
        response = await fetch(`${host}/${endpoint}?output_format=${format}`, {
          method: 'POST', headers: { 'xi-api-key': key, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
          body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(180_000),
        });
      } catch {
        throw Error(`Request failed for ${group}/${id}; no retry attempted`);
      }
      if (!response.ok) throw Error(`ElevenLabs returned HTTP ${response.status} for ${group}/${id}; no retry attempted`);
      const bytes = await readMp3(response, Math.min(limit[group] - sizes[group], totalLimit - total));
      sizes[group] += bytes.length;
      total += bytes.length;
      await writeFile(path.join(staged, group, `${id}.mp3`), bytes, { flag: 'wx' });
      console.log(`${group}/${id}.mp3 · ${bytes.length} bytes`);
    }
    await mkdir(path.dirname(audioRoot), { recursive: true });
    await rename(staged, audioRoot);
    console.log(`${jobs.length} validated MP3s written, ${total} bytes total. No runtime API calls required.`);
  } finally {
    if (staged) await rm(staged, { recursive: true, force: true });
    await lock.close();
    await unlink(lockPath);
  }
}

if (args.length === 1 && args[0] === '--dry-run') {
  report();
  console.log('Dry run: $0 spent, no network requests or file writes.');
} else if (args.length === 2 && args.includes('--generate') && args.includes(`--approve-estimate=${estimatedCredits}`)) {
  try {
    await generate();
  } catch (error) {
    console.error(error?.code ? 'Audio generation failed during local file IO.' : error?.message ?? 'Audio generation failed.');
    process.exitCode = 1;
  }
} else {
  console.error('Run --dry-run first. Generation also requires --generate and the exact --approve-estimate value.');
  process.exitCode = 1;
}
