import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow, net, utilityProcess } from 'electron';
import { validateManifest } from './manifest';

export interface WebStoreSearchResult {
  id: string;
  name: string;
  iconUrl?: string;
}

const WEBSTORE_ID_RE = /(?:\/detail\/(?:[^/?#]+\/)?|^)([a-p]{32})(?:[/?#]|$)/i;
const MAX_CRX_DOWNLOAD_BYTES = 25 * 1024 * 1024;
const MAX_CRX_ENTRIES = 2000;
const MAX_CRX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;
const WORKER_TIMEOUT_MS = 30_000;

export function extractWebStoreId(input: string): string | null {
  const match = WEBSTORE_ID_RE.exec(input.trim());
  return match?.[1]?.toLowerCase() ?? null;
}

export function fixMojibake(raw: string): string {
  if (!/Ã[\x80-\xbf]|Â[\x80-\xbf]/.test(raw)) return raw;
  try {
    const decoded = Buffer.from(raw, 'latin1').toString('utf8');
    if (decoded && !decoded.includes('\ufffd')) return decoded;
  } catch {
    // Keep original if conversion fails.
  }
  return raw;
}

export function readManifestName(dir: string, fallback: string): string {
  const manifestPath = path.join(dir, 'manifest.json');
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { name?: string };
    const rawName = String(manifest?.name ?? '').trim();
    if (!rawName) return fallback;
    if (!rawName.startsWith('__MSG_')) return fixMojibake(rawName).slice(0, 48);

    const msgKey = rawName.replace(/^__MSG_/, '').replace(/__$/, '');
    for (const locale of ['pt_BR', 'en', 'en_US']) {
      const msgFile = path.join(dir, '_locales', locale, 'messages.json');
      if (!fs.existsSync(msgFile)) continue;
      try {
        const messages = JSON.parse(fs.readFileSync(msgFile, 'utf8')) as Record<string, { message?: string }>;
        const resolved = messages?.[msgKey]?.message ?? messages?.[msgKey.toLowerCase()]?.message;
        if (resolved?.trim()) return fixMojibake(resolved.trim()).slice(0, 48);
      } catch {
        // Ignore malformed locale file.
      }
    }
    return fallback;
  } catch {
    return fallback;
  }
}

export function readExtensionMeta(dir: string): { name?: string; icon?: string; version?: string } {
  const manifestPath = path.join(dir, 'manifest.json');
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      name?: string;
      version?: string;
      icons?: Record<string, string>;
      action?: { default_icon?: Record<string, string> | string };
      browser_action?: { default_icon?: Record<string, string> | string };
    };
    const name = readManifestName(dir, '');
    const version = typeof manifest.version === 'string' ? manifest.version.trim().slice(0, 16) : undefined;
    const iconMap =
      manifest.icons ??
      (typeof manifest.action?.default_icon === 'object' ? manifest.action.default_icon : undefined) ??
      (typeof manifest.browser_action?.default_icon === 'object'
        ? manifest.browser_action.default_icon
        : undefined);
    let relIcon: string | undefined;
    if (iconMap && typeof iconMap === 'object') {
      for (const size of ['48', '64', '32', '128', '16']) {
        if (typeof iconMap[size] === 'string' && iconMap[size].trim()) {
          relIcon = iconMap[size].trim();
          break;
        }
      }
      if (!relIcon) {
        const first = Object.values(iconMap).find((v) => typeof v === 'string' && v.trim());
        if (first) relIcon = first.trim();
      }
    } else if (typeof manifest.action?.default_icon === 'string') {
      relIcon = manifest.action.default_icon.trim();
    }

    let icon: string | undefined;
    if (relIcon) {
      const rootResolved = path.resolve(dir);
      const iconPath = path.resolve(rootResolved, relIcon.replace(/^\/+/, ''));
      if (iconPath.startsWith(`${rootResolved}${path.sep}`) && fs.existsSync(iconPath)) {
        const stat = fs.statSync(iconPath);
        if (stat.isFile() && stat.size > 0 && stat.size <= 64 * 1024) {
          const ext = path.extname(iconPath).toLowerCase();
          const mime =
            ext === '.webp'
              ? 'image/webp'
              : ext === '.jpg' || ext === '.jpeg'
                ? 'image/jpeg'
                : ext === '.svg'
                  ? 'image/svg+xml'
                  : 'image/png';
          icon = `data:${mime};base64,${fs.readFileSync(iconPath).toString('base64')}`;
        }
      }
    }
    return { ...(name ? { name } : {}), ...(icon ? { icon } : {}), ...(version ? { version } : {}) };
  } catch {
    return {};
  }
}

async function downloadCrxToFile(url: string, destPath: string): Promise<void> {
  const res = await net.fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`Falha ao baixar extensão (HTTP ${res.status}).`);
  }

  const contentLength = Number(res.headers.get('content-length') || 0);
  if (contentLength > MAX_CRX_DOWNLOAD_BYTES) {
    await res.body?.cancel().catch(() => {});
    throw new Error('Extensão excede o limite máximo permitido (25 MB).');
  }

  const fh = await fs.promises.open(destPath, 'w');
  try {
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      let downloaded = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          downloaded += value.byteLength;
          if (downloaded > MAX_CRX_DOWNLOAD_BYTES) {
            await reader.cancel().catch(() => {});
            throw new Error('Extensão excede o limite máximo permitido (25 MB).');
          }
          await fh.writeFile(value);
        }
      } finally {
        reader.releaseLock();
      }
    } else {
      throw new Error('Resposta da loja sem fluxo de dados.');
    }
  } finally {
    await fh.close();
  }
}

function runExtractionWorker(crxPath: string, stageDir: string, expectedExtId: string): Promise<void> {
  const workerPath = path.resolve(__dirname, './extensionWorker.js');
  return new Promise<void>((resolve, reject) => {
    const child = utilityProcess.fork(workerPath, [], {
      serviceName: 'Midgard Extension Installer',
    });
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      if (err) reject(err);
      else resolve();
    };
    const timer = setTimeout(() => {
      finish(new Error('Tempo limite excedido ao extrair extensão.'));
    }, WORKER_TIMEOUT_MS);

    child.once('message', (msg: { ok?: boolean; error?: string }) => {
      if (msg?.ok) finish();
      else finish(new Error(msg?.error || 'Falha ao validar/extrair extensão.'));
    });
    child.once('exit', (code) => {
      if (!settled) {
        finish(new Error(`Processo de extração encerrado inesperadamente (código ${code}).`));
      }
    });
    child.postMessage({
      crxPath,
      stageDir,
      expectedExtId,
      maxEntries: MAX_CRX_ENTRIES,
      maxUncompressedBytes: MAX_CRX_UNCOMPRESSED_BYTES,
    });
  });
}

type InstalledExtension = { id: string; name: string; path: string };
const installations = new Map<string, Promise<InstalledExtension>>();
const extensionLocks = new Map<string, Promise<unknown>>();
const swappingPaths = new Set<string>();
const WEBSTORE_DIR_RE = /^[a-p]{32}$/;

export function compareExtensionVersions(left: string, right: string): number {
  const parts = (version: string) => {
    if (!/^\d+(?:\.\d+){0,3}$/.test(version)) throw new Error('Versão de extensão inválida.');
    return version.split('.').map(Number);
  };
  const a = parts(left);
  const b = parts(right);
  for (let i = 0; i < 4; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return Math.sign(diff);
  }
  return 0;
}

export async function checkChromeWebStoreExtensionUpdate(extensionPath: string): Promise<boolean> {
  const extId = path.basename(path.resolve(extensionPath));
  if (!WEBSTORE_DIR_RE.test(extId)) return false;
  const currentVersion = installedVersion(path.resolve(extensionPath));
  const params = new URLSearchParams({
    response: 'updatecheck',
    prodversion: process.versions.chrome || '130.0.0.0',
    x: `id=${extId}&uc`,
  });
  const response = await net.fetch(`https://clients2.google.com/service/update2/crx?${params}`, {
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error(`Chrome Web Store respondeu HTTP ${response.status}.`);
  const xml = await response.text();
  const version = /<app\b[^>]*\bversion="([\d.]+)"/i.exec(xml)?.[1];
  return Boolean(version && compareExtensionVersions(version, currentVersion) > 0);
}

export function managedWebStoreId(extensionPath: string, extensionsRootDir: string): string | null {
  const root = path.resolve(extensionsRootDir);
  const resolved = path.resolve(extensionPath);
  if (path.dirname(resolved) !== root) return null;
  const name = path.basename(resolved);
  return WEBSTORE_DIR_RE.test(name) ? name : null;
}

function installedVersion(dir: string): string {
  validateManifest(dir);
  const manifest = JSON.parse(
    fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8').replace(/^\uFEFF/, ''),
  ) as {
    version: string;
  };
  const version = manifest.version;
  compareExtensionVersions(version, version);
  return version;
}

export async function installChromeWebStoreExtension(
  rawIdOrUrl: string,
  extensionsRootDir: string,
  preferredName?: string,
): Promise<InstalledExtension> {
  const extId = extractWebStoreId(rawIdOrUrl);
  if (!extId) {
    throw new Error('ID ou link da Chrome Web Store inválido.');
  }

  const targetDir = path.resolve(extensionsRootDir, extId);
  const pending = installations.get(targetDir);
  if (pending) return pending;
  const prevLock = extensionLocks.get(targetDir);
  const task = (async () => {
    if (prevLock) await prevLock.catch(() => {});
    return installExtension(extId, targetDir, preferredName);
  })().finally(() => {
    installations.delete(targetDir);
    if (extensionLocks.get(targetDir) === task) extensionLocks.delete(targetDir);
  });
  installations.set(targetDir, task);
  extensionLocks.set(targetDir, task);
  return task;
}

export async function recoverWebStoreExtensionPath(
  extensionPath: string,
  extensionsRootDir: string,
): Promise<void> {
  const extId = managedWebStoreId(extensionPath, extensionsRootDir);
  if (!extId) return;
  const targetDir = path.resolve(extensionPath);
  if (swappingPaths.has(targetDir)) return;
  const backupDir = path.join(extensionsRootDir, `.backup-${extId}`);
  if (!fs.existsSync(backupDir)) return;
  if (!fs.existsSync(targetDir)) {
    await fs.promises.rename(backupDir, targetDir);
  }
}

export async function updateChromeWebStoreExtension(
  extensionPath: string,
  extensionsRootDir: string,
  hooks: { unload: () => Promise<void>; load: () => Promise<void> },
): Promise<InstalledExtension & { updated: boolean; version: string }> {
  const extId = managedWebStoreId(extensionPath, extensionsRootDir);
  if (!extId) throw new Error('A atualização só está disponível para extensões instaladas pela loja.');
  const currentPath = path.resolve(extensionPath);
  const lockKey = path.resolve(extensionsRootDir, extId);
  const prevLock = extensionLocks.get(lockKey);
  const task = (async (): Promise<InstalledExtension & { updated: boolean; version: string }> => {
    if (prevLock) await prevLock.catch(() => {});
    await recoverWebStoreExtensionPath(currentPath, extensionsRootDir);
    if (!(await fs.promises.lstat(currentPath)).isDirectory()) throw new Error('Pasta da extensão inválida.');
    const currentVersion = installedVersion(currentPath);
    const backupDir = path.join(extensionsRootDir, `.backup-${extId}`);

    const chromeVersion = process.versions.chrome || '130.0.0.0';
    const crxUrl = `https://clients2.google.com/service/update2/crx?response=redirect&prodversion=${encodeURIComponent(chromeVersion)}&acceptformat=crx2,crx3&x=id%3D${extId}%26uc`;
    const temp = await fs.promises.mkdtemp(path.join(extensionsRootDir, `.tmp-${extId}-`));
    const stageDir = path.join(temp, 'unpacked');
    try {
      await downloadCrxToFile(crxUrl, path.join(temp, 'download.crx'));
      await runExtractionWorker(path.join(temp, 'download.crx'), stageDir, extId);
      const version = installedVersion(stageDir);
      if (compareExtensionVersions(version, currentVersion) <= 0) {
        return {
          id: extId,
          name: readManifestName(currentPath, extId),
          path: currentPath,
          version: currentVersion,
          updated: false,
        };
      }
      if (fs.existsSync(backupDir)) {
        await fs.promises.rm(backupDir, { recursive: true, force: true });
      }
      swappingPaths.add(currentPath);
      try {
        await hooks.unload();
        await fs.promises.rename(currentPath, backupDir);
        await fs.promises.rename(stageDir, currentPath);
        await hooks.load();
        await fs.promises.rm(backupDir, { recursive: true, force: true }).catch(console.error);
      } catch (error) {
        await hooks.unload();
        if (fs.existsSync(backupDir)) {
          if (fs.existsSync(currentPath)) await fs.promises.rename(currentPath, stageDir);
          await fs.promises.rename(backupDir, currentPath);
        }
        await hooks.load();
        throw error;
      } finally {
        swappingPaths.delete(currentPath);
      }
      return {
        id: extId,
        name: readManifestName(currentPath, extId),
        path: currentPath,
        version,
        updated: true,
      };
    } finally {
      await fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 3 }).catch(console.error);
    }
  })().finally(() => {
    if (extensionLocks.get(lockKey) === task) extensionLocks.delete(lockKey);
  });
  extensionLocks.set(lockKey, task);
  return task;
}

async function installExtension(
  extId: string,
  targetDir: string,
  preferredName?: string,
): Promise<InstalledExtension> {
  const extensionsRootDir = path.dirname(targetDir);
  await recoverWebStoreExtensionPath(targetDir, extensionsRootDir);
  if (fs.existsSync(targetDir)) {
    if (!(await fs.promises.lstat(targetDir)).isDirectory())
      throw new Error('Diretório de extensão inválido.');
    validateManifest(targetDir);
    const name = readManifestName(targetDir, preferredName || extId);
    return { id: extId, name, path: targetDir };
  }

  const chromeVersion = process.versions.chrome || '130.0.0.0';
  const crxUrl = `https://clients2.google.com/service/update2/crx?response=redirect&prodversion=${encodeURIComponent(chromeVersion)}&acceptformat=crx2,crx3&x=id%3D${extId}%26uc`;

  await fs.promises.mkdir(extensionsRootDir, { recursive: true });
  const temp = await fs.promises.mkdtemp(path.join(extensionsRootDir, `.tmp-${extId}-`));
  const stageDir = path.join(temp, 'unpacked');
  const crxPath = path.join(temp, 'download.crx');
  try {
    await downloadCrxToFile(crxUrl, crxPath);
    await runExtractionWorker(crxPath, stageDir, extId);
    await fs.promises.rename(stageDir, targetDir);
  } finally {
    await fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 3 }).catch(console.error);
  }

  const name = readManifestName(targetDir, preferredName || extId);
  return { id: extId, name, path: targetDir };
}

async function withSearchDeadline<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Tempo limite excedido na pesquisa de extensões.')),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function searchChromeWebStore(query: string): Promise<WebStoreSearchResult[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const directId = extractWebStoreId(trimmed);
  if (directId) {
    return [{ id: directId, name: `Extensão (${directId.slice(0, 8)}...)` }];
  }

  const searchWin = new BrowserWindow({
    width: 1024,
    height: 760,
    show: false,
    skipTaskbar: true,
    webPreferences: {
      partition: 'temp:webstore-search',
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
    },
  });

  try {
    searchWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    searchWin.webContents.setAudioMuted(true);
    const searchUrl = `https://chromewebstore.google.com/search/${encodeURIComponent(trimmed)}`;
    const loadWork = searchWin.loadURL(searchUrl);
    loadWork.catch(() => {});
    await withSearchDeadline(loadWork, 10_000);

    const scan = searchWin.webContents.executeJavaScript(`
      new Promise((resolve) => {
        const deadline = Date.now() + 6000;
        const scan = () => {
          const links = Array.from(document.querySelectorAll('a[href*="/detail/"]'));
          const seen = new Set();
          const out = [];
          for (const a of links) {
            const href = a.getAttribute('href') || a.href || '';
            const match = href.match(/\\/detail\\/(?:[^/?#]+\\/)?([a-p]{32})/i);
            if (!match) continue;
            const id = match[1].toLowerCase();
            if (seen.has(id)) continue;
            const card = a.closest('[data-item-id], [role="listitem"]') || a.parentElement?.parentElement || a.parentElement || a;
            const heading = card.querySelector('h2, h3, [role="heading"]');
            const headingText = (heading?.textContent || '').trim();
            const cardLines = (card.textContent || '')
              .split('\\n')
              .map((s) => s.trim())
              .filter((s) => s.length > 1 && s.length < 80);
            const slugMatch = href.match(/\\/detail\\/([^/?#]+)\\/[a-p]{32}/i);
            const slugName = slugMatch ? decodeURIComponent(slugMatch[1]).replace(/[-_]+/g, ' ').trim() : '';
            const name = headingText || a.getAttribute('aria-label') || cardLines[0] || slugName || id;
            const imgs = Array.from(card.querySelectorAll('img'));
            const iconImg = imgs.find((im) => {
              const s = im.currentSrc || im.src || im.getAttribute('data-src') || '';
              return s.startsWith('http') && !s.includes('data:image');
            });
            const iconUrl = iconImg ? (iconImg.currentSrc || iconImg.src || iconImg.getAttribute('data-src') || undefined) : undefined;
            seen.add(id);
            out.push({ id, name: name.slice(0, 64), iconUrl });
            if (out.length >= 12) break;
          }
          if (out.length > 0 || Date.now() >= deadline) {
            resolve(out);
            return;
          }
          setTimeout(scan, 250);
        };
        scan();
      });
    `);
    scan.catch(() => {});
    const results = await withSearchDeadline(scan, 7_000);

    return Array.isArray(results) ? results : [];
  } finally {
    if (!searchWin.isDestroyed()) {
      (searchWin.webContents as { stop?: () => void }).stop?.();
      searchWin.destroy();
    }
  }
}
