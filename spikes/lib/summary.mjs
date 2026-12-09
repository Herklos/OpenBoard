import fs from "node:fs"
import { SP } from "./h.mjs"
let bad = 0
for (const f of fs.readdirSync(SP + "/evidence").filter((f) => f.endsWith(".json") && !f.includes(".rows.")).sort()) {
  const e = JSON.parse(fs.readFileSync(`${SP}/evidence/${f}`, "utf8"))
  if (e.verdict === "FAIL") bad++
  console.log(`${e.verdict.padEnd(18)} ${e.test}`)
}
console.log(bad ? `${bad} FAILED` : "all passed")
process.exit(bad ? 1 : 0)
