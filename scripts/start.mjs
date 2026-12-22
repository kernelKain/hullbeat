import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

function electronExtraArgs() {
  if (process.platform !== 'linux') return [];
  const sandboxBin = path.join(process.cwd(), 'node_modules', 'electron', 'dist', 'chrome-sandbox');
  try {
    const stat = fs.statSync(sandboxBin);
    const isRootSuid = stat.uid === 0 && (stat.mode & 0o4000) !== 0;
    return isRootSuid ? [] : ['--no-sandbox'];
  } catch {
    return ['--no-sandbox'];
  }
}

const electronEnv = { ...process.env };
delete electronEnv.ELECTRON_RUN_AS_NODE;

const child = spawn('npx', ['electron', ...electronExtraArgs(), '.'], {
  stdio: 'inherit',
  env: electronEnv,
});

child.on('exit', (code) => process.exit(code ?? 0));
