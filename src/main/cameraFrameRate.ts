import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const SYSFS_DIR = '/sys/class/video4linux';

// VIDIOC_S_CTRL on V4L2_CID_EXPOSURE_AUTO_PRIORITY, for systems without v4l-utils.
const SET_CONTROL = `import fcntl, os, struct, sys
fd = os.open(sys.argv[1], os.O_RDWR | os.O_NONBLOCK)
fcntl.ioctl(fd, 0xC008561C, bytearray(struct.pack('Ii', 0x9A0903, 0)))
os.close(fd)`;

type Exec = (file: string, args: string[], options: { timeout: number }) => Promise<unknown>;

/** Keeps auto exposure on but stops a Linux webcam from lowering its frame rate in dim light. */
export async function holdCameraFrameRate(
  cameraLabel: unknown, exec: Exec = run, sysfsDir = SYSFS_DIR, platform: string = process.platform,
): Promise<boolean> {
  if (platform !== 'linux' || typeof cameraLabel !== 'string' || !cameraLabel) return false;
  const nodes = (await readdir(sysfsDir).catch(() => [] as string[])).filter((node) => /^video\d+$/.test(node));
  let held = false;
  for (const node of nodes) {
    const name = (await readFile(path.join(sysfsDir, node, 'name'), 'utf8').catch(() => '')).trim();
    if (!name || !cameraLabel.startsWith(name)) continue;
    const device = `/dev/${node}`;
    for (const [file, args] of [
      ['v4l2-ctl', ['-d', device, '-c', 'exposure_dynamic_framerate=0']],
      ['python3', ['-c', SET_CONTROL, device]],
    ] as const) {
      try {
        await exec(file, [...args], { timeout: 2000 });
        held = true;
        break;
      } catch {
        // Tool missing or control unsupported on this node; try the next option.
      }
    }
  }
  return held;
}
