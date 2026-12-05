# Translation pipeline (`tools/translate/`)

Resumable translation planning for catalog descriptions and Markdown or HTML manuals. The source catalog and documents remain immutable. Translated units are written to `.translation-work/`, which is locally excluded from Git, and can be exported to a separate catalog sidecar or translated document tree after review.

Run `node tools/translate/cli.mjs plan` for counts and `node tools/translate/cli.mjs --help` for the other commands. A real external request requires `--send`, `--allow-external-text`, explicit unit and input limits, a cost ceiling and an equal cost confirmation. The API key is read only from `BETTERSPICE_TRANSLATE_API_KEY` and is redacted from errors.

The current repository contains the pipeline and an empty `ui/public/catalog/i18n/zh-CN-descriptions.json` format example. It does **not** contain completed translations of the 109,562 non-empty catalog descriptions or the 31 scanned documents. Full execution still requires an endpoint, model, key, budget, sampling review and confirmation that redistributing model descriptions is permitted.

## Files

| File | What it does |
|---|---|
| `cli.mjs` | Command parsing, plan and send orchestration, cost gates, export and user-facing progress. |
| `lib/` | Manifest, protected source I/O, content-hash cache, HTTP translator and batch pipeline. |

`ui/tests/translation-pipeline.test.mjs` covers stable IDs, real catalog counts, cache tampering and resume, partial failures, retries, protected code and links, document structure, cost gates and scoped export. All tests use temporary repositories and mocked responses.
