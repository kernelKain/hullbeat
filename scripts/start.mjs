import { spawn } from 'node:child_process';
import { resolveElectronSandboxArgs } from './electronSandbox.mjs';

const electronEnv = { ...process.env };
delete electronEnv.ELECTRON_RUN_AS_NODE;

const child = spawn('npx', ['electron', ...resolveElectronSandboxArgs(), '.'], {
  stdio: 'inherit',
  env: electronEnv,
});

child.on('exit', (code) => process.exit(code ?? 0));
