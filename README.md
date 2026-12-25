## Tools & Stack

- Electron + TypeScript + Rolldown (`main` & `preload` bundles)
- `bytenode` (V8 bytecode compilation for `main.jsc` in `dist`)
- React 19 + Vite + Tailwind CSS v4 (renderer UI)
- `@iconify/react` (icons)
- `electron-builder` (desktop packaging)

## Structure

| Path | Purpose |
| --- | --- |
| `scripts/build-main.mjs` | Rolldown bundler for `main` and `preload` entrypoints into `dist-electron/` |
| `scripts/build-bytecode.mjs` | Compiles `dist-electron/main/main.js` into `main.jsc` using Electron's V8 |
| `src/main/` | Main process (`main.ts`), `WebContentsView` manager (`slots.ts`), stream watcher/player (`streams.ts`), extension installer (`extensions.ts`), splash (`splash.ts`), tray menu (`trayMenu.ts`), and store (`store.ts`) |
| `src/preload/` | Context-isolated preload scripts (`preload.ts`, `slotPreload.ts`, `streamPreload.ts`, `trayPreload.ts`) |
| `src/renderer/` | React UI (`App.tsx`, `metricsStore.ts`, `streamHelpers.ts`, `components/`, `index.css`) |
| `src/shared/types.ts` | Shared IPC and config types |
| `assets/` | App icons, logo, and splash frames (`avatar.png`, `icon.png`, `logo.png`, `splash-*.png`) |

## Commands

| Command | Purpose |
| --- | --- |
| `npm start` | Build `main` & `renderer` and launch Electron |
| `npm run dev` | Build `main` process and start Vite dev server |
| `npm run typecheck` | Run TypeScript type-checking (`tsconfig.json` and `tsconfig.main.json`) |
| `npm run build` | Build `dist-electron/` and `dist/` |
| `npm run build:bytecode` | Compile `dist-electron/main/main.js` into `main.jsc` |
| `npm run dist` | Build, compile bytecode, and package installer/binaries into `release/` |
