import { useEffect, useRef, useState } from "react"
import { Platform, Text, View } from "react-native"
import { openComposer } from "../components/shell/NewCardDialog"
import { Button, Card, Pill } from "../components/ui"
import { useInstances } from "../instances/context"
import { subscribeBoardLive } from "../instances/recovery"
import { useTheme } from "../theme"

const ROWS = [
  { id: "domain", label: "Install a domain", command: "openboard domain install engineering" },
  { id: "focus", label: "Set the current focus", link: "context" },
  { id: "opencode", label: "Connect opencode", command: "openboard up" },
  { id: "spec", label: "File the first spec", link: "spec" },
  { id: "runner", label: "Start the runner", command: "openboard up" },
] as const

type Payload = { steps?: { id?: string; done?: boolean }[]; done?: boolean; dismissed?: boolean }

export function SetupCard({ write }: { write: boolean }) {
  const { theme } = useTheme()
  const { client, token, active, generation } = useInstances()
  const [payload, setPayload] = useState<Payload | null>(null)
  const [hide, setHide] = useState(false)
  const ctrlRef = useRef<AbortController | null>(null)
  const reqRef = useRef(0)
  const genRef = useRef(generation)
  genRef.current = generation
  const load = () => {
    ctrlRef.current?.abort()
    if (!token) { setPayload(null); return }
    const id = ++reqRef.current, gen = genRef.current
    const ctrl = new AbortController()
    ctrlRef.current = ctrl
    fetch(`${active.baseUrl}/api/setup`, { headers: { Authorization: `Bearer ${token}` }, signal: ctrl.signal })
      .then((res) => res.json())
      .then((body: Payload) => { if (reqRef.current === id && genRef.current === gen && !ctrl.signal.aborted) setPayload(body) })
      .catch(() => { if (reqRef.current === id && genRef.current === gen && !ctrl.signal.aborted) setPayload(null) })
  }
  useEffect(() => {
    setPayload(null)
    setHide(false)
    load()
    const off = subscribeBoardLive((event) => { if (event.type === "changed" || event.type === "reset" || event.type === "poll") load() })
    return () => { off(); ctrlRef.current?.abort(); reqRef.current += 1 }
  }, [token, active.baseUrl, active.id, generation])
  const doneOf = new Map((payload?.steps ?? []).map((step) => [step.id, step.done === true]))
  const count = ROWS.filter((row) => doneOf.get(row.id)).length
  if (hide || !payload || payload.dismissed) return null
  const mode = payload.done || count === ROWS.length ? "done" : "steps"
  const dismiss = () => {
    if (!write) return
    const gen = genRef.current
    void client.postAction({ action: "setup_dismiss" }).then((result) => {
      if (genRef.current !== gen || (result.status !== 202 && result.status !== 200)) return
      setHide(true)
      load()
    })
  }
  const c = theme.colors, sp = theme.space, ty = theme.typography
  const ink = { color: c.ink, fontSize: ty.body.fontSize }
  const link = { color: c.accent, fontWeight: 500 as const, textDecoration: "none" }
  const pct = Math.round((count / ROWS.length) * 100)
  return (
    <Card padding="compact">
      <View {...{ dataSet: { setup: mode } }} style={{ gap: sp[3] }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: sp[2], flexWrap: "wrap" }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: sp[2] }}>
            <Text accessibilityRole="header" style={{ color: c.ink, fontSize: ty.card.fontSize, fontWeight: "700" }}>Set up this board</Text>
            <Pill tone={mode === "done" ? "ok" : "neutral"}>{`${count} of 5`}</Pill>
          </View>
          <Button variant="ghost" size="sm" accessibilityLabel={mode === "done" ? "Close checklist" : "Dismiss"} disabled={!write} onPress={dismiss}>
            {mode === "done" ? "Close checklist" : "Dismiss"}
          </Button>
        </View>
        <View accessibilityRole="progressbar" accessibilityLabel="Setup progress" accessibilityValue={{ min: 0, max: 5, now: count }} style={{ height: 6, borderRadius: theme.radius.pill, backgroundColor: c.surface3, overflow: "hidden" }}>
          <View style={{ width: `${pct}%`, height: "100%", backgroundColor: mode === "done" ? c.ok : c.accent }} />
        </View>
        {mode === "done" ? (
          <Text style={{ color: c.ok, fontWeight: "600" }}>All set</Text>
        ) : (
          <View style={{ gap: sp[2] }}>
            {ROWS.map((row) => {
              const done = doneOf.get(row.id) === true
              const mark = (
                <Text style={{ color: done ? c.ok : c.ink3, fontWeight: "700", width: 18, textAlign: "center" }}>
                  {done ? "✓" : "○"}
                </Text>
              )
              const label = <Text style={{ color: done ? c.ink2 : c.ink, fontSize: ty.body.fontSize, fontWeight: "500", textDecorationLine: done ? "line-through" : "none" }}>{row.label}</Text>
              const tail = done || Platform.OS !== "web" ? null : "command" in row ? (
                <Text onPress={() => { void navigator.clipboard?.writeText(row.command) }} style={{ fontFamily: theme.fonts.mono, fontSize: ty.meta.fontSize, color: c.ink2, backgroundColor: c.surface2, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 2 }}>{row.command}</Text>
              ) : row.link === "context" ? (
                <a href="#/product/context" style={link}>Open Context</a>
              ) : (
                <a href="#screen=home" style={link} aria-disabled={write ? undefined : "true"} onClick={(event) => { event.preventDefault(); if (write) openComposer("spec") }}>New spec</a>
              )
              return (
                <View key={row.id} {...{ dataSet: { setupStep: row.id, done: done ? "true" : "false" } }} style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: sp[2], paddingVertical: 2 }}>
                  <Text style={{ color: done ? c.ok : c.ink3, fontWeight: "700", width: 18, textAlign: "center" }}>{done ? "✓" : "○"}</Text>
                  {label}
                  {tail}
                </View>
              )
            })}
          </View>
        )}
        {write ? null : <Text {...{ dataSet: { setupNote: "1" } }} style={{ color: c.ink2, fontSize: ty.meta.fontSize }}>Read-only link: commands still copy; Dismiss needs a page opened without --read-only.</Text>}
      </View>
    </Card>
  )
}
