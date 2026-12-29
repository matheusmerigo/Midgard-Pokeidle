# Project Guidelines

## Commands
- `npm run dev` — generate icons, build main process, and start Vite dev server
- `npm run typecheck` — run TypeScript checks (`tsconfig.json` and `tsconfig.main.json`)
- `npm run lint` — run Biome lint and format checks
- `npm test` — run native `node:test` regression suite
- `npm run build` — build `dist-electron/` and `dist/`

## Conventions
- Keep Electron `main`, `preload`, and `renderer` boundaries strictly typed and context-isolated.
- Run `npm run typecheck`, `npm run lint`, and `npm test` before committing changes.
- Never commit `dist/`, `dist-electron/`, `release/`, or `.ai-temp/` artifacts.
