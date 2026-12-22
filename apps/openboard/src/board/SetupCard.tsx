import { useEffect, useRef, useState } from "react"
import { Platform, Pressable, Text, View } from "react-native"
import { openComposer } from "../components/shell/NewCardDialog"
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

export function SetupCard({ write }: { write: boolean }) { const { theme } = useTheme()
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
  const dismiss = () => { if (!write) return
    const gen = genRef.current
    void client.postAction({ action: "setup_dismiss" }).then((result) => {
      if (genRef.current !== gen || (result.status !== 202 && result.status !== 200)) return
      setHide(true)
      load()
    })
  }
  const ink = { color: theme.colors.ink }
  const link = { color: theme.colors.accent, textDecorationLine: "underline" as const }
  return (
    <View {...{ dataSet: { setup: mode } }} style={{ gap: 8, padding: 12, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 12, backgroundColor: theme.colors.surface1 }}>
      <Text accessibilityRole="header" style={{ ...ink, fontWeight: "700" }}>Set up this board</Text>
      <Text style={ink}>{`${count} of 5`}</Text>
      {Platform.OS === "web" ? <div role="progressbar" aria-label="Setup progress" aria-valuenow={count} aria-valuemin={0} aria-valuemax={5} /> : <View accessibilityRole="progressbar" accessibilityLabel="Setup progress" accessibilityValue={{ min: 0, max: 5, now: count }} />}
      {mode === "done" ? (
        <View>
          <Text style={ink}>All set</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Close checklist" disabled={!write} onPress={dismiss}><Text style={ink}>Close checklist</Text></Pressable>
        </View>
      ) : ROWS.map((row) => { const done = doneOf.get(row.id) === true
        return (
          <View key={row.id} {...{ dataSet: { setupStep: row.id, done: done ? "true" : "false" } }}>
            {Platform.OS === "web" ? (
              done ? <b style={ink}>{row.label}</b> : "command" in row ? (
                <button type="button" onClick={() => { void navigator.clipboard?.writeText(row.command) }} style={{ ...ink, background: "transparent", border: "none", padding: 0, textAlign: "left", cursor: "pointer" }}><b style={ink}>{row.label}</b>{" "}<code style={{ whiteSpace: "normal", color: theme.colors.ink2 }}>{row.command}</code></button>
              ) : row.link === "context" ? (
                <span style={ink}><b style={ink}>{row.label}</b> <a href="#/product/context" style={link}>Open Context</a></span>
              ) : (
                <span style={ink}><b style={ink}>{row.label}</b> <a href="#screen=home" style={link} aria-disabled={write ? undefined : "true"} onClick={(event) => { event.preventDefault(); if (write) openComposer("spec") }}>New spec</a></span>
              )
            ) : <Text style={ink}>{row.label}</Text>}
          </View>
        )
      })}
      {Platform.OS === "web" ? (
        <button type="button" aria-label="Dismiss" disabled={!write} onClick={dismiss} style={{ ...ink, background: "transparent", border: "none", padding: 0, textAlign: "left", cursor: write ? "pointer" : "default" }}>Dismiss</button>
      ) : (
        <Pressable accessibilityRole="button" accessibilityLabel="Dismiss" disabled={!write} onPress={dismiss}><Text style={ink}>Dismiss</Text></Pressable>
      )}
      {write ? null : <Text {...{ dataSet: { setupNote: "1" } }} style={ink}>Read-only link: commands still copy; Dismiss needs a page opened without --read-only.</Text>}
    </View>
  )
}
