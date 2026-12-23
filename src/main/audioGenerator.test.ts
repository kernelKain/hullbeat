import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

describe('audio generator dry run', () => {
  it('reports all work with no network and no key requirement', () => {
    const result = spawnSync(process.execPath, [
      '--import', 'data:text/javascript,globalThis.fetch=()=>{throw Error("network forbidden in tests")}',
      './scripts/generate-elevenlabs-audio.mjs', '--dry-run',
    ], { cwd: path.resolve('.'), encoding: 'utf8', env: { PATH: process.env.PATH } });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/18 voice lines.*\d+ characters/);
    expect(result.stdout).toMatch(/10 sound effects.*3 music stems/);
    expect(result.stdout).toMatch(/\d+ estimated credits/);
    expect(result.stdout).toContain('$0 spent');
  });
});
