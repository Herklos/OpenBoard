import { buildExpoCsp } from "../../src/web/expo/csp.ts"
import { baseUrlForHost } from "../../apps/openboard/src/instances/pairing.ts"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { getNavItems, resolveActiveTab } from "../../apps/openboard/src/components/shell/nav.ts"
import {
  aborted,
  noteStreamReset,
  notifyRecovered,
  publishLive,
  recoveryRestarting,
  registerRecoveryJob,
  staleRecovery,
  subscribeBoardLive,
  subscribeRecovery,
} from "../../apps/openboard/src/instances/recovery.ts"
import { bootWebSession, consumeBootSearch, hashToAppPath } from "../../apps/openboard/src/auth/hash-boot.ts"

test("phone More menu keys stay inside the menu", () => {
  const source = readFileSync(new URL("../../apps/openboard/src/components/shell/AppShell.tsx", import.meta.url), "utf8")
  const menu = source.slice(source.indexOf("const onMoreKey"), source.indexOf("const badge = statusBadge"))
  assert.match(source, /onKeyDown=\{onMoreKey\}/)
  assert.match(source, /moreMenuRef\.current\?\.contains\(e\.relatedTarget as Node\)/)
  assert.match(source, /panel === "search" \|\| panel === "new" \|\| panel === "orchestrator"/)
  assert.match(source, /pointerdown/)
  assert.match(menu, /event\.stopPropagation\(\)/)
  assert.match(menu, /moreRef\.current\?\.focus\(\)/)
  assert.match(menu, /if \(event\.key === "Tab"\) \{ setMore\(false\); return \}/)
  assert.match(source, /role="menuitemradio" tabIndex=\{-1\}/)
  assert.match(source, /if \(!moreMenuRef\.current\?\.contains\(e\.relatedTarget as Node\) && e\.relatedTarget !== moreRef\.current\) setMore\(false\)/)
  assert.match(source, /onKeyDown=\{\(event\) => \{ if \(!more \|\| event\.key !== "Escape"\) return/)
  assert.doesNotMatch(menu, /addEventListener\("keydown"/)
})

test("a second pointer click on More closes the menu and Shift+Tab still closes it", () => {
  const source = readFileSync(new URL("../../apps/openboard/src/components/shell/AppShell.tsx", import.meta.url), "utf8")
  const menu = source.slice(source.indexOf("const onMoreKey"), source.indexOf("const badge = statusBadge"))
  const moreRef = { id: "more" }
  const menuNode = { id: "menu" }
  const contains = (box: { id: string }, node: unknown) => box === menuNode && node === menuNode
  let open = true
  const onBlur = (relatedTarget: unknown) => {
    if (!contains(menuNode, relatedTarget) && relatedTarget !== moreRef) open = false
  }
  const onClick = () => { open = !open }
  onBlur(moreRef)
  assert.equal(open, true)
  onClick()
  assert.equal(open, false)
  open = true
  onBlur(null)
  assert.equal(open, false)
  assert.match(source, /onBlur=\{\(e\) => \{ if \(!moreMenuRef\.current\?\.contains\(e\.relatedTarget as Node\) && e\.relatedTarget !== moreRef\.current\) setMore\(false\) \}\}/)
  assert.match(source, /onClick=\{\(\) => setMore\(\(value\) => !value\)\}/)
  assert.match(menu, /if \(event\.key === "Tab"\) \{ setMore\(false\); return \}/)
  assert.doesNotMatch(menu, /shiftKey/)
})

test("getNavItems keeps Needs me and Board as the only main tabs across web and native", () => {
  assert.deepEqual(getNavItems("topbar", "web").map((item) => item.key), ["needs", "board"])
  assert.deepEqual(getNavItems("tabs", "web").map((item) => item.key), ["needs", "board"])
  assert.deepEqual(getNavItems("tabs", "ios").map((item) => item.key), ["needs", "board"])
})

test("resolveActiveTab matches the active tab from root paths", () => {
  assert.equal(resolveActiveTab("/board"), "board")
  assert.equal(resolveActiveTab("/needs"), "needs")
  assert.equal(resolveActiveTab("/activity"), "activity")
  assert.equal(resolveActiveTab("/agents"), "agents")
  assert.equal(resolveActiveTab("/settings"), "settings")
  assert.equal(resolveActiveTab("/"), "board")
  assert.equal(resolveActiveTab("/product/signals"), null)
  assert.equal(resolveActiveTab("/product/context"), null)
  assert.equal(resolveActiveTab("/stats"), null)
  assert.equal(resolveActiveTab("/home"), null)
  assert.equal(resolveActiveTab("/pair"), null)
  assert.equal(resolveActiveTab("/files"), null)
  assert.equal(resolveActiveTab("/unknown-404"), null)
})

test("search dialog lets Tab move focus and needs actions stay write-gated", () => {
  const search = readFileSync(new URL("../../apps/openboard/src/components/shell/SearchDialog.tsx", import.meta.url), "utf8")
  assert.doesNotMatch(search, /event\.key !== "Tab"/)
  assert.doesNotMatch(search, /key !== "Tab"/)
  assert.match(search, /event\.key === "Tab"/)
  assert.match(search, /ArrowDown/)
  assert.match(search, /ArrowUp/)
  assert.match(search, /Enter/)
  assert.match(search, /<Dialog open=\{open/)
  const shell = readFileSync(new URL("../../apps/openboard/src/components/shell/AppShell.tsx", import.meta.url), "utf8")
  assert.doesNotMatch(shell, /data-home/)
  assert.doesNotMatch(shell, /homeScreen/)
  assert.match(shell, /key\.toLowerCase\(\) === "j"/)
  assert.match(shell, /openPanel\("orchestrator"\)/)
  assert.match(shell, /hydrated \? \{ "data-testid": "app-shell" \}/)
  assert.match(shell, /orchestrator/)
  assert.match(shell, /ask-bar/)
  assert.match(shell, /<HelpDialog open=\{panel === "help"\}/)
  assert.match(readFileSync(new URL("../../apps/openboard/src/components/shell/shell-chrome.tsx", import.meta.url), "utf8"), /<Dialog open=\{open\} onClose=\{onClose\} title="Keyboard shortcuts"/)
  const need = readFileSync(new URL("../../apps/openboard/src/needs/NeedCard.tsx", import.meta.url), "utf8")
  assert.match(need, /canDecideAction && writes\.length && !queued/)
  assert.match(need, /ok && action\.verb === "approve"/)
  const board = readFileSync(new URL("../../apps/openboard/src/board/BoardView.tsx", import.meta.url), "utf8")
  assert.doesNotMatch(board, /dataSet: \{ doneMenu: "1" \}[\s\S]{0,80}width: 1, height: 1/)
  assert.match(board, /dataSet: \{ doneMenu: "1" \}/)
  assert.match(board, /Done cards shown for/)
  assert.match(board, /doneOpen/)
  assert.match(board, /role="dialog"/)
})

test("Dialog traps focus, restores it, and marks the shell inert", () => {
  const dialog = readFileSync(new URL("../../apps/openboard/src/components/ui/dialog.tsx", import.meta.url), "utf8")
  assert.match(dialog, /holdPage/)
  assert.match(dialog, /setAttribute\("inert"/)
  assert.match(dialog, /function focusOpener\(/)
  assert.match(dialog, /focusOpener\(previous\)/)
  assert.match(dialog, /node\.isConnected[\s\S]*node\.focus\(\)/)
  assert.match(dialog, /event\.key !== "Tab"/)
  assert.match(dialog, /aria-modal/)
  const context = readFileSync(new URL("../../apps/openboard/src/instances/context.tsx", import.meta.url), "utf8")
  assert.match(context, /apply\(mapStatusFromError\(error\)/)
  assert.match(context, /if \(!stopAuth\(error\)\) return/)
  assert.match(context, /authFailed = true/)
  assert.match(context, /authFailed \|\| ctrl\.signal\.aborted/)
})

test("clean #/board boot clears a stale ob-boot-search scope from an earlier boot", () => {
  const store = new Map<string, string>()
  const env = {
    location: { pathname: "/", search: "", hash: "#/board?scope=bugs" },
    history: { replaceState: () => {} },
    storage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value) },
      removeItem: (key: string) => { store.delete(key) },
    },
  }
  const first = bootWebSession(env)
  assert.equal(first.redirectPath, "/board?scope=bugs")
  assert.equal(store.get("ob-boot-search"), "scope=bugs")
  const clean = bootWebSession({
    ...env,
    location: { pathname: "/", search: "", hash: "#/board" },
  })
  assert.equal(clean.redirectPath, "/board")
  assert.equal(store.get("ob-boot-search") || "", "")
  assert.equal(consumeBootSearch(), "")
})

test("bare #card= and #record= hashes preserve the current screen pathname", () => {
  assert.equal(hashToAppPath("#card=T-1", "/needs"), "/needs?card=T-1")
  assert.equal(hashToAppPath("#record=D-1", "/product/context"), "/product/context?card=D-1")
  assert.equal(hashToAppPath("#card=T-1", "/activity"), "/activity?card=T-1")
  assert.equal(hashToAppPath("#card=T-1"), "/board?card=T-1")
  assert.equal(hashToAppPath("#t=secret&card=T-1", "/needs"), "/needs?card=T-1")
})

test("restart banner stays up until a delayed recovery refresh settles", async () => {
  let resolveJob!: () => void
  const work = new Promise<void>((resolve) => { resolveJob = resolve })
  const job = registerRecoveryJob(() => work)
  const seen: boolean[] = []
  const unsub = subscribeRecovery(() => { seen.push(recoveryRestarting()) })
  noteStreamReset()
  assert.equal(recoveryRestarting(), true)
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(recoveryRestarting(), true)
  resolveJob()
  await work
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(recoveryRestarting(), false)
  assert.ok(seen.includes(true))
  assert.equal(seen.at(-1), false)
  job.stop()
  unsub()
})

test("restart banner stays up after a failed recovery refresh until that job recovers", async () => {
  const job = registerRecoveryJob(async () => {
    throw new Error("refresh failed")
  })
  noteStreamReset()
  assert.equal(recoveryRestarting(), true)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(recoveryRestarting(), true)
  notifyRecovered(job.id)
  assert.equal(recoveryRestarting(), false)
  job.stop()
  const activity = readFileSync(new URL("../../apps/openboard/src/activity/use-activity-data.ts", import.meta.url), "utf8")
  assert.match(activity, /registerRecoveryJob\(\(\) => loadRef\.current\?\.\(true\)/)
  assert.match(activity, /notifyRecovered\(jobIdRef\.current\)/)
  assert.match(activity, /job\.stop\(\)/)
  assert.match(activity, /useSessionLog[\s\S]*registerRecoveryJob\(\(\) => loadRef\.current\?\.\(true\)/)
  assert.match(activity, /staleRecovery\(asRecovery/)
  const stats = readFileSync(new URL("../../apps/openboard/src/product/use-product-data.ts", import.meta.url), "utf8")
  assert.match(stats, /export function useStatsData[\s\S]*registerRecoveryJob\(\(\) => loadRef\.current\?\.\(true\)/)
  assert.match(stats, /export function useStatsData[\s\S]*notifyRecovered\(jobIdRef\.current\)/)
  assert.match(stats, /export function useStatsData[\s\S]*staleRecovery\(asRecovery/)
  assert.match(stats, /export function useStatsData[\s\S]*job\.stop\(\)/)
  const agents = readFileSync(new URL("../../apps/openboard/src/agents/use-agents-data.ts", import.meta.url), "utf8")
  assert.match(agents, /registerRecoveryJob\(\(\) => loadRef\.current\?\.\(true\)/)
  assert.match(agents, /notifyRecovered\(jobIdRef\.current\)/)
  assert.match(agents, /job\.stop\(\)/)
  const needs = readFileSync(new URL("../../apps/openboard/src/needs/use-needs-data.ts", import.meta.url), "utf8")
  assert.match(needs, /registerRecoveryJob\(\(\) => loadAllRef\.current\?\.\(true\)/)
  assert.match(needs, /notifyRecovered\(jobIdRef\.current\)/)
  assert.match(needs, /job\.stop\(\)/)
})

test("restart banner clears when a failed refresh recovers while another reset refresh is still pending", async () => {
  let resolveSlow!: () => void
  const slow = new Promise<void>((resolve) => { resolveSlow = resolve })
  let attempts = 0
  const fast = registerRecoveryJob(async () => {
    attempts += 1
    if (attempts === 1) throw new Error("refresh failed")
  })
  const pending = registerRecoveryJob(() => slow)
  noteStreamReset()
  assert.equal(recoveryRestarting(), true)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(recoveryRestarting(), true)
  notifyRecovered(fast.id)
  assert.equal(recoveryRestarting(), true)
  resolveSlow()
  await slow
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(recoveryRestarting(), false)
  fast.stop()
  pending.stop()
})

test("restart banner stays when a recovery refresh is aborted by a replacement", async () => {
  let reqId = 0
  let inFlight: AbortController | null = null
  let finishReplace!: (ok: boolean) => void
  let replacePending: Promise<void> | null = null
  const jobId = { current: 0 }
  const load = (asRecovery = false) => {
    const id = ++reqId
    inFlight?.abort()
    const request = new AbortController()
    inFlight = request
    const work = asRecovery
      ? new Promise<void>((_resolve, reject) => {
        request.signal.addEventListener("abort", () => {
          reject(Object.assign(new Error("aborted"), { kind: "aborted" }))
        }, { once: true })
      })
      : (replacePending ??= new Promise<void>((resolve, reject) => {
        finishReplace = (ok) => { ok ? resolve() : reject(new Error("replace failed")) }
      }))
    return work.then(() => {
      if (id !== reqId) { staleRecovery(asRecovery); return }
      notifyRecovered(jobId.current)
    }).catch((reason: unknown) => {
      if (id !== reqId || aborted(reason)) { staleRecovery(asRecovery, reason); return }
      if (asRecovery) throw reason
    })
  }
  const job = registerRecoveryJob(() => load(true))
  jobId.current = job.id
  noteStreamReset()
  assert.equal(recoveryRestarting(), true)
  await new Promise((resolve) => setTimeout(resolve, 5))
  const failedReplace = load(false)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(recoveryRestarting(), true)
  finishReplace(false)
  await failedReplace.then(() => {}, () => {})
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(recoveryRestarting(), true)
  replacePending = null
  const okReplace = load(false)
  finishReplace(true)
  await okReplace
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(recoveryRestarting(), false)
  job.stop()
})

test("restart banner stays when a recovery refresh is aborted because the hook went dead", async () => {
  let live = true
  let finish!: (ok: boolean) => void
  const work = new Promise<void>((resolve, reject) => {
    finish = (ok) => { ok ? resolve() : reject(Object.assign(new Error("aborted"), { kind: "aborted" })) }
  })
  const load = (asRecovery = false) => work.then(() => {
    if (!live) { staleRecovery(asRecovery); return }
    notifyRecovered(job.id)
  }).catch((reason: unknown) => {
    if (!live || aborted(reason)) { staleRecovery(asRecovery, reason); return }
    if (asRecovery) throw reason
  })
  const job = registerRecoveryJob(() => load(true))
  noteStreamReset()
  assert.equal(recoveryRestarting(), true)
  await new Promise((resolve) => setTimeout(resolve, 5))
  live = false
  finish(false)
  await work.then(() => {}, () => {})
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(recoveryRestarting(), true)
  notifyRecovered(job.id)
  assert.equal(recoveryRestarting(), false)
  job.stop()
  const board = readFileSync(new URL("../../apps/openboard/src/board/use-board-data.ts", import.meta.url), "utf8")
  const activity = readFileSync(new URL("../../apps/openboard/src/activity/use-activity-data.ts", import.meta.url), "utf8")
  assert.match(board, /if \(!live \|\| id !== reqId \|\| aborted\(reason\)\) \{ staleRecovery\(asRecovery, reason\); return \}/)
  assert.match(activity, /if \(!live \|\| id !== reqId \|\| aborted\(reason\)\) \{ staleRecovery\(asRecovery, reason\); return \}/)
})

test("restart banner clears when an unregistered recovery job rejects after close", async () => {
  let rejectJob!: (reason?: unknown) => void
  const work = new Promise<void>((_resolve, reject) => { rejectJob = reject })
  const job = registerRecoveryJob(() => work)
  noteStreamReset()
  assert.equal(recoveryRestarting(), true)
  await new Promise((resolve) => setTimeout(resolve, 5))
  job.stop()
  rejectJob(Object.assign(new Error("aborted"), { kind: "aborted" }))
  await work.then(() => {}, () => {})
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(recoveryRestarting(), false)
})

test("restart banner clears when a superseded ticket rejects after a later reset settles", async () => {
  let rejectFirst!: (reason?: unknown) => void
  let resolveSecond!: () => void
  let calls = 0
  const first = new Promise<void>((_resolve, reject) => { rejectFirst = reject })
  const second = new Promise<void>((resolve) => { resolveSecond = resolve })
  const job = registerRecoveryJob(() => {
    calls += 1
    return calls === 1 ? first : second
  })
  noteStreamReset()
  assert.equal(recoveryRestarting(), true)
  await new Promise((resolve) => setTimeout(resolve, 5))
  noteStreamReset()
  assert.equal(recoveryRestarting(), true)
  await new Promise((resolve) => setTimeout(resolve, 5))
  resolveSecond()
  await second
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(recoveryRestarting(), false)
  rejectFirst(new Error("stale ticket"))
  await first.then(() => {}, () => {})
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(recoveryRestarting(), false)
  job.stop()
})

test("stats and open session log recovery jobs hold the restart banner until settled", async () => {
  let resolveStats!: () => void
  let resolveLog!: () => void
  const statsWork = new Promise<void>((resolve) => { resolveStats = resolve })
  const logWork = new Promise<void>((resolve) => { resolveLog = resolve })
  const stats = registerRecoveryJob(() => statsWork)
  const log = registerRecoveryJob(() => logWork)
  noteStreamReset()
  assert.equal(recoveryRestarting(), true)
  await new Promise((resolve) => setTimeout(resolve, 5))
  resolveStats()
  await statsWork
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(recoveryRestarting(), true)
  resolveLog()
  await logWork
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(recoveryRestarting(), false)
  stats.stop()
  log.stop()
})

test("restart banner clears when notifyRecovered races ahead of a superseded rejection", async () => {
  let rejectFirst!: (reason?: unknown) => void
  const first = new Promise<void>((_resolve, reject) => { rejectFirst = reject })
  const job = registerRecoveryJob(() => first)
  noteStreamReset()
  assert.equal(recoveryRestarting(), true)
  await new Promise((resolve) => setTimeout(resolve, 5))
  notifyRecovered(job.id)
  rejectFirst(Object.assign(new Error("aborted"), { kind: "aborted" }))
  await first.then(() => {}, () => {})
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(recoveryRestarting(), false)
  job.stop()
  const recovery = readFileSync(new URL("../../apps/openboard/src/instances/recovery.ts", import.meta.url), "utf8")
  assert.match(recovery, /const recovered = new Set<number>\(\)/)
  assert.match(recovery, /!recovered\.has\(id\)/)
  assert.match(recovery, /if \(jobs\.has\(id\)\) recovered\.add\(id\)/)
})

test("stats reloads on board live events after a recovery failure", async () => {
  const stats = readFileSync(new URL("../../apps/openboard/src/product/use-product-data.ts", import.meta.url), "utf8")
  assert.match(stats, /export function useStatsData[\s\S]*subscribeBoardLive\(\(event\) => \{/)
  assert.match(stats, /export function useStatsData[\s\S]*event\.type === "changed" \|\| event\.type === "poll"/)
  let loads = 0
  let resolveFail!: () => void
  const failOnce = new Promise<void>((_resolve, reject) => {
    resolveFail = () => reject(new Error("stats down"))
  })
  const job = registerRecoveryJob(async () => {
    loads += 1
    if (loads === 1) return failOnce
  })
  noteStreamReset()
  await new Promise((resolve) => setTimeout(resolve, 5))
  resolveFail()
  await failOnce.then(() => {}, () => {})
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(recoveryRestarting(), true)
  const seen: string[] = []
  const off = subscribeBoardLive((event) => { seen.push(event.type); void (async () => {
    loads += 1
    notifyRecovered(job.id)
  })() })
  publishLive({ type: "poll" })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(seen, ["poll"])
  assert.equal(recoveryRestarting(), false)
  assert.ok(loads >= 2)
  off()
  job.stop()
})

test("IPv6 loopback pairing normalizes to CSP-valid localhost origin", () => {
  const csp = buildExpoCsp({ scriptHashes: [], styleHashes: [] })
  assert.doesNotMatch(csp, /\[::1\]/)
  assert.match(csp, /http:\/\/localhost:\*/)
  assert.match(csp, /http:\/\/127\.0\.0\.1:\*/)
  assert.deepEqual(baseUrlForHost("[::1]:4173"), { baseUrl: "http://localhost:4173", https: false })
})

test("AppShell loads /expo.css instead of legacy /app.css and web dialogs render a backdrop scrim", () => {
  const shell = readFileSync(new URL("../../apps/openboard/src/components/shell/AppShell.tsx", import.meta.url), "utf8")
  assert.match(shell, /"\/expo\.css"/)
  assert.doesNotMatch(shell, /\/app\.css/)
  assert.match(shell, /"\/shell\.css"/)
  const dialogWeb = readFileSync(new URL("../../apps/openboard/src/components/ui/dialog.web.tsx", import.meta.url), "utf8")
  assert.match(dialogWeb, /className="dialog-back"/)
  const shellCss = readFileSync(new URL("../../src/web/app/foundation/shell.css", import.meta.url), "utf8")
  assert.match(shellCss, /\.dialog-back \{[^}]*position: fixed;[^}]*background: rgba\(0, 0, 0,/)
})
