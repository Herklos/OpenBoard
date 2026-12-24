import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"

const orch = readFileSync(new URL("../../apps/openboard/src/components/shell/Orchestrator.tsx", import.meta.url), "utf8")
const shell = readFileSync(new URL("../../apps/openboard/src/components/shell/AppShell.tsx", import.meta.url), "utf8")
const search = readFileSync(new URL("../../apps/openboard/src/components/shell/SearchDialog.tsx", import.meta.url), "utf8")
const board = readFileSync(new URL("../../apps/openboard/src/board/BoardView.tsx", import.meta.url), "utf8")
const dialog = readFileSync(new URL("../../apps/openboard/src/components/ui/dialog.tsx", import.meta.url), "utf8")

test("orchestrator checks res.ok, guards in-flight send/act, and shows role=alert errors", () => {
  assert.match(orch, /!res\.ok/)
  assert.match(orch, /role="alert"/)
  assert.match(orch, /sending/)
  assert.match(orch, /acting/)
  assert.match(orch, /setDraft\(""\)/)
  assert.match(orch, /Could not send/)
  assert.match(orch, /actionErrorMessage/)
  assert.match(orch, /subscribeBoardLive/)
  assert.doesNotMatch(orch, /setTimeout\(\(\) => window\.clearInterval\(timer\), 4000\)/)
})

test("shell exposes a visible orchestrator opener and routes help through Dialog", () => {
  assert.match(shell, /ask-bar/)
  assert.match(shell, /aria-label="Ask the orchestrator"/)
  assert.match(shell, /data-slot="orchestrator"/)
  assert.match(shell, /<HelpDialog open=\{panel === "help"\}/)
  assert.match(readFileSync(new URL("../../apps/openboard/src/components/shell/shell-chrome.tsx", import.meta.url), "utf8"), /<Dialog open=\{open\} onClose=\{onClose\} title="Keyboard shortcuts"/)
  assert.match(search, /<Dialog open=\{open/)
  assert.match(dialog, /dialog-back/)
  assert.match(dialog, /layers/)
  assert.match(board, /role="dialog"/)
})

test("orchestrator removes floating Sent label, has error/retry/cancel UX and auto-scroll", () => {
  assert.doesNotMatch(orch, /<p role="status">{sent}<\/p>/)
  assert.match(orch, /orch-failed/)
  assert.match(orch, /Retry/)
  assert.match(orch, /Cancel/)
  assert.match(orch, /scrollTop/)
  assert.match(orch, /orch-send/)
})

test("accepted send clears sending so waiting owns timeout and Cancel aborts the inbox turn", () => {
  assert.match(orch, /postInFlight\.current = false/)
  assert.match(orch, /setSending\(false\)/)
  assert.match(orch, /\/api\/inbox\/\$\{encodeURIComponent\(id\)\}/)
  assert.match(orch, /method:\s*"DELETE"/)
  assert.doesNotMatch(orch, /healthState === "offline"/)
})

test("Cancel waits for a 2xx DELETE before unlocking Retry, and local timeout cancels server-side", () => {
  assert.match(orch, /if\s*\(!res\.ok\)\s*\{\s*setError\(`Could not cancel/)
  assert.match(orch, /setCancelledAfter\(/)
  const cancelFn = orch.slice(orch.indexOf("const cancelWait"), orch.indexOf("const act"))
  assert.match(cancelFn, /!res\.ok/)
  assert.ok(cancelFn.indexOf("setCancelledAfter") > cancelFn.indexOf("!res.ok") || cancelFn.indexOf("setCancelledAfter") > cancelFn.indexOf("res.ok"))
  assert.match(orch, /10 minutes/)
  assert.match(orch, /turn\.is !== "cancelling"/)
})

test("local timeout keeps the composer locked until cancel confirms, and Retry awaits cancel", () => {
  assert.match(orch, /cancelPending/)
  const model = readFileSync(new URL("../../apps/openboard/src/components/shell/orchestrator-model.ts", import.meta.url), "utf8")
  assert.match(model, /cancelling/)
  assert.match(model, /turn\.is === "cancelling"/)
  const retryFn = orch.slice(orch.indexOf("const retry"), orch.indexOf("const cancelWait"))
  assert.match(retryFn, /await/)
  assert.match(retryFn, /cancelInbox/)
  const timeoutFx = orch.slice(orch.indexOf("timedOutCancel"), orch.indexOf("if (!open || Platform.OS !== \"web\")"))
  assert.match(timeoutFx, /!res\.ok/)
  assert.match(timeoutFx, /cancelPending/)
})

test("timeout cancel failure loads chat and falls back to failed with Retry", () => {
  assert.match(orch, /cancelFailed/)
  const timeoutFx = orch.slice(orch.indexOf("timedOutCancel"), orch.indexOf("if (!open || Platform.OS !== \"web\")"))
  assert.match(timeoutFx, /loadRef\.current\(\)/)
  assert.match(timeoutFx, /setCancelFailed\(true\)/)
  const cancelFn = orch.slice(orch.indexOf("const cancelWait"), orch.indexOf("const act"))
  assert.match(cancelFn, /loadRef\.current\(\)/)
  const retryFn = orch.slice(orch.indexOf("const retry"), orch.indexOf("const cancelWait"))
  assert.match(retryFn, /loadRef\.current\(\)/)
  assert.doesNotMatch(retryFn, /setCancelPending\(false\); return/)
})

test("manual Cancel uses its own cancelling reason and does not trigger timeout auto-DELETE", () => {
  assert.match(orch, /cancelKind === "timeout" \? "No reply after 10 minutes" : "Cancelling…"/)
  const timeoutFx = orch.slice(orch.indexOf("timedOutCancel"), orch.indexOf('if (!open || Platform.OS !== "web")'))
  assert.match(timeoutFx, /!overdue/)
  assert.match(timeoutFx, /cancelPending/)
  assert.match(timeoutFx, /setCancelKind\("timeout"\)/)
  const cancelFn = orch.slice(orch.indexOf("const cancelWait"), orch.indexOf("const act"))
  assert.match(cancelFn, /setCancelKind\("manual"\)/)
})

test("Expo Retry does not force-send when cancel fails and chat is still replying", () => {
  const retryFn = orch.slice(orch.indexOf("const retry"), orch.indexOf("const cancelWait"))
  assert.match(retryFn, /const fresh = await loadRef\.current\(\)/)
  assert.match(retryFn, /if \(!fresh \|\| replying\(fresh\.messages \?\? \[\]\)\) return/)
})
