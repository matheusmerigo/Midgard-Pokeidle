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
    input: path.join(rootDir, 'src/main/extensions/extensionWorker.ts'),
    file: path.join(outDir, 'main/extensionWorker.js'),
    platform: 'node',
    format: 'cjs',
    external: ['electron', 'adm-zip'],
  },
  {
    input: path.join(rootDir, 'src/preload/main.ts'),
    file: path.join(outDir, 'preload/main.js'),
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
  },
  {
    input: path.join(rootDir, 'src/preload/connections.ts'),
    file: path.join(outDir, 'preload/connections.js'),
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
  },
  {
    input: path.join(rootDir, 'src/preload/game.ts'),
    file: path.join(outDir, 'preload/game.js'),
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
  },
  {
    input: path.join(rootDir, 'src/preload/stream.ts'),
    file: path.join(outDir, 'preload/stream.js'),
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
  },
  {
    input: path.join(rootDir, 'src/preload/tray.ts'),
    file: path.join(outDir, 'preload/tray.js'),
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
