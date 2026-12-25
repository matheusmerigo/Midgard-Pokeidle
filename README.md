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
| `scripts/test-loader.mjs` | Native Node loader hook for running `tests/*.test.ts` |
| `src/main/` | Main process (`main.ts`), `WebContentsView` manager (`slots.ts`), stream hub (`streams.ts`), origin policies (`origins.ts`), CRX verifier/worker (`crx.ts`, `extensionWorker.ts`, `extensions.ts`, `manifest.ts`), updater (`updater.ts`), splash (`splash.ts`), tray (`trayMenu.ts`), and store (`store.ts`) |
| `src/preload/` | Context-isolated preload scripts (`preload.ts`, `hubPreload.ts`, `slotPreload.ts`, `streamPreload.ts`, `trayPreload.ts`) |
| `src/renderer/` | React UI (`App.tsx`, `metricsStore.ts`, `streamHelpers.ts`, `icons.ts`, `components/`, `index.css`) |
| `src/shared/types.ts` | Shared IPC and config types |
| `tests/` | Automated regression tests (`store.test.ts`, `crx.test.ts`, `runtime.test.ts`, `streams.test.ts`) |
| `assets/` | App icons, logo, and splash frames (`avatar.png`, `icon.png`, `logo.png`, `splash-*.png`) |

## Commands

| Command | Purpose |
| --- | --- |
| `npm start` | Build `main` & `renderer` and launch Electron |
| `npm run dev` | Generate icons, build `main` process, and start Vite dev server |
| `npm test` | Run native `node:test` regression suite |
| `npm run typecheck` | Run TypeScript type-checking (`tsconfig.json` and `tsconfig.main.json`) |
| `npm run build` | Build `dist-electron/` and `dist/` |
| `npm run build:bytecode` | Compile `dist-electron/main/main.js` into `main.jsc` |
| `npm run dist` | Typecheck, test, build, compile bytecode, and package into `release/` |
