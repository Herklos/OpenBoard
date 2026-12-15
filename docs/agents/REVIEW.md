# Review checklist

This file is the checklist for an independent review of a change to OpenBoard. The reviewer reads it from the base branch, never from the branch under review, so a change cannot edit the rules it is judged by. A change to this file is reviewed against the copy on the base.

The product is a TypeScript plugin and a file journal. There is no Rust daemon here. Do not import HBoard's HTTP, cookie or token checks into a verdict.

## How a round works

1. The reviewer receives the base SHA, the branch SHA, the lot prompt, the diff, and this file.
2. The reviewer runs the tests it names. A verdict says which tests ran and their result. A verdict that ran nothing says "static only" and cannot clear a change that writes the journal, files or configuration.
3. Output, one block per unit:

```
UNIT: <function, command or file>
VERDICT: OK | FAIL (blocking) | FAIL (non blocking)
REASON: <what is wrong or why it holds>
EVIDENCE: <file:line and the command that shows it>
SCOPE: <files a fix would touch, or ->
```

4. A final line lists what is still failing and what was not verified.

## Always (every diff)

- The change does what the lot asks and nothing else.
- A new test fails without the change. Node runs TypeScript in strip-only mode: no enums, no parameter properties, `import type` for types, `.ts` extensions on local imports.
- `npm test` passes. A spike is run only when the change claims a live opencode behaviour, and then only the named test under `spikes/tests/`.
- Commits are authored by Herklos alone, with no Co-Authored-By, Claude-Session or "Generated with" line.
- Errors carry no secret, no server password, and no provider key.
- A refused tool call writes no journal line.
- Docs state only what a test, a spike or `docs/DESIGN.md` supports. A path in backticks exists. A claim without that evidence is "not verified".

## Checks by what the diff touches

| The diff touches | Check |
| --- | --- |
| A guard without a red test | The new refusal has a test that fails if the guard is removed. A name in a workflow with no evaluator is a failure (`test/guards.test.ts`). Unknown names are ignored at run time; say so if the workflow depends on one. |
| A non-atomic write (temp, fsync, rename, dir sync) | Journal lines and installed files use a temp file, fsync, rename, and a directory sync (`src/events.ts`, `src/install.ts`). A crash between those steps is named. A partial install rolls back. |
| The model family read from the wrong place | The family comes from the message, not the agent file (`src/agents.ts`). A claim whose message model cannot be read is refused. `session.model` may be null when the agent default is used (`docs/DESIGN.md`). |
| An owner decision over RPC | `src/rpc.ts` has no approve or decide method. `board_decide` stays on the owner agent and on approval forms. A new RPC method that changes a record's decision is a blocking failure. |
| A missing protected path | `.board/`, `.opencode/`, `opencode.json`, `opencode.jsonc`, and opencode's config, data and state directories are read-only for shells and refused for file tools (`src/sandbox.ts`). A new on-disk authority is added to that list and to a test. |
| A projection or snapshot becoming a source of truth | `.board/BOARD.md`, `.board/records/` and `.board/state/` are rebuilt from the journal. A reader must not decide from them when `openboard verify` would disagree (`test/projections.test.ts`). |
| The runner's limits (cost, UTC day, sandbox, suspension, no `touch()` reliance) | Caps, the UTC day for `max_sessions_per_day`, refusal when the sandbox is off including `OPENBOARD_UNSAFE_NO_SANDBOX`, `.board/runner.stop`, and suspension until `board_runner_resume` (`test/runner.test.ts`). Idle time is not inferred from `touch()`. |
| The hash chain and the single writer lock | A line stores the previous hash. A torn last line is dropped; any earlier fault refuses open (`src/events.ts`). One writer holds the lock; a second process is read-only (`test/lock.test.ts`). |
| `file:` workflow entries | Custom workflows with `file:` flow entries are refused with `workflow_unsupported`. In the Projects workflow `roadmap-planning`, the roadmapper drafts, the challenger reviews, and the owner approves. |
| Relative XDG paths | Empty or relative `XDG_*_HOME` falls back to the default under `HOME` (`test/sandbox.test.ts`). A change that trusts a relative value leaves opencode's directories unprotected, because opencode uses that value as a path from the working directory. |
| The tests-first rule | The test that encodes the behaviour exists and was not weakened to match the code. If a test looks wrong, say so and leave it. |
| `scripts/release.sh` or the version | The script has no tag, push, `gh`, `curl`, `wget` or `npm publish`. It builds an archive and runs `doctor` in a temp project that is its own git repo, so the check still passes from a linked worktree (`test/release.test.ts`). |

## What a reviewer must not do

- Fix the code. Report; the author fixes.
- Accept "tests pass" without naming them.
- Clear a unit that writes data when it was not run. Mark it "not verified".
