'use strict';

const path = require('node:path');
const { flipFuses, getCurrentFuseWire, FuseState, FuseVersion, FuseV1Options } = require('@electron/fuses');

exports.default = async function afterPack(context) {
  const { appOutDir, electronPlatformName, packager } = context;
  const productName = packager.appInfo.productFilename;

  let executablePath;
  if (electronPlatformName === 'win32') {
    executablePath = path.join(appOutDir, `${productName}.exe`);
  } else if (electronPlatformName === 'darwin') {
    executablePath = path.join(appOutDir, `${productName}.app`);
  } else {
    executablePath = path.join(appOutDir, packager.executableName || productName.toLowerCase());
  }

  const desired = {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableCookieEncryption]: true,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
  };
  await flipFuses(executablePath, desired);
  const applied = await getCurrentFuseWire(executablePath);
  for (const [key, enabled] of Object.entries(desired)) {
    const expected = key === 'version' ? desired.version : enabled ? FuseState.ENABLE : FuseState.DISABLE;
    if (applied[key] !== expected) {
      throw new Error('Electron fuse verification failed for ' + (FuseV1Options[key] ?? key));
    }
  }
};
