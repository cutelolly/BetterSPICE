# Model assistant (`ui/src/panels/model-assistant/`)

Natural-language similar-model search and controlled derivative creation. The library button and Tools command load `ModelAssistant.tsx` lazily. Search is local and never executes a vendor model. Selecting a candidate does not prove electrical equivalence.

## Files

| File | What it does |
|---|---|
| `ModelAssistant.tsx` | Two-step Preact dialog for query, candidate risks, parameter editing, optional suggestions, saving and one-save undo. |
| `search.ts` | Chinese and English category terms, MPN normalization, metadata ranking, explicit category filters and compatibility warnings. |
| `derivative.ts` | Parses parameter requests, validates values and units, and builds an allowlisted live-device `.bspart` without vendor references. |
| `llm.ts` | Optional OpenAI-compatible request client with HTTPS rules, response limits, cancellation, duplicate-key rejection and final validation. |
| `errors.ts` | Display-layer translation of known Chinese validation messages. It does not participate in validation or authorization decisions. |

A derivative is saved through `editor/userlib.ts` as a new user part. The assistant checks for an existing MPN and never intentionally overwrites a vendor or user model. Subcircuit derivation is refused until pin order and mapping are reliable. The optional remote service is disabled by default. The API key stays in memory. Queries, descriptions and editable parameter definitions may leave the machine only after the user enables that service for the session.

Tests are `ui/tests/model-assistant.test.mjs`, `model-assistant-integration.test.mjs` and `model-assistant-llm.test.mjs`. They use catalog fixtures, the real part-to-draft path and mocked HTTP. No real external AI service or save-and-undo browser flow is claimed as verified.
