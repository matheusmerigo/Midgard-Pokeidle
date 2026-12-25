import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const mainDir = path.join(rootDir, 'dist-electron', 'main');
const mainJsPath = path.join(mainDir, 'main.js');
const mainBundlePath = path.join(mainDir, 'main.bundle.js');
const mainJscPath = path.join(mainDir, 'main.jsc');

if (!fs.existsSync(mainJsPath)) {
  throw new Error('dist-electron/main/main.js not found. Run npm run build first.');
}

const require = createRequire(import.meta.url);
const electronBin = require('electron');

fs.rmSync(mainJscPath, { force: true });
fs.renameSync(mainJsPath, mainBundlePath);

try {
  execFileSync(
    electronBin,
    [
      '-e',
      'const bytenode = require("bytenode"); bytenode.compileFile({ filename: process.argv[1], output: process.argv[2], compileAsModule: true });',
      mainBundlePath,
      mainJscPath,
    ],
    {
      cwd: rootDir,
      stdio: 'inherit',
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    },
  );
  fs.writeFileSync(mainJsPath, "'use strict';\nrequire('bytenode');\nrequire('./main.jsc');\n", 'utf8');
} finally {
  fs.rmSync(mainBundlePath, { force: true });
}
