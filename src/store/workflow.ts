import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { triggerMatches, type Config, type Trigger, type Workflow } from "../config.ts"
import { canonicalDomain } from "../domain-alias.ts"
import { BoardError, type BoardRecord, type ClaimBoard } from "./types.ts"

export function filingDomain(config: Config, domainName: string | undefined) {
  const name = domainName === undefined ? undefined : canonicalDomain(domainName)
  const domain = name !== undefined && Object.hasOwn(config.domains, name) ? config.domains[name] : undefined
  if (domainName !== undefined && (!domain || domain.scope === "global"))
    throw new BoardError("unknown_domain", `Domain ${domainName} is not installed.`, "Install it with openboard domain install.")
  return domain
}

export function selectWorkflow(config: Config, input: { kind: string; workflow?: string; domain?: string }): Workflow {
  const applies = (w: Workflow) => w.applies_to.split(",").some((kind) => kind.trim() === input.kind)
  const domain = filingDomain(config, input.domain)
  const inDomain = (w: Workflow) => !domain || domain.workflows.includes(w.name)
  const auto = (w: Workflow) => applies(w) && inDomain(w) && !w.trigger && !w.flow.some((entry) => "file" in entry)
  const candidates = Object.values(config.workflows).filter(auto)
  const ownerName = domain?.name ?? (() => {
    for (const row of Object.values(config.domains)) {
      if ((row.owns ?? []).includes(input.kind)) return canonicalDomain(row.name)
    }
  })()
  const preferred = () => {
    if (candidates.length <= 1) return candidates[0]
    const order = ownerName ? config.domains[canonicalDomain(ownerName)]?.workflows : undefined
    if (!order) return undefined
    for (const listed of order) {
      const hit = candidates.find((w) => w.name === listed)
      if (hit) return hit
    }
    return undefined
  }
  if (input.workflow === undefined && candidates.length > 1 && !preferred())
    throw new BoardError("workflow_required", `Several workflows apply to ${input.kind}.`, `Choose a workflow: ${candidates.map((w) => w.name).join(", ")}.`)
  const wf = input.workflow === undefined ? preferred() : Object.hasOwn(config.workflows, input.workflow) && inDomain(config.workflows[input.workflow]!) ? config.workflows[input.workflow] : undefined
  if (!wf) throw new BoardError("no_workflow", `No workflow ${input.workflow ?? `for kind ${input.kind}`}.`, input.workflow ? WORKFLOW_HINT : workflowInstallHint(input.kind))
  if (!applies(wf)) throw new BoardError("workflow_kind_mismatch", `Workflow ${wf.name} applies to ${wf.applies_to}, not ${input.kind}.`, "Choose a workflow for this kind.")
  if (wf.flow.some((entry) => "file" in entry))
    throw new BoardError("workflow_unsupported", `Workflow ${wf.name} contains a file entry.`, "File workflow entries are not supported yet; use another workflow.")
  return wf
}

/** Eligible records for a role, in filing order. Empty triggers match every eligible record. */
export function claimOrder(board: ClaimBoard, roleName: string, triggers: Trigger[], opts?: { readonly?: boolean; skip?: ReadonlySet<string> }): BoardRecord[] {
  const spec = board.config.roles[roleName]
  if (!spec || roleName === "owner" || spec.mode === "interactive") return []
  let waiting = board.eligible(roleName, { readonly: opts?.readonly ?? true })
  if (triggers.length) waiting = waiting.filter((record) => triggerMatches(record, triggers))
  if (opts?.skip?.size) waiting = waiting.filter((record) => !opts.skip!.has(record.id))
  return waiting
}

const WORKFLOW_HINT = "Choose an existing workflow or add one under .board/workflows/."

function workflowInstallHint(kind: string): string {
  let root: string
  try { root = fileURLToPath(new URL("../../templates/domains", import.meta.url)) } catch { return WORKFLOW_HINT }
  if (!existsSync(root)) return WORKFLOW_HINT
  const names: string[] = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const workflows = join(root, entry.name, "workflows")
    if (!existsSync(workflows)) continue
    const provides = readdirSync(workflows).some((file) => {
      if (!file.endsWith(".yaml")) return false
      const text = readFileSync(join(workflows, file), "utf8")
      if (/^trigger:/m.test(text)) return false
      const applies = /^applies_to:\s*(.+)$/m.exec(text)?.[1]
      if (!applies) return false
      return applies.split(",").some((part) => part.trim().replace(/^["']|["']$/g, "") === kind)
    })
    if (provides) names.push(entry.name)
  }
  if (!names.length) return WORKFLOW_HINT
  return `Install it with: ${names.sort().map((name) => `openboard domain install ${name}`).join(", ")}`
}
