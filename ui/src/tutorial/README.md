# Guided tours (`ui/src/tutorial/`)

The Quick intro, the Full tour and the first-open welcome (Help menu). The tours are data: `steps-quick.ts` and `steps-full.ts` list steps in the form defined by `types.ts`, and nothing in the overlay knows a particular step. `Tutorial.tsx` draws the dimmed window with the target cut out and the step card, placed by `layout.ts`. `store.ts` keeps where the user is and what is remembered in `localStorage` (`bs.tour`). `practice.ts` opens a practice circuit in its own tab so the user's work is not touched. `index.ts` has `installTutorial` (called from `main.tsx`) and the commands.

## Files

| File | What it does |
|---|---|
| `Tutorial.tsx` | The overlay: dimmed window, step card, welcome and chapter list. |
| `index.ts` | `installTutorial`, `registerTutorialCommands` and `tourActive`. |
| `layout.ts` | Places the step card beside the target and clear of canvas cues. |
| `practice.ts` | The practice circuit in its own tab, and what keeps the tour away from the user's work. |
| `steps-full.ts` | The Full tour: eleven chapters of steps. |
| `steps-quick.ts` | The Quick intro: eight steps. |
| `store.ts` | Tour state and remembered progress, and every way of moving through a tour. |
| `tour-text.ts` | Chinese titles and bodies for every tour step and chapter, keyed by step id. |
| `tutorial.css` | Styles of the overlay, card and chooser. |
| `types.ts` | The tutorial data model. |
