import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const isPreview = process.argv.includes('--preview');
const rootDir = path.resolve(import.meta.dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const version = pkg.version;

const releaseDir = path.join(rootDir, 'release');
const setupName = `Midgard Setup ${version}.exe`;
const setupPath = path.join(releaseDir, setupName);

if (!isPreview && !fs.existsSync(setupPath)) {
  throw new Error(`NSIS installer not found at ${setupPath}`);
}

const cscPath = path.join(
  process.env.WINDIR || 'C:\\Windows',
  'Microsoft.NET',
  'Framework64',
  'v4.0.30319',
  'csc.exe',
);
if (!fs.existsSync(cscPath)) {
  throw new Error(`.NET Framework csc.exe not found at ${cscPath}`);
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'midgard-installer-'));
try {
  const outExePath = isPreview ? path.join(tempDir, 'MidgardInstallerPreview.exe') : setupPath;
  const payloadPath = path.join(tempDir, 'MidgardPayload.exe');
  if (!isPreview) {
    fs.renameSync(setupPath, payloadPath);
  }

  const versionFile = path.join(tempDir, 'MidgardVersion.txt');
  fs.writeFileSync(versionFile, version, 'utf8');

  // Wrap PNG directly in a single-image ICO container (supported on Windows Vista+).
  const pngBytes = fs.readFileSync(path.join(rootDir, 'assets', 'brand', 'avatar.png'));
  const icoHeader = Buffer.alloc(22);
  icoHeader.writeUInt16LE(0, 0); // reserved
  icoHeader.writeUInt16LE(1, 2); // type: ICO
  icoHeader.writeUInt16LE(1, 4); // count: 1
  icoHeader.writeUInt8(0, 6); // width (0 = 256)
  icoHeader.writeUInt8(0, 7); // height (0 = 256)
  icoHeader.writeUInt8(0, 8); // color count
  icoHeader.writeUInt8(0, 9); // reserved
  icoHeader.writeUInt16LE(1, 10); // planes
  icoHeader.writeUInt16LE(32, 12); // bpp
  icoHeader.writeUInt32LE(pngBytes.length, 14); // size
  icoHeader.writeUInt32LE(22, 18); // offset
  const icoPath = path.join(tempDir, 'midgard.ico');
  fs.writeFileSync(icoPath, Buffer.concat([icoHeader, pngBytes]));

  const refDir = path.dirname(cscPath);
  const wpfDir = path.join(refDir, 'WPF');
  const args = [
    '/nologo',
    '/optimize+',
    '/target:winexe',
    '/platform:anycpu',
    `/win32icon:${icoPath}`,
    `/out:${outExePath}`,
    `/reference:${path.join(wpfDir, 'PresentationCore.dll')}`,
    `/reference:${path.join(wpfDir, 'PresentationFramework.dll')}`,
    `/reference:${path.join(wpfDir, 'WindowsBase.dll')}`,
    `/reference:${path.join(refDir, 'System.Xaml.dll')}`,
    `/reference:${path.join(refDir, 'System.Windows.Forms.dll')}`,
    ...(isPreview ? [] : [`/resource:${payloadPath},MidgardPayload.exe`]),
    `/resource:${path.join(rootDir, 'assets', 'brand', 'mark.png')},MidgardLogo.png`,
    `/resource:${versionFile},MidgardVersion.txt`,
    path.join(rootDir, 'scripts', 'installer', 'MidgardInstaller.cs'),
  ];

  execFileSync(cscPath, args, { stdio: 'inherit' });

  if (isPreview) {
    console.log('Opening Midgard installer in preview mode (no changes will be made)...');
    execFileSync(outExePath, ['--preview'], { stdio: 'inherit' });
  } else {
    // Update latest.yml sha512 and size to match the custom wrapper.
    const latestPath = path.join(releaseDir, 'latest.yml');
    if (fs.existsSync(latestPath)) {
      const finalBytes = fs.readFileSync(setupPath);
      const sha512 = crypto.createHash('sha512').update(finalBytes).digest('base64');
      const size = finalBytes.length;
      let yml = fs.readFileSync(latestPath, 'utf8');
      yml = yml.replace(/sha512:\s*.+/g, `sha512: ${sha512}`);
      yml = yml.replace(/size:\s*\d+/g, `size: ${size}`);
      fs.writeFileSync(latestPath, yml, 'utf8');
    }

    console.log(`Built custom dark Midgard installer: ${setupPath}`);
  }
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
