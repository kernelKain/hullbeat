import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const DEV_URL = 'http://127.0.0.1:5173';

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

function runStep(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: 'inherit' });
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} ${args.join(' ')} exited with ${code}`));
    });
  });
}

function waitForUrl(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const req = http.get(url, (res) => {
        res.resume();
        resolve();
      });
      req.on('error', () => {
        if (Date.now() >= deadline) {
          reject(new Error(`Timed out waiting for ${url}`));
          return;
        }
        setTimeout(attempt, 200);
      });
    };
    attempt();
  });
}

async function main() {
  await runStep('npm', ['run', 'build:main']);

  const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5173'], {
    stdio: 'inherit',
  });

  const cleanup = () => {
    if (!vite.killed) vite.kill('SIGTERM');
  };
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);
  process.on('exit', cleanup);

  try {
    await waitForUrl(DEV_URL);
  } catch (err) {
    cleanup();
    throw err;
  }

  const electronEnv = { ...process.env, HULLBEAT_DEV_URL: DEV_URL };
  delete electronEnv.ELECTRON_RUN_AS_NODE;

  const electronBin = path.join(process.cwd(), 'node_modules', '.bin', 'electron');
  const electron = spawn(electronBin, [...electronExtraArgs(), '.'], {
    stdio: 'inherit',
    env: electronEnv,
  });

  electron.on('exit', (code) => {
    cleanup();
    process.exit(code ?? 0);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
