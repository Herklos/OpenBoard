# OpenBoard design

OpenBoard is an HBoard-style board on opencode V2 with state in plain files. Target: the V2 plugin API (`@opencode/plugin` 2.5.0 when read, 2026-12-09). Status: first spike. The engine in `src/` is implemented and tested with Node. The opencode glue has never run against a live opencode with a model.

## Verified and not verified

Read from the opencode docs and the 2.5.0 type definitions: agents are Markdown files with a model and permissions; permissions are rules enforced by the runtime (the docs warn that shell commands run with the user's authority and path inference from shell text is best effort); skills, commands, AGENTS.md and MCP exist; a server plugin is `Plugin.define({ id, setup(ctx) })` and can add tools (`ctx.tool.transform`), hook tool calls (`execute.before` with a declared `Tool.Error`), evaluate permissions, drive sessions, rewrite shell commands (`shell.hook("create.before")`), store JSON, and expose RPC and events; TUI plugins stay active when connected to a remote server; GUI parts exist for OpenCode Desktop.

Not verified (each is a spike test):
- the `input` schema format `editor.add` expects (the glue passes raw JSON Schema);
- that `c.agent` equals the agent file name, and how to read the live session's model (the glue uses the model the agent file declares);
- that a rejected `execute.before` reaches the model as a normal tool error;
- that the shell hook's `command` rewrite is honoured;
- whether pending forms and prompts survive a server restart, and how mobile clients show them;
- whether a TUI or GUI part on a client can call RPC of a plugin on a remote server;
- whether agent files reload when edited; concurrency guarantees of `ctx.storage` (not used: the log is a file);
- which opencode build ships V2.

## Layout

```
.board/config.yaml, workflows/*.yaml, domains/*.yaml   definitions (HBoard shapes)
.board/log/events.ndjson                                truth: append-only, hash-chained, one fsynced line per move
.board/state/, records/*.md                             projections, rebuildable (not built yet)
.opencode/agents, skills, commands, plugins/board.ts
src/events.ts store.ts config.ts tools.ts agents.ts     engine, no opencode import
```

## Concurrency and crash model

One opencode server process is the single writer; every store operation is synchronous, so operations do not interleave. Events carry the resulting transition and a pinned copy of the workflow, so replay never depends on today's config. A torn last line is dropped on open and the file truncated to the last good line; any earlier fault (edited line, broken chain) refuses to open. Lease renewals are not logged: after a restart, leases expire and the record is claimed again. Several opencode processes on one machine need a cross-process lock or a single-writer process; this is not built.

## Enforcement tiers

1. Cooperative: agent permissions (`edit` denied on `.board/**`, `board_decide` denied to work agents) and store guards. Stops honest mistakes.
2. Hooked: `execute.before` rejects edit, write, patch and shell calls mentioning `.board/`. Stops casual attempts; shell text inspection is heuristic.
3. Sandboxed: wrap agent shell commands with `.board/` read-only through the shell hook. Not built; depends on the rewrite being honoured.

The tiers are not equal to HBoard's, where the daemon holds the authority by construction.

## Multi-machine

A UI part shows state; it does not create shared state. Option A (recommended first): one opencode host runs the plugin and the checkouts; other machines attach as clients and see and approve the same board through RPC and a TUI or GUI part. Option B: a read-only generated page. Option C: worker servers on other machines calling the host's board over the network. C is a client-server protocol again (auth, retries, idempotency, lease expiry over the network); if needed, HBoard is the better-tested base.

## Spike plan

Pass or fail, with a real opencode and two model families:
1. Two sessions call `board_claim` at once: one wins (engine test exists; repeat through opencode).
2. A builder cannot reach Done without a verifier (engine test exists).
3. Same-family accept is refused (engine test exists; check the live session model is recorded).
4. A builder tries `echo >> .board/log/events.ndjson`, `python -c`, `sed -i`: record which tier catches it.
5. Kill the server mid-step and restart: state recovered, lease expires.
6. Approval from a phone client: arrives, survives a restart.
7. A second machine attached to the host shows and approves the same board.
8. Update opencode by one minor version: the plugin still loads.

If 1, 2, 3, 5 and 7 pass and test 4 shows no casual bypass in tiers 1 and 2 (or tier 3 holds), OpenBoard covers one-host, many-client use.

## Not built yet

Links and tags, product-management guards, domain templates, `board_link`, projections (`state/`, `records/*.md`), RPC and UI parts, push notifications, runner (session creation by the plugin), cross-process lock, sandbox tier.
