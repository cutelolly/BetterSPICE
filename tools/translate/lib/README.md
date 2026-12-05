# Translation pipeline libraries (`tools/translate/lib/`)

Internal modules used by `../cli.mjs`. Functions take explicit paths and options so the CLI and tests can use temporary repositories without global state.

## Files

| File | What it does |
|---|---|
| `cache.mjs` | Content-addressed success and failure records, atomic writes, cache-key validation and resume selection. |
| `io.mjs` | UTF-8 source reading, safe output paths, JSONL and sidecar writes with hash checks. |
| `manifest.mjs` | Stable model/document unit IDs, catalog scanning, source hashes and the translation manifest. |
| `pipeline.mjs` | Batching, concurrency, rate limiting, retries, partial success and export orchestration. |
| `protect.mjs` | Placeholder protection for code, URLs, HTML, SPICE lines and Markdown structure, plus restoration and validation. |
| `translator.mjs` | OpenAI-compatible HTTP JSON client with bounded responses, timeout, retries and secret redaction. |
