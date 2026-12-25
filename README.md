## Tools & Stack

- Electron + TypeScript + Rolldown (main & preload bundles)
- React 19 + Vite + Tailwind CSS v4 (renderer UI)
- `@iconify/react` (icons)
- `electron-builder` (desktop packaging)

## Structure

- `scripts/build-main.mjs` — Rolldown bundler for `main` and `preload` entrypoints into `dist-electron/`
- `src/main/` — Electron main process (`main.ts`), isolated `WebContentsView` manager (`slots.ts`), stream watcher/player (`streams.ts`), Chrome extension installer (`extensions.ts`), splash window (`splash.ts`), tray menu (`trayMenu.ts`), and JSON config store (`store.ts`)
- `src/preload/` — Context-isolated preload scripts (`preload.ts`, `slotPreload.ts`, `streamPreload.ts`, `trayPreload.ts`)
- `src/renderer/` — React UI (`App.tsx`, `metricsStore.ts`, `streamHelpers.ts`, `components/`, `index.css`)
- `src/shared/types.ts` — Shared IPC and config types
- `assets/` — App icons, logo, and splash frames (`avatar.png`, `icon.png`, `logo.png`, `splash-25.png`, `splash-50.png`, `splash-75.png`, `splash-100.png`)

## Commands

- `npm start` — Build main & renderer and launch Electron
- `npm run dev` — Build main process and start Vite dev server
- `npm run typecheck` — Run TypeScript type-checking (`tsconfig.json` and `tsconfig.main.json`)
- `npm run build` — Build `dist-electron/` and `dist/`
- `npm run dist` — Build and package installer/binaries into `release/`
