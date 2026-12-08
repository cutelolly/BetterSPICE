# Part Wizard (`ui/src/panels/wizard/`)

The Part Wizard builds a `.bspart` (format in [BSPART.md](../../../../docs/BSPART.md)) in steps: fields from a template with min, typ and max, pins and packages, datasheet curves and a verify step. `PartWizard.tsx` is the dialog and `CurveEditor.tsx` the curve grid with a digitizer. `build.ts` writes and reads the part JSON and runs the checks, `curves.ts` reads, checks and fits curves, `packages.ts` has common packages, `templates.ts` loads the templates, `verify.ts` solves the part in a small test circuit with the WASM engine, `state.ts` keeps the draft in `localStorage`, and `history.ts` gives undo and redo. `open.ts` has entry points other panels use without loading the dialog. Tests: the `ui/tests/wizard-*` files and `ha-wizard-*` files.

## Files

| File | What it does |
|---|---|
| `CurveEditor.tsx` | Curve editor: grid per curve, pasted tables, live plot, digitizer, fit. |
| `PartWizard.tsx` | The wizard dialog with its steps. |
| `build.ts` | Builds and reads the `.bspart` JSON and runs per-field and whole-part checks. |
| `curves.ts` | Datasheet curve reading, pasted tables, digitizer calibration and fits. |
| `history.ts` | Undo and redo of the draft, typing grouped within 700 ms. |
| `open.ts` | Edit a saved part, open a `.bspart`, start a new part, without loading the dialog. |
| `messages.ts` | Plain errors and guidance shared by the wizard steps. |
| `packages.ts` | Common packages for the pin step. |
| `state.ts` | Wizard state persisted to `localStorage`. |
| `templates.ts` | Part templates from the repository with bundled samples as fallback. |
| `verify.ts` | Verify: the part in a test circuit at its DC operating point against the datasheet value. |
