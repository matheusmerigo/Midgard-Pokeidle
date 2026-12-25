import fs from 'node:fs';
import path from 'node:path';
import { verifyAndExtractCrxZip } from './crx';
import { validateManifest } from './manifest';

interface WorkerRequest {
  crxPath: string;
  stageDir: string;
  expectedExtId: string;
  maxEntries: number;
  maxUncompressedBytes: number;
}

const port = process.parentPort;

if (port) {
  port.once('message', (event: { data: WorkerRequest }) => {
    try {
      const req = event.data;
      const crxBuffer = fs.readFileSync(req.crxPath);
      const zipBuffer = verifyAndExtractCrxZip(crxBuffer, req.expectedExtId);

      const AdmZip = require('adm-zip') as typeof import('adm-zip');
      const zip = new AdmZip(zipBuffer);
      const entries = zip.getEntries();
      if (entries.length > req.maxEntries) {
        throw new Error('Extensão contém arquivos demais.');
      }

      const stageBase = path.resolve(req.stageDir);
      fs.mkdirSync(stageBase, { recursive: true });
      let actualTotalSize = 0;

      for (const entry of entries) {
        const resolved = path.resolve(stageBase, entry.entryName);
        if (resolved !== stageBase && !resolved.startsWith(stageBase + path.sep)) {
          throw new Error('Arquivo CRX contém caminho inválido.');
        }
        if (entry.isDirectory) {
          fs.mkdirSync(resolved, { recursive: true });
          continue;
        }
        const declaredSize = Math.max(0, entry.header.size || 0);
        if (
          declaredSize > req.maxUncompressedBytes ||
          actualTotalSize + declaredSize > req.maxUncompressedBytes
        ) {
          throw new Error('Extensão descompactada excede o limite permitido (50 MB).');
        }
        const data = entry.getData();
        actualTotalSize += data.length;
        if (actualTotalSize > req.maxUncompressedBytes) {
          throw new Error('Extensão descompactada excede o limite permitido (50 MB).');
        }
        fs.mkdirSync(path.dirname(resolved), { recursive: true });
        fs.writeFileSync(resolved, data, { flag: 'wx' });
      }

      validateManifest(stageBase);
      port.postMessage({ ok: true });
    } catch (err) {
      port.postMessage({
        ok: false,
        error: err instanceof Error ? err.message : 'Falha ao validar/extrair extensão.',
      });
    } finally {
      setImmediate(() => process.exit(0));
    }
  });
}
