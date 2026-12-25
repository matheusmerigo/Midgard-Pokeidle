import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow, net } from 'electron';

export interface WebStoreSearchResult {
  id: string;
  name: string;
  iconUrl?: string;
}

const WEBSTORE_ID_RE = /(?:\/detail\/(?:[^/?#]+\/)?|^)([a-p]{32})(?:[/?#]|$)/i;

export function extractWebStoreId(input: string): string | null {
  const match = WEBSTORE_ID_RE.exec(input.trim());
  return match ? match[1].toLowerCase() : null;
}

export function readManifestName(dir: string, fallback: string): string {
  const manifestPath = path.join(dir, 'manifest.json');
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { name?: string };
    const rawName = String(manifest?.name ?? '').trim();
    if (!rawName) return fallback;
    if (!rawName.startsWith('__MSG_')) return rawName.slice(0, 48);

    const msgKey = rawName.replace(/^__MSG_/, '').replace(/__$/, '');
    for (const locale of ['pt_BR', 'en', 'en_US']) {
      const msgFile = path.join(dir, '_locales', locale, 'messages.json');
      if (!fs.existsSync(msgFile)) continue;
      try {
        const messages = JSON.parse(fs.readFileSync(msgFile, 'utf8')) as Record<string, { message?: string }>;
        const resolved = messages?.[msgKey]?.message ?? messages?.[msgKey.toLowerCase()]?.message;
        if (resolved && resolved.trim()) return resolved.trim().slice(0, 48);
      } catch {
        // Ignore malformed locale file.
      }
    }
    return fallback;
  } catch {
    return fallback;
  }
}

function extractZipFromCrx(buffer: Buffer): Buffer {
  if (buffer.length < 16) {
    throw new Error('Arquivo CRX inválido ou vazio.');
  }

  let zipOffset = -1;
  if (buffer.toString('ascii', 0, 4) === 'Cr24') {
    const version = buffer.readUInt32LE(4);
    if (version === 3) {
      zipOffset = 12 + buffer.readUInt32LE(8);
    } else if (version === 2) {
      zipOffset = 16 + buffer.readUInt32LE(8) + buffer.readUInt32LE(12);
    }
  }

  if (zipOffset < 0 || zipOffset + 4 > buffer.length || buffer[zipOffset] !== 0x50 || buffer[zipOffset + 1] !== 0x4b) {
    const pkIndex = buffer.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    if (pkIndex < 0) {
      throw new Error('Formato CRX não reconhecido.');
    }
    zipOffset = pkIndex;
  }

  return buffer.subarray(zipOffset);
}

export async function installChromeWebStoreExtension(
  rawIdOrUrl: string,
  extensionsRootDir: string,
  preferredName?: string,
): Promise<{ id: string; name: string; path: string }> {
  const extId = extractWebStoreId(rawIdOrUrl);
  if (!extId) {
    throw new Error('ID ou link da Chrome Web Store inválido.');
  }

  const targetDir = path.join(extensionsRootDir, extId);
  if (fs.existsSync(path.join(targetDir, 'manifest.json'))) {
    const name = readManifestName(targetDir, preferredName || extId);
    return { id: extId, name, path: targetDir };
  }

  const crxUrl =
    `https://clients2.google.com/service/update2/crx?response=redirect&prodversion=130.0.0.0&acceptformat=crx2,crx3&x=id%3D${extId}%26uc`;
  const res = await net.fetch(crxUrl, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) {
    throw new Error(`Falha ao baixar extensão (HTTP ${res.status}).`);
  }

  const crxBuffer = Buffer.from(await res.arrayBuffer());
  const zipBuffer = extractZipFromCrx(crxBuffer);

  fs.mkdirSync(extensionsRootDir, { recursive: true });
  const stageDir = path.join(extensionsRootDir, `.tmp-${extId}-${Date.now()}`);
  try {
    const AdmZip = require('adm-zip') as typeof import('adm-zip');
    const zip = new AdmZip(zipBuffer);
    const stageBase = path.resolve(stageDir);
    for (const entry of zip.getEntries()) {
      const resolved = path.resolve(stageBase, entry.entryName);
      if (resolved !== stageBase && !resolved.startsWith(stageBase + path.sep)) {
        throw new Error('Arquivo CRX contém caminho inválido.');
      }
    }
    zip.extractAllTo(stageDir, true);
    if (!fs.existsSync(path.join(stageDir, 'manifest.json'))) {
      throw new Error('Extensão baixada não contém manifest.json.');
    }
    fs.rmSync(targetDir, { recursive: true, force: true });
    fs.renameSync(stageDir, targetDir);
  } catch (err) {
    fs.rmSync(stageDir, { recursive: true, force: true });
    throw err;
  }

  const name = readManifestName(targetDir, preferredName || extId);
  return { id: extId, name, path: targetDir };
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
    searchWin.webContents.setAudioMuted(true);
    const searchUrl = `https://chromewebstore.google.com/search/${encodeURIComponent(trimmed)}`;
    let loadTimeout: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        searchWin.loadURL(searchUrl),
        new Promise<void>((resolve) => {
          loadTimeout = setTimeout(resolve, 10_000);
        }),
      ]);
    } finally {
      if (loadTimeout) clearTimeout(loadTimeout);
    }

    const results = (await searchWin.webContents.executeJavaScript(`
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
    `)) as WebStoreSearchResult[];

    return Array.isArray(results) ? results : [];
  } finally {
    if (!searchWin.isDestroyed()) searchWin.destroy();
  }
}
