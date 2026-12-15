export function activityIconName(verb: unknown): "alert" | "check" | "branch" | "play" | "stop" | "activity" {
  const name = String(verb ?? "")
  if (/fail|error|reject/i.test(name)) return "alert"
  if (/approv|done|pass|ok/i.test(name)) return "check"
  if (/branch|merge|worktree/i.test(name)) return "branch"
  if (/start|run|resume/i.test(name)) return "play"
  if (/stop|hold/i.test(name)) return "stop"
  return "activity"
}
