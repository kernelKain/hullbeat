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
    expect(result.stdout).toMatch(/25 voice lines.*\d+ characters/);
    expect(result.stdout).toMatch(/15 sound effects/);
    expect(result.stdout).toMatch(/9 music tracks.*900\/min via POST \/v1\/music, force_instrumental: true/);
    expect(result.stdout).toMatch(/Estimated total: \d+ \/ 30,000 Starter credits/);
    expect(result.stdout).toContain('$0 spent');
  });
});
