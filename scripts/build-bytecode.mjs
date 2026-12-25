import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const mainDir = path.join(rootDir, 'dist-electron', 'main');
const mainJsPath = path.join(mainDir, 'main.js');
const mainBundlePath = path.join(mainDir, 'main.bundle.js');
const mainLoaderTmpPath = path.join(mainDir, 'main.loader.tmp');
const mainJscPath = path.join(mainDir, 'main.jsc');

if (!fs.existsSync(mainJsPath)) {
  throw new Error('dist-electron/main/main.js not found. Run npm run build first.');
}

const existingContent = fs.readFileSync(mainJsPath, 'utf8');
if (existingContent.includes("require('./main.jsc')") && existingContent.length < 256) {
  throw new Error(
    'dist-electron/main/main.js is already a bytenode loader. Run npm run build before npm run build:bytecode.',
  );
}

const require = createRequire(import.meta.url);
const electronBin = require('electron');
const bytenode = require('bytenode');

fs.rmSync(mainJscPath, { force: true });
fs.renameSync(mainJsPath, mainBundlePath);

let compiled = false;
try {
  await bytenode.compileFile({
    filename: mainBundlePath,
    output: mainJscPath,
    compileAsModule: true,
    electronMain: true,
    electronPath: electronBin,
  });

  if (!fs.existsSync(mainJscPath) || fs.statSync(mainJscPath).size === 0) {
    throw new Error('Generated main.jsc is missing or empty.');
  }

  fs.writeFileSync(
    mainLoaderTmpPath,
    "'use strict';\nrequire('bytenode');\nrequire('./main.jsc');\n",
    'utf8',
  );
  fs.renameSync(mainLoaderTmpPath, mainJsPath);
  compiled = true;
} finally {
  fs.rmSync(mainLoaderTmpPath, { force: true });
  if (compiled) {
    fs.rmSync(mainBundlePath, { force: true });
  } else if (fs.existsSync(mainBundlePath)) {
    fs.renameSync(mainBundlePath, mainJsPath);
  }
}
