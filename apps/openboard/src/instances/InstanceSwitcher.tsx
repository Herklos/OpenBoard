import { useEffect, useState } from "react"
import { Pressable, Text, View } from "react-native"
import { Dialog, Pill } from "../components/ui"
import { domClass, webAttrs } from "../web-attrs"
import { useInstances } from "./context"
import { APP_VERSION, boardLabel, statusBadge } from "./store"
import { useShellMeta } from "../components/shell/shell-meta"

function instanceState(status: string): { tone: "ok" | "warn" | "danger" | "info"; word: string } {
  if (status === "connected" || status === "read_only_http" || status === "read_only_scope") return { tone: "ok", word: "Connected" }
  if (status === "connecting" || status === "reconnecting") return { tone: "warn", word: "Reconnecting" }
  if (status === "version_mismatch") return { tone: "warn", word: "Version mismatch" }
  return { tone: "danger", word: "Offline" }
}

export function InstanceSwitcher(_props: { compact?: boolean; iconOnly?: boolean; phone?: boolean } = {}) {
  const { instances, active, status, switchInstance, removeInstance, setAddOpen } = useInstances()
  const [open, setOpen] = useState(false)
  const [removeFail, setRemoveFail] = useState<{ id: string; msg: string; failedToken?: string } | null>(null)
  const needs = useShellMeta().badgeCount
  const name = boardLabel(active)
  const state = instanceState(status)
  const switchLabel = `Board ${name}, ${state.word}. Switch board`

  useEffect(() => {
    if (!open || typeof window === "undefined") return
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false) }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [open])

  return (
    <>
      <Pressable
        testID="instance-switcher"
        role="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={switchLabel}
        onPress={() => setOpen(true)}
        ref={domClass("ob-inst ob-instance ob-nav")}
        {...webAttrs({ title: switchLabel })}
      >
        <View aria-hidden ref={domClass("ob-inst-dot")} {...webAttrs({ dataSet: { tone: state.tone } })} />
        <Text ref={domClass("ob-inst-name")} numberOfLines={1}>{name}</Text>
        <Text aria-hidden ref={domClass("ob-inst-chev")} />
      </Pressable>
      <Dialog open={open} onClose={() => { setOpen(false); setRemoveFail(null) }} title="Instances" testID="instance-menu">
        <View ref={domClass("ob-inst-menu")}>
          {instances.map((item) => {
            const b = statusBadge(item.status)
            const selected = item.id === active.id
            return (
              <View key={item.id} ref={domClass("ob-inst-row")}>
                <Pressable
                  role="button"
                  aria-current={selected ? "true" : undefined}
                  onPress={() => { switchInstance(item.id); setOpen(false) }}
                  ref={domClass(selected ? "ob-inst-item selected" : "ob-inst-item")}
                >
                  <View>
                    <Text numberOfLines={1}>{item.name}</Text>
                    <Text numberOfLines={1}>{item.host}</Text>
                  </View>
                  <Pill tone={b.tone}>{`${b.glyph} ${b.label}` + (selected && needs > 0 ? ` · ${needs} need you` : "")}</Pill>
                </Pressable>
                {item.kind === "remote" ? (
                  <Pressable role="button" aria-label={`Remove ${item.name}`} onPress={() => { setRemoveFail(null); void removeInstance(item.id).then((r) => { if (!r.ok && r.error) setRemoveFail({ id: item.id, msg: r.error, failedToken: r.failedToken }) }) }} ref={domClass("ob-inst-remove")}>
                    <Text>×</Text>
                  </Pressable>
                ) : null}
              </View>
            )
          })}
          {removeFail ? (
            <View role="alert" testID="instance-remove-error" ref={domClass("ob-inst-error")}>
              <Text>{removeFail.msg}</Text>
              <Pressable role="button" onPress={() => { const { id, failedToken } = removeFail; setRemoveFail(null); void removeInstance(id, true, failedToken) }}>
                <Text>Remove locally anyway</Text>
              </Pressable>
            </View>
          ) : null}
          <View ref={domClass("ob-inst-sep")} />
          {[["/needs", "All instances"], ["", `${active.host} · v${active.version || APP_VERSION} · ${active.scope === "decide" ? "Can decide" : "Read-only"}`], ["/pair", "Pair a phone…"]].map(([href, label]) => href
            ? <a key={href} href={href} ref={domClass("ob-inst-menu-item")} onClick={() => setOpen(false)}>{label}</a>
            : <p key="conn" ref={domClass("ob-inst-conn")}>{label}</p>)}
          <Pressable testID="add-instance-open" role="button" onPress={() => { setOpen(false); setAddOpen(true) }} ref={domClass("ob-inst-menu-item")}>
            <Text>+ Add an instance…</Text>
          </Pressable>
        </View>
      </Dialog>
    </>
  )
}
