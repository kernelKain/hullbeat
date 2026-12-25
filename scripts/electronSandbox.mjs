import fs from 'node:fs';
import path from 'node:path';

function readSysctl(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8').trim();
  } catch {
    return null;
  }
}

export function resolveElectronSandboxArgs({ platform = process.platform, cwd = process.cwd(), quiet = false } = {}) {
  if (platform !== 'linux') return [];

  const sandboxBin = path.join(cwd, 'node_modules', 'electron', 'dist', 'chrome-sandbox');
  let isRootSuid = false;
  try {
    const stat = fs.statSync(sandboxBin);
    isRootSuid = stat.uid === 0 && (stat.mode & 0o4000) !== 0;
  } catch {
    isRootSuid = false;
  }
  if (isRootSuid) return [];

  // Modern Linux kernels support Electron's user-namespace sandbox without a SUID binary
  // when unprivileged userns is enabled and AppArmor does not restrict it.
  const usernsClone = readSysctl('/proc/sys/kernel/unprivileged_userns_clone');
  const apparmorRestrict = readSysctl('/proc/sys/kernel/apparmor_restrict_unprivileged_userns');
  const usernsAvailable = (usernsClone === null || usernsClone === '1') && apparmorRestrict !== '1';
  if (usernsAvailable) return [];

  if (!quiet) {
    console.warn(
      '[hullbeat] Linux sandbox unavailable (AppArmor restricts unprivileged userns and chrome-sandbox is not SUID root). '
      + 'Launching Electron with --no-sandbox. To enable the native sandbox on Linux, run once:\n'
      + '  sudo chown root:root node_modules/electron/dist/chrome-sandbox && sudo chmod 4755 node_modules/electron/dist/chrome-sandbox',
    );
  }
  return ['--no-sandbox'];
}
