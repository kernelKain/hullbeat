import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import electron from 'electron';
import { resolveElectronSandboxArgs } from './electronSandbox.mjs';

const profile = mkdtempSync(path.join(tmpdir(), 'hullbeat-desktop-test-'));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.HULLBEAT_DEV_URL;
delete env.SMARTSPECTRA_API_KEY;
try {
  const result = spawnSync(electron, [
    ...resolveElectronSandboxArgs(), `--user-data-dir=${profile}`,
    '--use-fake-device-for-media-stream=fps=30', 'scripts/desktop-fixture.cjs',
  ], { env, timeout: 60000, encoding: 'utf8' });
  const summary = result.stdout?.split('\n').find(line => line.startsWith('DESKTOP_FIXTURE:'));
  console.log(summary ?? 'DESKTOP_FIXTURE: Electron did not finish the smoke test');
  if (result.status !== 0 || !summary?.includes('PASS')) process.exitCode = 1;
  if (/lastValidPulseBpm=|lastValidBreathBpm=|ear=/.test(result.stdout)) {
    console.error('FAIL: desktop session logs contain raw biometrics');
    process.exitCode = 1;
  }
} finally {
  rmSync(profile, { recursive: true, force: true });
}
