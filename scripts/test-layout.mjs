import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import electron from 'electron';
import { build } from 'rolldown';

const base = path.resolve('.ai-temp/codex');
fs.mkdirSync(base, { recursive: true });
const dir = fs.mkdtempSync(path.join(base, 'layout-'));
try {
  await build({
    input: 'tests/layout/electron.cjs',
    platform: 'node',
    external: ['electron'],
    output: { file: path.join(dir, 'check.cjs'), format: 'cjs' },
  });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  for (const scale of [1, 1.25, 1.5, 1.75, 2]) {
    const result = spawnSync(
      electron,
      [
        `--user-data-dir=${dir}/profile-${scale}`,
        `--force-device-scale-factor=${scale}`,
        path.join(dir, 'check.cjs'),
      ],
      { env, stdio: 'inherit', windowsHide: true, timeout: 45000 },
    );
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Layout check failed at ${scale * 100}%`);
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
