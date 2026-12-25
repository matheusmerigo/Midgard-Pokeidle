import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const rendererDir = path.join(rootDir, 'src', 'renderer');
const outFile = path.join(rendererDir, 'icons.ts');

const require = createRequire(import.meta.url);
const collections = {
  solar: require('@iconify-json/solar/icons.json'),
  ri: require('@iconify-json/ri/icons.json'),
};

const ICON_RE = /\b(solar|ri):([a-z0-9-]+)\b/g;
const used = { solar: new Set(), ri: new Set() };

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
      continue;
    }
    if (full === outFile) continue;
    if (!/\.(ts|tsx)$/.test(entry.name)) continue;
    const text = fs.readFileSync(full, 'utf8');
    let match;
    while ((match = ICON_RE.exec(text)) !== null) {
      used[match[1]].add(match[2]);
    }
  }
}

walk(rendererDir);

const lines = [
  "import { addCollection } from '@iconify/react';",
  '',
];

for (const [prefix, names] of Object.entries(used)) {
  const source = collections[prefix];
  const icons = {};
  const aliases = {};
  const missing = [];
  for (const name of [...names].sort()) {
    const data = source.icons[name];
    if (data) {
      icons[name] = data;
    } else if (source.aliases?.[name]) {
      const alias = source.aliases[name];
      if (source.icons[alias.parent]) {
        icons[alias.parent] = source.icons[alias.parent];
        aliases[name] = alias;
      } else {
        missing.push(name);
      }
    } else {
      missing.push(name);
    }
  }
  if (missing.length > 0) {
    throw new Error(`Missing icons in @iconify-json/${prefix}: ${missing.join(', ')}`);
  }
  const subset = {
    prefix,
    width: source.width ?? 24,
    height: source.height ?? 24,
    icons,
    ...(Object.keys(aliases).length > 0 ? { aliases } : {}),
  };
  lines.push(`addCollection(${JSON.stringify(subset)});`);
}

fs.writeFileSync(outFile, `${lines.join('\n')}\n`, 'utf8');
console.log(
  `Generated src/renderer/icons.ts (${used.solar.size} solar, ${used.ri.size} ri)`,
);
