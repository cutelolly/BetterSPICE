# UI source (`ui/src/`)

The BetterSPICE user interface: Preact and TypeScript, built by Vite from `ui/`. `main.tsx` is the start. It imports `./shell/browserMode` first (so the page reaches the app through the local server before any module asks `isDesktop()`), loads the design tokens, imports the AI control bridge `./agent/bridge`, starts the standing overstress watch (`startOverstress` from `./state/overstress`), and renders `App` from `./shell/App` inside a `PanelBoundary` error boundary. After the first frame it removes the splash, installs the tutorial (`installTutorial`) and, in the hosted web app only (`IS_WEB_APP` from `./web/mode`), starts the web modules.

The folders depend on each other in layers. `state/` holds the shared signals (`circuit.ts`, `ui.ts`, `sim.ts`) and imports `engine/` for types and `editor/` for document operations. `editor/` draws and edits the circuit and reads `state/circuit` and `state/ui` and the engine types and helpers (`engine/types`, `engine/format`, `engine/topology`). `engine/` runs simulations (WASM bridge, JavaScript fallback engines, live view) and imports only a few editor helpers (for example `editor/bypass`) and types from `state` and `panels`. `panels/` are the docked tools (library, inspector, scope, analysis) and import `state`, `editor`, `engine` and the shell helpers. `shell/` (`App.tsx`) assembles the window from the panels, the editor canvas (`CanvasSlot.tsx`) and the state. Imports use the `@/` alias for this folder. Type check with `npm run typecheck` in `ui/`.

## Files

| File | What it does |
|---|---|
| `main.tsx` | Entry point. Imports the browser-mode shim, tokens, AI bridge and overstress watch, then renders `App` in an error boundary and removes the splash. |
| `vite-env.d.ts` | Type declarations for Vite client types and the viewer font stylesheet import. |

## Folders

| Folder | What it holds |
|---|---|
| `agent/` | Bridge to the desktop app and the AI control API. |
| `calc/` | Calculator window with the simple calculators and their Advanced views. |
| `editor/` | Schematic canvas, editing operations and symbols. |
| `engine/` | Simulation engines, WASM bridge, live view and engine-side helpers. |
| `guide/` | In-app guide viewer and its context help. |
| `i18n/` | English baseline and Chinese interface messages, language persistence and command-label translation. |
| `import/` | Entry point for importing circuits from other tools. |
| `logic/` | Logic analyzer view and decoders. |
| `panels/` | Docked panels and dialogs (library, inspector, scope, analysis and others). |
| `share/` | Share-link encoding and decoding. |
| `shell/` | Window layout, menus, commands, dialogs and status bar. |
| `state/` | Shared signals for the circuit, the UI and the simulation. |
| `styles/` | Global style sheets and design tokens. |
| `symbol-editor/` | Editor for part symbols. |
| `tutorial/` | Quick intro and full tour. |
| `viewer/` | Read-only viewer build of the app. |
| `web/` | Features of the hosted web app. |
