# PokeIdle Hub

Aplicativo desktop multi-conta para **PokéIdle** com baixo consumo de recursos, sessões isoladas e integração com **Twitch** e **Kick**.

[![Release](https://img.shields.io/github/v/release/matheusmerigo/pokeidle-hub?style=for-the-badge&logo=github&logoColor=white&label=Release&labelColor=001220&color=004e89)](https://github.com/matheusmerigo/pokeidle-hub/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/matheusmerigo/pokeidle-hub/total?style=for-the-badge&logo=windows&logoColor=white&label=Downloads&labelColor=001220&color=004e89)](https://github.com/matheusmerigo/pokeidle-hub/releases)
[![Licença](https://img.shields.io/github/license/matheusmerigo/pokeidle-hub?style=for-the-badge&logo=opensourceinitiative&logoColor=white&label=Licença&labelColor=001220&color=004e89)](./LICENSE)

[Download](https://github.com/matheusmerigo/pokeidle-hub/releases/latest) · [Changelog](./CHANGELOG.md) · [Suporte](https://github.com/matheusmerigo/pokeidle-hub/issues)

## Download

| Plataforma | Pacote | Link |
| :---: | :---: | :---: |
| Windows x64 | Instalador (`.exe`) | [Baixar última versão](https://github.com/matheusmerigo/pokeidle-hub/releases/latest) |

> Se o **Windows SmartScreen** exibir aviso na primeira execução, clique em **Mais informações** → **Executar assim mesmo**.

## Recursos

| Recurso | Descrição |
| :--- | :--- |
| **Sessões Isoladas** | Cookies, logins e extensões independentes por conta. |
| **Modo Eco** | Reduz o uso de CPU/GPU em segundo plano com snapshots automáticos sem pausar o jogo. |
| **Stream Hub** | Suporte a Twitch e Kick com listas **Recomendados** e **Salvos** e ordenação por arrastar e soltar. |
| **Bônus Automático** | Lê saldo de pontos em tempo real e resgata **+15% XP**, **Captura** e **Shiny Boost** respeitando reserva mínima. |
| **Workspace** | Modo Grade ou Foco, zoom independente e controle rápido pela bandeja do sistema. |
| **Estabilidade** | Memory Guard, reconexão automática e limpeza de cache preservando seus logins. |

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
| `src/shared/` | IPC contracts, game telemetry and helpers (`types.ts`, `grid.ts`, `gameReadiness.ts`, `gameStreamTap.ts`, `overview.ts`, `formatCompact.ts`, `streamFlags.ts`) |
| `scripts/` | Build, bytecode, fuses, icon generation, smoke & layout scripts (`build-main.mjs`, `build-bytecode.mjs`, `after-pack.cjs`, `generate-icons.mjs`, `smoke-packaged.mjs`, `test-layout.mjs`, `test-loader.mjs`) |
| `tests/` | Regression suite (`autoBonus.test.ts`, `crx.test.ts`, `formatCompact.test.ts`, `gameOverview.test.ts`, `gameReadiness.test.ts`, `runtime.test.ts`, `store.test.ts`, `streams.test.ts`, `windows.test.ts`, `layout/`) |
| `assets/` | App and installer artwork (`brand/{avatar,logo,mark}.png`), `splash.html` and `game/boosts/{xp,capture,shiny}.png` |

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
