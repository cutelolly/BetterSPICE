# Desktop bridge and AI control API (`ui/src/agent/`)

The link between the webview and the outside. `bridge.ts` is the in-webview side of the AI control API (JSON-RPC to the desktop app over a local WebSocket, or to `bspice serve` in development) and is imported by `main.tsx`. `desktop.ts` wraps the Tauri commands of `src-tauri/src/commands.rs` and rejects with a clear message in the browser. `desktop-shell.ts` adds the desktop-only menu and window glue. `packed.ts` decodes the packed simulation results of `src-tauri/src/packed.rs`. Many modules in `state/`, `shell/` and `panels/` import `isDesktop` and the wrappers from `desktop.ts`.

## Files

| File | What it does |
|---|---|
| `McpSettingsDialog.tsx` | MCP listener settings, token reveal, copying and rotation, and client configuration snippets. |
| `controlStatus.ts` | Shared control-API status formatting and connection state. |
| `mcpLogs.ts` | MCP log tail parsing, timestamps, filtering helpers and secret redaction for display, copying and diagnostics. |
| `mcp-settings.css` | Styles of the MCP settings and log dialog. |
| `bridge.ts` | In-webview side of the AI control API: receives agent requests, runs them against the circuit and simulation state, returns results. |
| `desktop-shell.ts` | Desktop-only shell glue: recent files, files opened from the system, the unsaved-changes prompt on close and About versions. No-ops in the browser. |
| `desktop.ts` | Typed wrappers over the desktop app's Tauri commands (`isDesktop`, `tauriInvoke`, `openFile`, `pickFile` and others). |
| `inflate.worker.ts` | Web worker that inflates a compressed piece of a big result off the main thread. |
| `packed.ts` | Decoder for the desktop's packed results (`unpackResult`, `fetchTicketed`, `inflatePiece`). |
