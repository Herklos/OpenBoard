# What OpenBoard reuses from HBoard

HBoard is the Rust daemon (Herklos/Board). OpenBoard keeps its **model** and replaces its **runtime**: the daemon, HTTP API and SQLite become an opencode V2 plugin and an append-only file.

| From HBoard | In OpenBoard | State |
| --- | --- | --- |
| Workflow YAML (`name`, `applies_to`, `flow` of `step` and `gate`, `requires`, `on_reject`, `max_loops`, `on_exhausted`, gate `then`) | `.board/workflows/*.yaml` and `templates/domains/projects/workflows/release-prepare.yaml`, read by `src/config.ts` | copied; `release-prepare` requires `links_resolve`, `no_dependency_cycle`, `dates_ordered` and `release_content_done` in `src/guards.ts` |
| Roles (`class`, `independent_of`, `check`, `writes`) and model families | `.board/config.yaml`, same shape | reused |
| Step lifecycle (queued, leased, verifying, awaiting approval, held, failed) and verification stage rule (D4: a step whose role has `independent_of` and directly follows a step verifies it) | `src/store.ts` | reimplemented in TypeScript |
| Guards `spec_rows_approved`, `tests_pass`, `within_loop_limit`, `human.approve`, `verifier.accept` | `src/store.ts` and `src/guards.ts` | reimplemented. `links_resolve`, `no_dependency_cycle`, `dates_ordered` and `release_content_done` are in `GUARD_NAMES` (`src/guards.ts`) |
| Evidence rule: `tests_pass` is `{check, exit_code: 0}`, self-reported, the independent reviewer reruns it | `board_submit` | reused |
| Same-family rule: accept by the author's own model family is refused (`same_family`) | `board_verify` | reused |
| Refusals with a `next` field | `BoardError` and `runTool` | reused |
| Workflow snapshot pinned at filing (C4) | `filed` event carries the flow | reused |
| Events as the audit trail, one transaction per move | one fsynced NDJSON line per move, hash-chained | replaced storage |
| Skills `plan`, `build`, `verify` | `.opencode/skills/*/SKILL.md`, rewritten for `board_*` tools; the untrusted-text rule is kept | adapted |
| Domain content for the `engineering` domain (L8b) | `templates/domains/engineering/` (`domain.yaml`, workflows, skills). Each domain is its own directory; there is no single `domains.yaml` | present, `content: full` |
| `docs/THREAT_MODEL.md`, `docs/agents/REVIEW.md` review checklist | adapted for this plugin and file journal | written |
| Test ideas (`TEST_MATRIX.md`, `CRASH_MATRIX.md`, c2 atomicity, h1 crash) | `test/board.test.ts` covers claim exclusivity, evidence, families, loops, lease expiry, replay, torn tail, tamper detection | covered there |

## Not reused on purpose

HTTP API, role tokens, UI secret and cookies, pairing, port editing, idempotency keys and replay, SQLite schema and migrations, the installer and release pipeline, the Exact web UI. In opencode the plugin is the only writer, and clients are opencode's own. Idempotency and auth come back only if agents run on several machines against one board (`docs/DESIGN.md`, Multi-machine, option C), and then HBoard is the better base.

## Possible later: share the engine instead of porting it

HBoard's core library has no tokio, axum or rusqlite (its architecture doc). Compiled to WASM it could be loaded by the plugin so both products run the same guards. Worth trying only if the TypeScript port drifts from HBoard's behaviour; the shared conformance tests below would show it.

## Shared conformance

Scenario files are lists of calls with an expected `ok` or `error` code. `npm run conformance` runs them against this engine. The format for an HBoard-side runner is described in the conformance README. Idempotency keys and the HTTP API are not applicable here (`docs/DESIGN.md`, option C).
