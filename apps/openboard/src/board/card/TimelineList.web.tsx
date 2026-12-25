import { useState } from "react"
import { clockTime, eventLabel, type CardTimelineGroup } from "./timeline"

export function TimelineList({ groups }: { groups: CardTimelineGroup[] }) {
  const [opened, setOpened] = useState<Record<string, boolean>>({})
  if (!groups.length) return <p className="meta">No events yet.</p>
  return (
    <ul className="timeline" aria-label="Timeline">
      {groups.map((group) => {
        const expanded = opened[group.key] ?? group.open
        if (group.single || !group.events.length) {
          return (
            <li key={group.key} className="tl-row">
              <time className="tl-time">{group.time}</time>
              <span className="tl-event">{group.event}</span>
              <span className="tl-actor">{group.actor}</span>
            </li>
          )
        }
        return (
          <li key={group.key} className="tl-session">
            <button
              type="button"
              className="tl-row tl-toggle"
              aria-expanded={expanded ? "true" : "false"}
              onClick={() => setOpened((cur) => ({ ...cur, [group.key]: !expanded }))}
            >
              <time className="tl-time">{group.time}</time>
              <span className="tl-event">{group.event}</span>
              <span className="tl-actor">{group.actor}</span>
            </button>
            {expanded ? (
              <ul className="tl-children">
                {group.events.map((event) => (
                  <li key={`${event.seq}-${event.target ?? ""}`} className="tl-row tl-child">
                    <time className="tl-time" dateTime={event.t}>{clockTime(event.t, true)}</time>
                    <span className="tl-event">{eventLabel(event)}</span>
                    <span className="tl-actor">{event.role || group.actor.split(" · ")[0] || ""}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}
