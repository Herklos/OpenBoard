import { useEffect, useRef, useState } from "react"
import { useTheme } from "../theme"
import { Pill } from "../components/ui"
import { useInstances } from "./context"
import { statusBadge } from "./store"

export function InstanceSwitcher({ compact = false }: { compact?: boolean }) {
  const { theme } = useTheme()
  const { colors, space } = theme
  const { instances, active, status, switchInstance, removeInstance, setAddOpen } = useInstances()
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const badge = statusBadge(status)

  useEffect(() => {
    if (!open || typeof window === "undefined") return
    const onDown = (event: Event) => {
      const node = event.target
      if (node instanceof Node && wrapRef.current?.contains(node)) return
      setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false)
    }
    window.addEventListener("pointerdown", onDown, true)
    window.addEventListener("keydown", onKey)
    return () => {
      window.removeEventListener("pointerdown", onDown, true)
      window.removeEventListener("keydown", onKey)
    }
  }, [open])

  return (
    <div ref={wrapRef} style={{ position: "relative", display: "flex", alignItems: "center", gap: space[1], minWidth: 0, flexShrink: 1 }}>
      <button
        type="button"
        data-testid="instance-switcher"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Board: ${active.name}, ${badge.label}`}
        className="btn btn-ghost"
        onClick={() => setOpen((v) => !v)}
        style={{ display: "flex", alignItems: "center", gap: 6, color: colors.ink2, paddingInline: compact ? 6 : 8, minWidth: 0, maxWidth: compact ? 150 : 220 }}
      >
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 13 }}>{active.name}</span>
        <span aria-hidden="true" style={{ fontSize: 10, opacity: 0.7 }}>▾</span>
      </button>
      <Pill tone={badge.tone}>{`${badge.glyph} ${badge.label}`}</Pill>
      {open ? (
        <div
          role="menu"
          data-testid="instance-menu"
          aria-label="Boards"
          style={{
            position: "absolute",
            top: "100%",
            left: 0,
            marginTop: 6,
            minWidth: 260,
            maxWidth: 320,
            backgroundColor: colors.surface1,
            border: `1px solid ${colors.border}`,
            borderRadius: 10,
            padding: 6,
            boxShadow: "0 10px 28px rgba(0,0,0,0.35)",
            zIndex: 60,
            display: "flex",
            flexDirection: "column",
            gap: 4,
          }}
        >
          {instances.map((item) => {
            const b = statusBadge(item.status)
            const selected = item.id === active.id
            return (
              <div key={item.id} style={{ display: "flex", alignItems: "center", gap: 4 }}>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  onClick={() => { switchInstance(item.id); setOpen(false) }}
                  style={{
                    flex: 1,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    padding: "8px 10px",
                    borderRadius: 8,
                    border: 0,
                    background: selected ? colors.accentSoft : "transparent",
                    color: selected ? colors.accent : colors.ink,
                    cursor: "pointer",
                    textAlign: "left",
                    minWidth: 0,
                  }}
                >
                  <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
                    <span style={{ fontWeight: 600, fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.name}</span>
                    <span style={{ fontSize: 11, color: colors.ink3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.host}</span>
                  </span>
                  <Pill tone={b.tone}>{b.glyph}</Pill>
                </button>
                {item.kind === "remote" ? (
                  <button
                    type="button"
                    aria-label={`Remove ${item.name}`}
                    className="btn btn-ghost"
                    onClick={() => { void removeInstance(item.id) }}
                    style={{ paddingInline: 8, color: colors.ink3 }}
                  >
                    ×
                  </button>
                ) : null}
              </div>
            )
          })}
          <div style={{ height: 1, backgroundColor: colors.border, marginBlock: 2 }} />
          <button
            type="button"
            role="menuitem"
            data-testid="add-instance-open"
            onClick={() => { setOpen(false); setAddOpen(true) }}
            style={{
              padding: "8px 10px",
              borderRadius: 8,
              border: 0,
              background: "transparent",
              color: colors.accent,
              fontWeight: 600,
              fontSize: 13,
              textAlign: "left",
              cursor: "pointer",
            }}
          >
            + Add instance…
          </button>
        </div>
      ) : null}
    </div>
  )
}
