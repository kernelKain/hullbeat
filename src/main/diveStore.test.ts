import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_EXPORT_JSON_BYTES, MAX_EXPORT_PNG_BYTES, type DiveSessionLog } from '../shared/contracts';
import { DiveStore } from './diveStore';

vi.mock('node:fs/promises', async (load) => {
  const fs = await load<typeof import('node:fs/promises')>();
  return { ...fs, rename: vi.fn(fs.rename) };
});

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const dataUrl = (bytes: Buffer) => `data:image/png;base64,${bytes.toString('base64')}`;
const png = dataUrl(SIGNATURE);
const log: DiveSessionLog = {
  schemaVersion: '1.0', startedAtIso: '2026-12-23T00:00:00.000Z', durationSec: 96,
  restingBpm: 68, peakDeltaBpm: 12, silentRunningGrade: 'A', outcome: 'EXTRACTED', sectorReached: 3,
  track: [{ t: 1, x: 20, y: 0, ringR: 35, predatorDist: 430 }],
  bioSeries: [{ t: 1, bpm: 72, breathStd: null, mode: 'FULL_TELEMETRY' }],
  events: [{ t: 1, type: 'PING', x: 20, y: 0 }],
};

let root: string;
let directory: string;
let store: DiveStore;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'hullbeat-store-'));
  directory = path.join(root, 'dives');
  store = new DiveStore(directory);
});

afterEach(async () => {
  vi.mocked(rename).mockClear();
  await rm(root, { recursive: true, force: true });
});

describe('DiveStore', () => {
  it('round-trips console debrief metadata without accepting malformed counters', async () => {
    const gateSignals = { EYES: 1, VOICE: 2, PULSE: 2, BREATH: 1 };
    const summary = { ...log, gateSignals, synthetic: false, unranked: false, dontLookClears: 1, dontLookStrikes: 0, flinchCount: 0 };
    const result = await store.exportDive(summary, png);
    expect(result.ok).toBe(true);
    if (result.ok) expect(JSON.parse(await readFile(result.data.jsonPath, 'utf8'))).toEqual(summary);
    for (const invalid of [{ dontLookClears: -1 }, { dontLookStrikes: 0.5 }, { flinchCount: NaN }, { unranked: 0 },
      { synthetic: 'false' }, { gateSignals: { ...gateSignals, EYES: -1 } }, { gateSignals: { ...gateSignals, PULSE: 50 } }]) {
      expect(await store.exportDive({ ...summary, ...invalid }, png)).toMatchObject({ code: 'INVALID_PAYLOAD' });
    }
  });
  it('lists and deletes zero files when the dives directory has not been created', async () => {
    expect(await store.listLocalLogCount()).toEqual({ ok: true, data: 0 });
    expect(await store.deleteAllLocalLogs()).toEqual({ ok: true, data: 0 });
    expect(await readdir(root)).toEqual([]);
  });

  it('stores two complete exports under unique IDs and reports the count without temporary files', async () => {
    const first = await store.exportDive(log, png);
    const second = await store.exportDive({ ...log, restingBpm: null }, png);
    expect(first).toMatchObject({ ok: true, data: { savedCount: 1 } });
    expect(second).toMatchObject({ ok: true, data: { savedCount: 2 } });
    if (!first.ok || !second.ok) throw new Error('Expected completed exports');
    expect(first.data.diveId).toMatch(/^dive-[\d]+-[a-f0-9]+$/);
    expect(first.data.diveId).not.toBe(second.data.diveId);
    expect(first.data.jsonPath).toBe(path.join(directory, `${first.data.diveId}.json`));
    expect(first.data.pngPath).toBe(path.join(directory, `${first.data.diveId}.png`));
    expect(JSON.parse(await readFile(first.data.jsonPath, 'utf8'))).toEqual(log);
    expect(await readFile(first.data.pngPath)).toEqual(SIGNATURE);
    expect((await readdir(directory)).sort()).toEqual([
      `${first.data.diveId}.json`, `${first.data.diveId}.png`, `${second.data.diveId}.json`, `${second.data.diveId}.png`,
    ].sort());
  });

  it('stores a campaign log with five gates without relaxing the gate limit for other missions', async () => {
    const composure = { grade: 'S', calmSeconds: 80, silentGates: 5, voiceCaches: 2, deepEchoPings: 3, deadSilentUses: 1 } as const;
    const caldera = { ...log, levelId: 3 as const, composure };
    const result = await store.exportDive(caldera, png);
    expect(result.ok).toBe(true);
    if (result.ok) expect(JSON.parse(await readFile(result.data.jsonPath, 'utf8'))).toEqual(caldera);
    const withDifficulty = { ...caldera, difficulty: 'touch_grass' as const, assisted: true };
    const diffResult = await store.exportDive(withDifficulty, png);
    expect(diffResult.ok).toBe(true);
    if (diffResult.ok) expect(JSON.parse(await readFile(diffResult.data.jsonPath, 'utf8'))).toEqual(withDifficulty);
    expect(await store.exportDive({ ...caldera, difficulty: 'invalid' }, png)).toMatchObject({ ok: false, code: 'INVALID_PAYLOAD' });
    for (const levelId of [1, 2, 4]) {
      expect(await store.exportDive({ ...caldera, levelId }, png)).toMatchObject({ ok: false, code: 'INVALID_PAYLOAD' });
    }
  });

  it.each([
    ['schema version', { schemaVersion: '9.0' }],
    ['blank start time', { startedAtIso: ' ' }],
    ['negative duration', { durationSec: -1 }],
    ['nonfinite duration', { durationSec: NaN }],
    ['nonfinite resting BPM', { restingBpm: Infinity }],
    ['nonfinite peak delta', { peakDeltaBpm: -Infinity }],
    ['grade', { silentRunningGrade: 'X' }],
    ['outcome', { outcome: 'UNKNOWN' }],
    ['sector', { sectorReached: 4 }],
    ['missing array', { bioSeries: null }],
    ['invalid track point', { track: [{ t: 0, x: NaN, y: 0, ringR: 30, predatorDist: 40 }] }],
    ['fields outside the log schema', { pixels: [1, 2, 3] }],
    ['size limit', { track: Array(Math.ceil(MAX_EXPORT_JSON_BYTES / 20)).fill(log.track[0]) }],
  ])('rejects invalid log %s without touching storage', async (_name, fields) => {
    expect(await store.exportDive({ ...log, ...fields }, png)).toMatchObject({ ok: false, code: 'INVALID_PAYLOAD' });
    expect(await readdir(root)).toEqual([]);
  });

  it.each([
    ['non-PNG URL', () => 'data:image/jpeg;base64,AAAA'],
    ['short signature', () => dataUrl(SIGNATURE.subarray(0, 7))],
    ['bad signature', () => dataUrl(Buffer.alloc(8))],
    ['malformed base64', () => `${png}***`],
    ['size limit', () => {
      const large = Buffer.alloc(MAX_EXPORT_PNG_BYTES + 1);
      SIGNATURE.copy(large);
      return dataUrl(large);
    }],
  ])('rejects invalid PNG %s without touching storage', async (_name, makePng) => {
    expect(await store.exportDive(log, makePng())).toMatchObject({ ok: false, code: 'INVALID_PAYLOAD' });
    expect(await readdir(root)).toEqual([]);
  });

  it('rolls back an already renamed file if the second rename fails', async () => {
    const result = await store.exportDive(log, png);
    expect(result.ok).toBe(true);
    const saved = await readdir(directory);
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(rename).mockImplementationOnce(fs.rename).mockRejectedValueOnce(new Error('Injected rename failure'));
    expect(await store.exportDive(log, png)).toMatchObject({ ok: false, code: 'STORAGE_ERROR' });
    expect((await readdir(directory)).sort()).toEqual(saved.sort());
    expect(await store.listLocalLogCount()).toEqual({ ok: true, data: 1 });
  });

  it('counts only committed JSON and deletes regular files without following directories or links', async () => {
    await mkdir(directory);
    const outside = path.join(root, 'keep.json');
    await writeFile(outside, '{}');
    await mkdir(path.join(directory, 'folder.json'));
    await symlink(outside, path.join(directory, 'symlink.json'));
    for (const filename of ['saved.json', 'saved.png', '.tmp-export.json', '.tmp-export.png', 'other-file']) {
      await writeFile(path.join(directory, filename), '');
    }
    expect(await store.listLocalLogCount()).toEqual({ ok: true, data: 1 });
    expect(await store.deleteAllLocalLogs()).toEqual({ ok: true, data: 5 });
    expect((await readdir(directory)).sort()).toEqual(['folder.json', 'symlink.json']);
    expect(await readFile(outside, 'utf8')).toBe('{}');
    expect(await store.listLocalLogCount()).toEqual({ ok: true, data: 0 });
  });
});
