import { randomBytes } from 'node:crypto';
import { mkdir, open, readdir, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { CAMPAIGN_LEVELS } from '../engine/campaign';
import { isDifficultyId } from '../engine/difficulty';
import { DIVE_EVENT_TYPES, MAX_EXPORT_JSON_BYTES, MAX_EXPORT_PNG_BYTES, type ExportDiveResult, type IpcResult } from '../shared/contracts';

const PNG_PREFIX = 'data:image/png;base64,';
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const GRADES = ['S', 'A', 'B', 'C', 'BREACH'];
const OUTCOMES = ['EXTRACTED', 'HULL_BREACH', 'O2_DEPLETED', 'ABORTED'];
const MODES = ['IDLE', 'WARMING_UP', 'FULL_TELEMETRY', 'PULSE_ACOUSTIC_DEGRADED'];
const TRACK_KEYS = ['t', 'x', 'y', 'ringR', 'predatorDist'];

function hasKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function oneOf(value: unknown, options: readonly string[]): boolean {
  return typeof value === 'string' && options.includes(value);
}

function series(value: unknown, validEntry: (entry: unknown) => boolean): boolean {
  if (!Array.isArray(value)) return false;
  for (const entry of value) if (!validEntry(entry)) return false;
  return true;
}

function serializeLog(value: unknown): string | null {
  try {
    const keys = ['schemaVersion', 'startedAtIso', 'durationSec', 'restingBpm', 'peakDeltaBpm',
      'silentRunningGrade', 'outcome', 'sectorReached', 'track', 'bioSeries', 'events'];
    const counters = ['dontLookClears', 'dontLookStrikes', 'flinchCount'];
    if (!value || typeof value !== 'object') return null;
    for (const key of ['levelId', 'difficulty', 'assisted', 'synthetic', 'unranked', 'gateSignals', 'composure', ...counters]) {
      if (Object.hasOwn(value, key)) keys.push(key);
    }
    if (!hasKeys(value, keys)
      || value.schemaVersion !== '1.0'
      || typeof value.startedAtIso !== 'string' || !value.startedAtIso.trim()
      || !finite(value.durationSec) || value.durationSec < 0
      || (value.restingBpm !== null && !finite(value.restingBpm))
      || !finite(value.peakDeltaBpm) || !oneOf(value.silentRunningGrade, GRADES) || !oneOf(value.outcome, OUTCOMES)
      || (value.sectorReached !== 1 && value.sectorReached !== 2 && value.sectorReached !== 3)) return null;
    const level = value.levelId;
    if (Object.hasOwn(value, 'levelId') && level !== 1 && level !== 2 && level !== 3) return null;
    if (Object.hasOwn(value, 'difficulty') && !isDifficultyId(value.difficulty)) return null;
    if (Object.hasOwn(value, 'assisted') && typeof value.assisted !== 'boolean') return null;
    if (Object.hasOwn(value, 'unranked') && typeof value.unranked !== 'boolean') return null;
    if (Object.hasOwn(value, 'synthetic') && typeof value.synthetic !== 'boolean') return null;
    for (const key of counters) {
      const n = value[key];
      if (Object.hasOwn(value, key) && (!finite(n) || !Number.isSafeInteger(n) || n < 0)) return null;
    }
    const gateLimit = level === 1 || level === 2 || level === 3 ? CAMPAIGN_LEVELS[level].gateXs.length : 3;
    if (Object.hasOwn(value, 'gateSignals')) {
      const signals = value.gateSignals;
      if (!hasKeys(signals, ['EYES', 'VOICE', 'BREATH', 'PULSE'])
          || !Object.values(signals).every(n => finite(n) && Number.isInteger(n) && n >= 0 && n <= 2 * gateLimit)) return null;
    }
    if (Object.hasOwn(value, 'composure')) {
      const c = value.composure;
      if (!hasKeys(c, ['grade', 'calmSeconds', 'silentGates', 'voiceCaches', 'deepEchoPings', 'deadSilentUses'])
        || !oneOf(c.grade, ['S', 'A', 'B', 'C']) || !finite(c.calmSeconds) || c.calmSeconds < 0 || c.calmSeconds > value.durationSec
        || !finite(c.silentGates) || !Number.isInteger(c.silentGates) || c.silentGates < 0 || c.silentGates > gateLimit
        || !finite(c.voiceCaches) || !Number.isInteger(c.voiceCaches) || c.voiceCaches < 0 || c.voiceCaches > 3
        || ![c.deepEchoPings, c.deadSilentUses].every((n) => finite(n) && Number.isSafeInteger(n) && n >= 0)) return null;
    }
    if (!series(value.track, (entry) => (hasKeys(entry, TRACK_KEYS) || (hasKeys(entry, [...TRACK_KEYS, 'z']) && finite(entry.z)))
      && [entry.t, entry.x, entry.y, entry.ringR, entry.predatorDist].every(finite))) return null;
    if (!series(value.bioSeries, (entry) => hasKeys(entry, ['t', 'bpm', 'breathStd', 'mode'])
      && finite(entry.t) && (entry.bpm === null || finite(entry.bpm))
      && (entry.breathStd === null || finite(entry.breathStd)) && oneOf(entry.mode, MODES))) return null;
    if (!series(value.events, (entry) => hasKeys(entry, ['t', 'type', 'x', 'y'])
      && [entry.t, entry.x, entry.y].every(finite) && oneOf(entry.type, DIVE_EVENT_TYPES))) return null;
    const json = JSON.stringify(value);
    return Buffer.byteLength(json) <= MAX_EXPORT_JSON_BYTES ? json : null;
  } catch {
    return null;
  }
}

function decodePng(value: unknown): Buffer | null {
  if (typeof value !== 'string' || !value.startsWith(PNG_PREFIX)
      || value.length - PNG_PREFIX.length > Math.ceil(MAX_EXPORT_PNG_BYTES / 3) * 4) return null;
  const encoded = value.slice(PNG_PREFIX.length);
  if (!/^[a-z0-9+/]+={0,2}$/i.test(encoded) || encoded.length % 4 === 1
      || (encoded.endsWith('=') && encoded.length % 4 !== 0)) return null;
  const bytes = Buffer.from(encoded, 'base64');
  return bytes.length >= PNG_SIGNATURE.length && bytes.length <= MAX_EXPORT_PNG_BYTES
    && bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE) ? bytes : null;
}

function missing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

export class DiveStore {
  private pending = Promise.resolve();

  constructor(private readonly divesDir: string) {}

  listLocalLogCount(): Promise<IpcResult<number>> {
    return this.enqueue(async () => {
      try {
        return { ok: true, data: await this.count() };
      } catch {
        return { ok: false, code: 'STORAGE_ERROR', message: 'Could not read saved dive logs.' };
      }
    });
  }

  deleteAllLocalLogs(): Promise<IpcResult<number>> {
    return this.enqueue(async () => {
      try {
        let deleted = 0;
        for (const entry of await this.entries()) {
          if (!entry.isFile()) continue;
          try {
            await unlink(path.join(this.divesDir, entry.name));
            deleted += 1;
          } catch (error) {
            if (!missing(error)) throw error;
          }
        }
        return { ok: true, data: deleted };
      } catch {
        return { ok: false, code: 'STORAGE_ERROR', message: 'Could not delete all saved dive logs.' };
      }
    });
  }

  async exportDive(json: unknown, pngDataUrl: unknown): Promise<IpcResult<ExportDiveResult>> {
    const text = serializeLog(json);
    if (text === null) return { ok: false, code: 'INVALID_PAYLOAD', message: 'Invalid or oversized dive log.' };
    const png = decodePng(pngDataUrl);
    if (png === null) return { ok: false, code: 'INVALID_PAYLOAD', message: 'Invalid or oversized PNG export.' };

    return this.enqueue(async () => {
      const created = new Set<string>();
      try {
        await mkdir(this.divesDir, { recursive: true, mode: 0o700 });
        const diveId = `dive-${Date.now()}-${randomBytes(8).toString('hex')}`;
        const jsonPath = path.join(this.divesDir, `${diveId}.json`);
        const pngPath = path.join(this.divesDir, `${diveId}.png`);
        const tmpJson = path.join(this.divesDir, `.tmp-${diveId}.json`);
        const tmpPng = path.join(this.divesDir, `.tmp-${diveId}.png`);
        await this.writeTemp(tmpJson, text, created);
        await this.writeTemp(tmpPng, png, created);
        // Publish the counted JSON only after the PNG has been renamed successfully.
        for (const [temporary, final] of [[tmpPng, pngPath], [tmpJson, jsonPath]] as const) {
          await rename(temporary, final);
          created.delete(temporary);
          created.add(final);
        }
        return { ok: true, data: { diveId, jsonPath, pngPath, savedCount: await this.count() } };
      } catch {
        await Promise.allSettled(Array.from(created, (file) => unlink(file)));
        return { ok: false, code: 'STORAGE_ERROR', message: 'Could not save the dive export.' };
      }
    });
  }

  private async entries() {
    try {
      return await readdir(this.divesDir, { withFileTypes: true });
    } catch (error) {
      if (missing(error)) return [];
      throw error;
    }
  }

  private async count(): Promise<number> {
    return (await this.entries()).filter((entry) => entry.isFile()
      && entry.name.endsWith('.json') && !entry.name.startsWith('.tmp-')).length;
  }

  private async writeTemp(file: string, data: string | Buffer, created: Set<string>) {
    const handle = await open(file, 'wx', 0o600);
    created.add(file);
    try {
      await handle.writeFile(data);
    } finally {
      await handle.close();
    }
  }

  private enqueue<T>(operation: () => Promise<IpcResult<T>>): Promise<IpcResult<T>> {
    const result = this.pending.then(operation);
    this.pending = result.then(() => {}, () => {});
    return result;
  }
}
