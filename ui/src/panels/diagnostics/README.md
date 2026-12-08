# Diagnostics panel (`ui/src/panels/diagnostics/`)

The Diagnostics tab of the bottom dock. `Diagnostics.tsx` lists every diagnostic (code, message and fix) grouped by severity or by part, with severity chips, a text filter and a one-line reason per code. A click highlights the parts or points through the editor API. Diagnostics come from `../../state/sim.ts` and the document.

## Files

| File | What it does |
|---|---|
| `Diagnostics.tsx` | The `Diagnostics` component. |
| `messages.ts` | Diagnostic codes to plain explanations, likely fixes and severity grouping. |
