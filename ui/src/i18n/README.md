# Interface languages (`ui/src/i18n/`)

English is the baseline and fallback. Chinese covers the menu, command registry and the main library, model assignment, Part Wizard, diagnostics, update, shortcut and model-assistant workflows. Lower-frequency text can remain English. Model data, MPNs, SPICE syntax, parameter keys and enum values are not translated.

The selected language is stored through the existing `bs.prefs` preference. `?e2e=1` forces English for deterministic browser tests. Missing keys fall back to English and then to the key itself. Curly-brace values are interpolated and a vertical bar separates singular and plural branches.

## Files

| File | What it does |
|---|---|
| `core.ts` | Locale signal, storage recovery, interpolation, plural formatting and missing-key reporting. |
| `en.ts` | English baseline messages with the same key set and placeholders as Chinese. |
| `zh.ts` | Chinese messages. |
| `index.ts` | Public `t`, locale and language-switch API used by components. |
| `commands.ts` | Command labels, menu paths and stable toast translation without importing the public barrel. |
| `tr.ts` | Translation lookup, interpolation and the dynamically loaded phrase catalogs. |
| `libraryHeadings.ts` | Localized library group and category headings. |
| `exampleText.ts` | Translation lookup for example notes and descriptions from the five sidecar shards. |
| `examples-zh-1.json` | Chinese example-text sidecar 1 loaded by `exampleText.ts`. |
| `examples-zh-2.json` | Chinese example-text sidecar 2 loaded by `exampleText.ts`. |
| `examples-zh-3.json` | Chinese example-text sidecar 3 loaded by `exampleText.ts`. |
| `examples-zh-4.json` | Chinese example-text sidecar 4 loaded by `exampleText.ts`. |
| `examples-zh-5.json` | Chinese example-text sidecar 5 loaded by `exampleText.ts`. |
| `phrases.ts` | High-frequency legacy toast and error phrases translated by the display layer. |

The JSON phrase catalogs are split by interface area and feature and loaded by `tr.ts`:

`phrases-agent-feedback.json`, `phrases-analysis-console.json`, `phrases-analysis-view.json`, `phrases-calc-adv.json`, `phrases-context-menu.json`, `phrases-data.json`, `phrases-desktop-feedback.json`, `phrases-editor-feedback.json`, `phrases-guide-titles.json`, `phrases-inspector-gapfill.json`, `phrases-inspector.json`, `phrases-library-data.json`, `phrases-library-ui.json`, `phrases-live-values.json`, `phrases-logic.json`, `phrases-model-flow.json`, `phrases-panels-misc.json`, `phrases-report-share-import.json`, `phrases-shell-main.json`, `phrases-shell-scope.json`, `phrases-status-hints.json`, `phrases-suggest.json`, `phrases-tools.json`, `phrases-ui-1.json`, `phrases-ui-2.json`, `phrases-ui-3.json`, `phrases-ui-4.json`, `phrases-ui-5.json`, `phrases-ui.json`, `phrases-user-models.json`, `phrases-visible-gap.json`, `phrases-web-feedback.json`, `phrases-whatsnew-110.json`, `phrases-whatsnew-history-a.json`, `phrases-whatsnew-history-b.json`, `phrases-messages-gap.json`.

`ui/tests/i18n-core.test.mjs` checks key parity, placeholders, plural branches, interpolation and recovery from invalid stored languages. The translation pipeline under `tools/translate/` is a separate offline workflow for documents and model descriptions. Its empty sidecar is not loaded by this interface catalog.
