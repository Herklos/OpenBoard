import { readFileSync } from "node:fs"

const min = Number(process.argv[2])
const ran = Number(/^ℹ tests (\d+)$/m.exec(readFileSync(0, "utf8"))?.[1])
if (!(ran >= min)) {
  console.error(`test-floor: ${Number.isNaN(ran) ? "no test summary" : ran + " tests ran"}, expected at least ${min}: a test glob probably matched too few files`)
  process.exit(1)
}
console.log(`${ran} tests ran, floor ${min}`)
