import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { holdCameraFrameRate } from './cameraFrameRate';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'hb-v4l-'));
  for (const [node, name] of [['video0', 'Integrated_Webcam_HD: Integrate'], ['video2', 'Other Camera']] as const) {
    await mkdir(path.join(dir, node));
    await writeFile(path.join(dir, node, 'name'), `${name}\n`);
  }
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const LABEL = 'Integrated_Webcam_HD: Integrate (0bda:5570)';

it('changes only the webcam in use and falls back to python3', async () => {
  const exec = vi.fn(async (file: string, _args: string[]) => { if (file === 'v4l2-ctl') throw new Error('ENOENT'); });
  expect(await holdCameraFrameRate(LABEL, exec, dir, 'linux')).toBe(true);
  expect(exec.mock.calls.map(([file]) => file)).toEqual(['v4l2-ctl', 'python3']);
  expect(exec.mock.calls.every(([, args]) => args.includes('/dev/video0'))).toBe(true);
});

it('reports failure without a matching camera, a working tool, a valid label or Linux', async () => {
  const fail = vi.fn(async () => { throw new Error('unsupported'); });
  expect(await holdCameraFrameRate(LABEL, fail, dir, 'linux')).toBe(false);
  fail.mockClear();
  expect(await holdCameraFrameRate('Unknown', fail, dir, 'linux')).toBe(false);
  expect(await holdCameraFrameRate(42, fail, dir, 'linux')).toBe(false);
  expect(await holdCameraFrameRate(LABEL, fail, dir, 'darwin')).toBe(false);
  expect(fail).not.toHaveBeenCalled();
});
