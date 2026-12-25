import fs from 'node:fs';
import path from 'node:path';

export function validateManifest(dir: string): void {
  const file = path.join(dir, 'manifest.json');
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('Arquivo manifest.json inválido.');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (
    ![2, 3].includes(manifest?.manifest_version) ||
    typeof manifest.name !== 'string' ||
    !manifest.name.trim() ||
    typeof manifest.version !== 'string' ||
    !manifest.version.trim()
  ) {
    throw new Error('Nome, versão ou formato de manifesto inválido.');
  }
}
