import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'rolldown';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const outDir = path.join(rootDir, 'dist-electron');

fs.rmSync(outDir, { recursive: true, force: true });

const entries = [
  {
    input: path.join(rootDir, 'src/main/main.ts'),
    file: path.join(outDir, 'main/main.js'),
    platform: 'node',
    format: 'cjs',
    external: ['electron', 'adm-zip', 'electron-updater'],
  },
  {
    input: path.join(rootDir, 'src/main/extensionWorker.ts'),
    file: path.join(outDir, 'main/extensionWorker.js'),
    platform: 'node',
    format: 'cjs',
    external: ['electron', 'adm-zip'],
  },
  {
    input: path.join(rootDir, 'src/preload/preload.ts'),
    file: path.join(outDir, 'preload/preload.js'),
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
  },
  {
    input: path.join(rootDir, 'src/preload/hubPreload.ts'),
    file: path.join(outDir, 'preload/hubPreload.js'),
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
  },
  {
    input: path.join(rootDir, 'src/preload/slotPreload.ts'),
    file: path.join(outDir, 'preload/slotPreload.js'),
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
  },
  {
    input: path.join(rootDir, 'src/preload/streamPreload.ts'),
    file: path.join(outDir, 'preload/streamPreload.js'),
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
  },
  {
    input: path.join(rootDir, 'src/preload/trayPreload.ts'),
    file: path.join(outDir, 'preload/trayPreload.js'),
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
  },
];

for (const entry of entries) {
  await build({
    input: entry.input,
    platform: entry.platform,
    external: entry.external,
    output: {
      file: entry.file,
      format: entry.format,
      minify: true,
    },
  });
}
