import fs from "node:fs"
import { SP } from "./h.mjs"
let bad = 0
for (const f of fs.readdirSync(SP + "/evidence").filter((f) => f.endsWith(".json") && !f.includes(".rows.")).sort()) {
  const e = JSON.parse(fs.readFileSync(`${SP}/evidence/${f}`, "utf8"))
  const verdict = typeof e.verdict === "string" && e.verdict ? e.verdict : "FAIL"
  if (!e.verdict) console.log(`${"FAIL".padEnd(18)} ${f} (evidence has no verdict)`)
  else console.log(`${verdict.padEnd(18)} ${e.test}`)
  if (verdict === "FAIL") bad++
}
const crashed = Number(process.env.CRASHED || 0)
console.log(bad ? `${bad} FAILED` : crashed ? `${crashed} CRASHED without evidence (not all passed)` : "all passed")
process.exit(bad || crashed ? 1 : 0)
