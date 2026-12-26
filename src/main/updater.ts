import { app } from 'electron';
import type { AppUpdater } from 'electron-updater';
import type { UpdateStatus } from '../shared/types';

let updaterInstance: AppUpdater | null = null;
let installing = false;
let status: UpdateStatus = {
  status: 'idle',
  currentVersion: app.getVersion(),
};
let onStatusChange: ((next: UpdateStatus) => void) | null = null;

function setStatus(patch: Partial<UpdateStatus>): UpdateStatus {
  status = {
    ...status,
    currentVersion: app.getVersion(),
    ...patch,
  };
  onStatusChange?.(status);
  return status;
}

function ensureAutoUpdater(): AppUpdater {
  if (updaterInstance) return updaterInstance;
  const { autoUpdater } = require('electron-updater') as typeof import('electron-updater');
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('checking-for-update', () => {
    setStatus({ status: 'checking', version: undefined, percent: undefined, message: undefined });
  });
  autoUpdater.on('update-available', (info) => {
    setStatus({ status: 'available', version: info.version, percent: undefined, message: undefined });
  });
  autoUpdater.on('update-not-available', () => {
    setStatus({
      status: 'up-to-date',
      version: undefined,
      percent: undefined,
      message: 'Você já está na versão mais recente.',
    });
  });
  autoUpdater.on('download-progress', (progress) => {
    setStatus({ status: 'downloading', percent: Math.round(progress.percent), message: undefined });
  });
  autoUpdater.on('update-downloaded', (info) => {
    setStatus({ status: 'downloaded', version: info.version, percent: 100, message: undefined });
  });
  autoUpdater.on('error', (err) => {
    installing = false;
    setStatus({
      status: 'error',
      percent: undefined,
      message: err?.message || 'Falha ao verificar atualizações.',
    });
  });

  updaterInstance = autoUpdater;
  return autoUpdater;
}

// [Auto Updater]
export function initUpdater(callback: (next: UpdateStatus) => void): void {
  onStatusChange = callback;
}

export function getUpdateStatus(): UpdateStatus {
  return status;
}

export async function checkForUpdates(): Promise<UpdateStatus> {
  if (!app.isPackaged) {
    return setStatus({
      status: 'up-to-date',
      version: undefined,
      percent: undefined,
      message: 'Disponível apenas na versão instalada (.exe).',
    });
  }
  if (installing || ['checking', 'downloading', 'downloaded'].includes(status.status)) return status;
  try {
    const updater = ensureAutoUpdater();
    setStatus({ status: 'checking', message: undefined });
    await updater.checkForUpdates();
  } catch (err) {
    setStatus({
      status: 'error',
      message: err instanceof Error ? err.message : 'Falha ao verificar atualizações.',
    });
  }
  return status;
}

export async function downloadUpdate(): Promise<UpdateStatus> {
  if (!app.isPackaged || status.status !== 'available') return status;
  try {
    const updater = ensureAutoUpdater();
    setStatus({ status: 'downloading', percent: 0, message: undefined });
    await updater.downloadUpdate();
  } catch (err) {
    setStatus({
      status: 'error',
      message: err instanceof Error ? err.message : 'Falha ao baixar atualização.',
    });
  }
  return status;
}

export function isInstallingUpdate(): boolean {
  return installing;
}

export function installUpdate(): boolean {
  if (!app.isPackaged || status.status !== 'downloaded' || !updaterInstance || installing) return false;
  installing = true;
  try {
    updaterInstance.quitAndInstall();
    return true;
  } catch (err) {
    installing = false;
    setStatus({
      status: 'error',
      message: err instanceof Error ? err.message : 'Falha ao iniciar instalação da atualização.',
    });
    return false;
  }
}
