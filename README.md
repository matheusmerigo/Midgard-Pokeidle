## Tools & Stack

- Electron + TypeScript (main & preload processes)
- React 19 + Vite + Tailwind CSS v4 (renderer UI)
- `@iconify/react` (icons)
- `electron-builder` (desktop packaging)

## Structure

- `src/main/` — Electron main process (`main.ts`), isolated `WebContentsView` & stream manager (`slots.ts`), JSON config store (`store.ts`), and popup menu (`popup.ts`)
- `src/preload/` — Context-isolated preload scripts (`preload.ts`, `slotPreload.ts`, `streamPreload.ts`, `popupPreload.ts`)
- `src/renderer/` — React UI (`App.tsx`, `components/`, `index.css`)
- `src/shared/types.ts` — Shared IPC and config types
- `assets/` — App icons and logo (`avatar.png`, `icon.png`, `logo.png`)

## Commands

- `npm start` — Build main & renderer and launch Electron
- `npm run dev` — Build main process and start Vite dev server
- `npm run typecheck` — Run TypeScript type-checking (`tsconfig.json` and `tsconfig.main.json`)
- `npm run build` — Build `dist-electron/` and `dist/`
- `npm run dist` — Build and package installer/binaries into `release/`
