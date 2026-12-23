import { build } from "esbuild"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const root = fileURLToPath(new URL("../../../", import.meta.url))

export type Render = (name: string, scheme?: "dark" | "light") => string

export async function loadRender(): Promise<Render> {
  const result = await build({
    entryPoints: [`${root}test/app/ui/entry.tsx`],
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    target: "node22",
    jsx: "automatic",
    alias: { "react-native": "react-native-web" },
    resolveExtensions: [".web.tsx", ".web.ts", ".tsx", ".ts", ".web.js", ".js", ".mjs"],
    define: { __DEV__: "false", "process.env.NODE_ENV": '"production"' },
    banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' },
    logLevel: "silent",
  })
  const file = join(mkdtempSync(join(tmpdir(), "openboard-ui-")), "ui.mjs")
  writeFileSync(file, result.outputFiles[0]!.text)
  const mod = (await import(pathToFileURL(file).href)) as { render: Render }
  return mod.render
}
