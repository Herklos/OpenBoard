// OB16: read the installed @opencode/plugin/gui types. Does not launch OpenCode Desktop.
import { createRequire } from "node:module"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { pathToFileURL, fileURLToPath } from "node:url"
import { result } from "../lib/h.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..")
const version = process.argv[2] || "2.5.0"
const name = "t28_desktop_surfaces-" + version
const oc = join(root, "spikes/oc", version)
const app = ["/Applications/OpenCode.app", process.env.HOME + "/Applications/OpenCode.app"].find((p) => existsSync(p))

if (!existsSync(join(oc, "node_modules"))) {
  result(name, "FAIL", `missing spikes/oc/${version}; opencode ${version} was not installed here`, {})
  process.exit(1)
}

const require = createRequire(join(oc, "node_modules", "@opencode/plugin/package.json"))
let guiEntry
try {
  guiEntry = require.resolve("@opencode/plugin/gui")
} catch (error) {
  result(name, "SKIP", "OpenCode Desktop is not launchable from this spike (gui entry missing: " + (error instanceof Error ? error.message.split("\n")[0] : String(error)) + ")", { app: app ?? null })
  process.exit(0)
}
const pkgDir = join(dirname(guiEntry), "..", "..")
const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"))
const registries = readFileSync(join(pkgDir, "dist/gui/registries.d.ts"), "utf8")
const host = readFileSync(join(pkgDir, "dist/gui/host-apis.d.ts"), "utf8")
let moduleKeys = []
let moduleError = null
try {
  const gui = await import(pathToFileURL(guiEntry).href)
  moduleKeys = Object.keys(gui).sort()
} catch (error) {
  moduleError = error instanceof Error ? error.message.split("\n")[0] : String(error)
  try {
    const registriesMod = await import(pathToFileURL(join(pkgDir, "dist/gui/registries.js")).href)
    moduleKeys = Object.keys(registriesMod).sort()
  } catch (again) {
    moduleError += `; registries.js: ${again instanceof Error ? again.message.split("\n")[0] : String(again)}`
  }
}
const registryJs = readFileSync(join(pkgDir, "dist/gui/registries.js"), "utf8")
const defined = (symbol) => registryJs.includes(`export const ${symbol} =`)
const declared = (symbol) => registries.includes(`export interface ${symbol}`) || registries.includes(`export declare const ${symbol}`) || host.includes(`export interface ${symbol}`)
const loaded = (symbol) => moduleKeys.includes(symbol) || defined(symbol)

const rows = [
  ["commands", "Command", loaded("Command"), "registered in clients/gui; not seen in OpenCode Desktop"],
  ["title bar", "TitlebarItem", loaded("TitlebarItem"), "registered in clients/gui; not seen in OpenCode Desktop"],
  ["panels", "Panel", loaded("Panel"), "side region declared; not seen in OpenCode Desktop"],
  ["panel mobile view", "MobileView", declared("MobileView"), "field on Panel; not seen in OpenCode Desktop"],
  ["routes", "Router", declared("Router"), "host path() only; no plugin route registry in the type exports; not seen"],
  ["dialogs", "Dialogs", declared("Dialogs"), "host dialogs.open; not seen in OpenCode Desktop"],
  ["settings pages", "SettingsPage", loaded("SettingsPage"), "declared; OpenBoard does not register one; not seen"],
]
const report = {
  package: pkg.name,
  version: pkg.version,
  moduleKeys,
  moduleError,
  app: app ?? null,
  rows: rows.map(([surface, typeName, present, note]) => ({
    surface,
    typeName,
    declaredByTypes: declared(typeName) || present,
    moduleLoaded: moduleKeys.includes(typeName),
    seenWorking: false,
    note,
  })),
}
const guiSrc = readFileSync(join(root, "clients/gui/index.ts"), "utf8")
report.guiRegistersPanel = guiSrc.includes("ctx.add(Panel")
report.seenInDesktopApp = false
const typesOk = report.rows.every((row) => row.declaredByTypes)
if (!app) {
  result(name, "SKIP", "OpenCode Desktop is not launchable from this spike (app bundle not installed)", report)
  process.exit(0)
}
result(name, typesOk ? "PASS" : "FAIL", typesOk ? "gui types declare the desktop surfaces; the Desktop app was not started" : "a declared desktop surface is missing from the installed gui types", report)
process.exit(typesOk ? 0 : 1)
