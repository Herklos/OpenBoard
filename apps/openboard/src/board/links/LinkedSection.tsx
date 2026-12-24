import { useState } from "react"
import { Platform, Pressable, Text, View } from "react-native"
import { useTheme } from "../../theme"
import { linkGroups } from "./groups"

export function LinkedSection({
  relations,
  selfDone,
  onOpen,
}: {
  relations: Record<string, unknown> | null | undefined
  selfDone: boolean
  onOpen: (id: string) => void
}) {
  const { theme } = useTheme()
  const groups = linkGroups(relations, selfDone)
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const total = groups.reduce((sum, group) => sum + group.rows.length, 0)
  if (Platform.OS !== "web") {
    const rows = groups.flatMap((group) => group.rows)
    return (
      <View style={{ gap: 8, borderTopWidth: 1, borderTopColor: theme.colors.border, paddingTop: 12 }}>
        <Text style={{ fontWeight: "700" }}>Linked</Text>
        {rows.length === 0 ? <Text>No links to or from this card.</Text> : rows.map((row) => (
          <Pressable key={row.id} accessibilityRole="button" onPress={() => onOpen(row.id)}>
            <Text>{`${row.id} · ${row.title}`}</Text>
          </Pressable>
        ))}
      </View>
    )
  }
  return (
    <section className="drawer-section" style={{ borderTop: "1px solid var(--border)", paddingTop: 12 }}>
      <div className="section-head"><h3>Linked</h3>{total > 0 ? <span>{total}</span> : null}</div>
      {total === 0 ? <p className="hint">No links to or from this card.</p> : groups.map((group) => {
        const expanded = open[group.key] === true
        const listId = `lg-${group.key}-l`
        return (
          <div key={group.key} className={expanded || !group.collapsed ? "lg open" : "lg"}>
            <h4 id={`lg-${group.key}`} className="lg-h">{group.label}{group.suffix ? <span>{" · "}{group.suffix}</span> : null}</h4>
            <ul id={listId} aria-labelledby={`lg-${group.key}`} style={{ listStyle: "none", margin: 0, padding: 0 }}>
              {group.rows.map((row, index) => (
                <li key={row.id} style={group.collapsed && !expanded && index >= 3 ? { display: "none" } : undefined}>
                  <button type="button" className="lrow" data-done={row.done ? "true" : "false"} onClick={() => onOpen(row.id)} style={{ display: "flex", alignItems: "center", gap: 8, width: "100%", minHeight: 44, padding: 0, border: 0, background: "transparent", color: "inherit", font: "inherit", textAlign: "left" }}>
                    <span className="idchip">{row.id}</span>
                    <span className="lt" style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{row.title}</span>
                    <span className={`pill pill-${row.pill.tone}`}>{row.pill.text}</span>
                  </button>
                </li>
              ))}
            </ul>
            {group.collapsed ? (
              <button
                type="button"
                className="more"
                aria-expanded={expanded ? "true" : "false"}
                aria-controls={listId}
                onClick={() => setOpen((current) => ({ ...current, [group.key]: !expanded }))}
              >
                {expanded ? "Show fewer" : `Show all ${group.rows.length}`}
              </button>
            ) : null}
          </div>
        )
      })}
    </section>
  )
}
