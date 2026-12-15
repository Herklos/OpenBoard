export type ChildIconName = "alert" | "check" | "branch" | "play" | "stop" | "activity" | "terminal" | "file" | "pencil" | "search" | "shield"

export function childIconName(event: { kind?: string; verb?: unknown; target?: unknown; ok?: boolean; reason?: unknown }): ChildIconName {
  const verb = String(event.verb ?? "")
  const target = String(event.target ?? "")
  const reason = String(event.reason ?? "")
  if (event.ok === false || /fail|error|reject/i.test(verb)) return "alert"
  const tool = event.kind === "tool" || /^(ran|read|edit|wrote|write|glob|search)/i.test(verb)
  if (tool) {
    if (/glob|search/i.test(verb) || (verb === "Read" && /[*?{]/.test(target))) return "search"
    if (/^read/i.test(verb)) return "file"
    if (/edit|write|wrote/i.test(verb)) return "pencil"
    return "terminal"
  }
  if (/guard|verified|\bblock/i.test(`${verb} ${reason}`)) return "shield"
  if (/^claim/i.test(verb)) return "play"
  return activityIconName(verb)
}

export function activityIconName(verb: unknown): "alert" | "check" | "branch" | "play" | "stop" | "activity" {
  const name = String(verb ?? "")
  if (/fail|error|reject/i.test(name)) return "alert"
  if (/approv|done|pass|ok/i.test(name)) return "check"
  if (/branch|merge|worktree/i.test(name)) return "branch"
  if (/start|run|resume/i.test(name)) return "play"
  if (/stop|hold/i.test(name)) return "stop"
  return "activity"
}
