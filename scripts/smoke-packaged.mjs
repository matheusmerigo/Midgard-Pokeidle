import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const RELEASE_DIR = path.resolve(process.cwd(), 'release');

function findPackagedExecutable() {
  if (process.platform === 'win32') {
    const exe = path.join(RELEASE_DIR, 'win-unpacked', 'Midgard.exe');
    return fs.existsSync(exe) ? exe : null;
  }
  if (process.platform === 'darwin') {
    const armApp = path.join(RELEASE_DIR, 'mac-arm64', 'Midgard.app', 'Contents', 'MacOS', 'Midgard');
    const x64App = path.join(RELEASE_DIR, 'mac', 'Midgard.app', 'Contents', 'MacOS', 'Midgard');
    if (fs.existsSync(armApp)) return armApp;
    return fs.existsSync(x64App) ? x64App : null;
  }
  const linuxBin = path.join(RELEASE_DIR, 'linux-unpacked', 'midgard');
  return fs.existsSync(linuxBin) ? linuxBin : null;
}

async function run() {
  const exePath = findPackagedExecutable();
  if (!exePath) {
    console.error('Packaged executable not found in release/. Run "npm run dist" first.');
    process.exit(1);
  }

  const userDataDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'midgard-smoke-'));
  let stderr = '';
  const child = spawn(exePath, [`--user-data-dir=${userDataDir}`, '--hidden'], {
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  });
  child.stderr?.on('data', (chunk) => {
    stderr += chunk.toString();
  });

  const exitedEarly = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 4000);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });

  if (exitedEarly) {
    await fs.promises.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
    console.error(
      `Smoke test failed: process exited early (${JSON.stringify(exitedEarly)}).\n${stderr.trim()}`,
    );
    process.exit(1);
  }

  try {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 2000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  } catch {
    // Process already exited.
  } finally {
    await fs.promises.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }

  console.log(`Smoke test passed: ${path.basename(exePath)} stayed healthy for 4s.`);
}

void run();
