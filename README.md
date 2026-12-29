## Tools & Stack

- **Desktop & Runtime:** Electron 45, TypeScript, Rolldown (`main`, `extensionWorker` & `preload` bundles)
- **Frontend:** React 19, Vite 8, Tailwind CSS v4, `@iconify/react` (offline icon subsets)
- **Packaging & Security:** `bytenode` (`main.jsc`), `@electron/fuses`, `electron-updater`, `electron-builder`
- **Quality & Tests:** Biome (`lint` & `format`), TypeScript (`typecheck`), Node.js `node:test`

## Structure

| Path | Purpose |
| --- | --- |
| `src/main/main.ts` | Electron bootstrap, single-instance lock, timers & fatal guards |
| `src/main/ipc/` | Typed IPC handlers (`registerIpc.ts`) & origin/channel security (`security.ts`) |
| `src/main/windows/` | Window lifecycle (`mainWindow.ts`, `connectionsWindow.ts`, `splash.ts`, `trayMenu.ts`, `workspaceLayout.ts`) |
| `src/main/runtime/` | Game slots & Eco mode (`slots.ts`, `slotGeometry.ts`), stream hub & auto-bonus (`streams.ts`, `autoBonus.ts`, `streamCssKick.ts`, `streamCssTwitch.ts`), origin policies (`origins.ts`) |
| `src/main/storage/` | Atomic JSON config & backups (`store.ts`), resource metrics (`metricsLogger.ts`) |
| `src/main/extensions/` | CRX3 parser, Web Store installer/updater & worker (`crx.ts`, `extensions.ts`, `extensionWorker.ts`, `manifest.ts`) |
| `src/main/updater.ts` | Auto-update integration (`electron-updater`) |
| `src/preload/` | Context-isolated preloads (`main.ts`, `connections.ts`, `game.ts`, `gameOverview.ts`, `stream.ts`, `tray.ts`) |
| `src/renderer/` | React UI (`App.tsx`, `pages/`, `modals/`, `components/`, `state/`, `icons.ts`, `index.css`) |
| `src/shared/` | Shared IPC contracts & helpers (`types.ts`, `grid.ts`, `gameReadiness.ts`, `formatCompact.ts`, `streamFlags.ts`) |
| `scripts/` | Build, bytecode, fuses, icon generation, smoke & layout scripts (`build-main.mjs`, `build-bytecode.mjs`, `after-pack.cjs`, `generate-icons.mjs`, `smoke-packaged.mjs`, `test-layout.mjs`, `test-loader.mjs`) |
| `tests/` | Regression suite (`autoBonus.test.ts`, `crx.test.ts`, `formatCompact.test.ts`, `gameOverview.test.ts`, `gameReadiness.test.ts`, `runtime.test.ts`, `store.test.ts`, `streams.test.ts`, `windows.test.ts`, `layout/`) |
| `assets/` | App icons, logo, splash screens, installer BMPs & boost sprites (`avatar.png`, `icon.png`, `logo.png`, `pokeidle-gold.png`, `splash.html`, `splash-*.png`, `installer/{sidebar,header}.bmp`, `boosts/{xp,capture,shiny}.png`) |

## Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Generate icons, build `main` process & start Vite dev server |
| `npm start` | Build `main` & `renderer` and launch Electron |
| `npm run start:debug` | Launch Electron with DevTools Protocol on port `9223` |
| `npm run format` | Auto-format and organize imports with Biome |
| `npm run lint` | Run Biome lint & format check (`src/`, `scripts/`, `tests/`, `vite.config.mts`) |
| `npm run typecheck` | Run TypeScript checks (`tsconfig.json` and `tsconfig.main.json`) |
| `npm test` | Run native `node:test` regression suite |
| `npm run test:layout` | Build renderer and verify workspace bounds across display scales |
| `npm run smoke` | Run packaged app smoke verification |
| `npm run build` | Build `dist-electron/` and `dist/` |
| `npm run build:bytecode` | Compile `dist-electron/main/main.js` into `main.jsc` |
| `npm run dist` | Typecheck, test, build, compile bytecode & package into `release/` |
