// OB16: read the installed @opencode/plugin/gui types and load the module. No app, no server.
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { pathToFileURL, fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..")
const guiEntry = fileURLToPath(import.meta.resolve("@opencode/plugin/gui"))
const pkgDir = join(dirname(guiEntry), "..", "..")
const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"))
const registries = readFileSync(join(pkgDir, "dist/gui/registries.d.ts"), "utf8")
const host = readFileSync(join(pkgDir, "dist/gui/host-apis.d.ts"), "utf8")
let moduleKeys = []
let moduleError = null
try {
  const gui = await import("@opencode/plugin/gui")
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
const defined = (name) => registryJs.includes(`export const ${name} =`)

const declared = (name) => registries.includes(`export interface ${name}`) || registries.includes(`export declare const ${name}`) || host.includes(`export interface ${name}`)
const loaded = (name) => moduleKeys.includes(name) || defined(name)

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
console.log(JSON.stringify(report, null, 2))
if (!report.rows.every((row) => row.declaredByTypes)) process.exit(1)
