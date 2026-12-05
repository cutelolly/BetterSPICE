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
| `phrases.ts` | High-frequency legacy toast and error phrases translated by the display layer. |

`ui/tests/i18n-core.test.mjs` checks key parity, placeholders, plural branches, interpolation and recovery from invalid stored languages. The translation pipeline under `tools/translate/` is a separate offline workflow for documents and model descriptions. Its empty sidecar is not loaded by this interface catalog.
