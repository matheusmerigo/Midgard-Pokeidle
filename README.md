## Tools & Stack

- Electron + TypeScript + Rolldown (`main`, `extensionWorker` & `preload` bundles)
- `bytenode` (V8 bytecode compilation for `main.jsc` in `dist`)
- `@electron/fuses` + `electron-updater` (hardened desktop packaging & auto-update)
- React 19 + Vite + Tailwind CSS v4 (renderer UI)
- `@iconify/react` with offline bundled icon subsets
- Node.js native test runner (`node:test`)

## Structure

| Path | Purpose |
| --- | --- |
| `scripts/build-main.mjs` | Rolldown bundler for `main`, `extensionWorker`, and `preload` entrypoints |
| `scripts/build-bytecode.mjs` | Compiles `dist-electron/main/main.js` into `main.jsc` via `electronMain: true` |
| `scripts/after-pack.cjs` | Applies Electron fuses and verifies their values on the packaged executable |
| `scripts/generate-icons.mjs` | Generates `src/renderer/icons.ts` with only used Iconify icons |
| `scripts/smoke-packaged.mjs` | Packaged app smoke verification script |
| `scripts/test-layout.mjs` | Active workspace bounds verification across resize and display scales |
| `scripts/test-loader.mjs` | Native Node loader hook for running `tests/*.test.ts` |
| `src/main/` | Bootstrap (`main.ts`), `ipc/` (`registerIpc.ts`, `security.ts`), `windows/` (`mainWindow.ts`, `connectionsWindow.ts`, `splash.ts`, `trayMenu.ts`, `workspaceLayout.ts`), `runtime/` (`autoBonus.ts`, `origins.ts`, `slotGeometry.ts`, `slots.ts`, `streamCssKick.ts`, `streamCssTwitch.ts`, `streams.ts`), `storage/` (`store.ts`, `metricsLogger.ts`), `extensions/` (`crx.ts`, `extensionWorker.ts`, `extensions.ts`, `manifest.ts`), and `updater.ts` |
| `src/preload/` | Context-isolated preload scripts (`main.ts`, `connections.ts`, `game.ts`, `gameOverview.ts`, `stream.ts`, `tray.ts`) |
| `src/renderer/` | React UI (`App.tsx`, `pages/`, `modals/`, `components/`, `state/`, `icons.ts`, `index.css`) |
| `src/shared/` | Shared types & helpers (`types.ts`, `grid.ts`, `gameReadiness.ts`, `formatCompact.ts`, `streamFlags.ts`) |
| `tests/` | Automated regression suite (`autoBonus.test.ts`, `crx.test.ts`, `formatCompact.test.ts`, `gameOverview.test.ts`, `gameReadiness.test.ts`, `runtime.test.ts`, `store.test.ts`, `streams.test.ts`, `windows.test.ts`, `layout/`) |
| `assets/` | App icons, logo, splash frames, and boost sprites (`avatar.png`, `icon.png`, `logo.png`, `pokeidle-gold.png`, `splash.html`, `splash-*.png`, `boosts/xp.png`, `boosts/capture.png`, `boosts/shiny.png`) |

## Commands

| Command | Purpose |
| --- | --- |
| `npm start` | Build `main` & `renderer` and launch Electron |
| `npm run start:debug` | Launch Electron with local DevTools Protocol debugging on port `9223` |
| `npm run dev` | Generate icons, build `main` process, and start Vite dev server |
| `npm test` | Run native `node:test` regression suite |
| `npm run test:layout` | Build the renderer and check active workspace bounds across resize and five display scales |
| `npm run smoke` | Run packaged smoke check |
| `npm run typecheck` | Run TypeScript type-checking (`tsconfig.json` and `tsconfig.main.json`) |
| `npm run lint` | Run Biome lint & format check (`src/`, `scripts/`, `tests/`, `vite.config.mts`) |
| `npm run format` | Auto-format and organize imports with Biome |
| `npm run build` | Build `dist-electron/` and `dist/` |
| `npm run build:bytecode` | Compile `dist-electron/main/main.js` into `main.jsc` |
| `npm run dist` | Typecheck, test, build, compile bytecode, and package into `release/` |
