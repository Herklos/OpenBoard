import { build } from "esbuild"
import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const out = resolve(process.argv[2] ?? join(root, "dist"))
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
await build({
  entryPoints: { plugin: join(root, "src/plugin.ts"), cli: join(root, "src/main.ts"), tui: join(root, "clients/tui/index.ts") },
  outdir: out,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  legalComments: "none",
  banner: { js: "import { createRequire as __cr } from \"node:module\"; const require = __cr(import.meta.url);" },
  define: { OPENBOARD_VERSION: JSON.stringify(version) },
  logLevel: "warning",
})
