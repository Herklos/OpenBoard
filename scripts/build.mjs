import { spawnSync } from "node:child_process"
import { build } from "esbuild"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { KINDS } from "../src/store.ts"
import { renderNeedsButton } from "../src/web/render.ts"
import { iconMarkup, iconSymbols } from "../src/web/icons.ts"
import { closeLabel, HELP_ROWS, helpTitle, jumpInputLabel, jumpTitle, schemeToLight, shellLang, skipLabel } from "../src/web/text.ts"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const out = resolve(process.argv[2] ?? join(root, "dist"))
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))

const page = await build({
  entryPoints: [join(root, "src/web/client.ts")],
  bundle: true,
  write: false,
  platform: "browser",
  format: "esm",
  target: "es2022",
  legalComments: "none",
  minifyWhitespace: true,
  minifySyntax: true,
  minifyIdentifiers: true,
  define: { FILE_KINDS: JSON.stringify(KINDS) },
  logLevel: "warning",
})
const theme = await build({
  entryPoints: [join(root, "src/web/theme.ts")],
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  target: "es2022",
  legalComments: "none",
  minifySyntax: true,
  logLevel: "warning",
})
const html = `<!DOCTYPE html>
<html lang="${shellLang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>OpenBoard</title>
<link rel="manifest" href="/manifest.webmanifest">
<script src="/theme.js"></script>
<link rel="stylesheet" href="/app.css">
</head>
<body>
<svg xmlns="http://www.w3.org/2000/svg" class="sprite" aria-hidden="true">${iconSymbols()}</svg>
<a class="skip" href="#content">${skipLabel}</a>
<div class="chrome"><header class="top"><a class="brand-home" href="#screen=home" aria-label="Home" title="Home">${iconMarkup("board")}<span class="nav-label">Home</span></a><div class="identity"><span id="domain-host"></span><span id="project"></span></div><div id="nav-host"></div><span id="compose-slot"></span><span id="needs-slot" hidden>${renderNeedsButton()}</span><div id="status"></div><details id="phone-options"><summary aria-label="More options">⋯</summary><div class="phone-options-panel"></div></details><div id="utility" class="utility"><div class="utility-links"></div><button type="button" data-agents-open aria-haspopup="dialog" aria-label="Agents" title="Agents" hidden>${iconMarkup("agents")}</button></div><button type="button" data-theme-toggle aria-label="${schemeToLight}">${iconMarkup("moon")}<span class="nav-label">${schemeToLight}</span></button><button type="button" id="search-open" class="ghost" aria-label="Quick jump (/)" hidden>${iconMarkup("search")}<span class="nav-label">Search</span></button></header><div id="context" class="context" hidden></div></div>
<div class="stage"><main id="content"><div id="app"></div></main></div>
<aside id="detail" hidden></aside>
<div id="composer-host"></div>
<div id="backdrop" hidden></div>
<div id="help" hidden role="dialog" aria-modal="true" aria-labelledby="help-title"><div class="sheet"><h2 id="help-title">${helpTitle}</h2><dl>${HELP_ROWS.map(([key, label]) => `<dt>${key}</dt><dd>${label}</dd>`).join("")}</dl><button type="button">${closeLabel}</button></div></div>
<div id="jump" hidden role="dialog" aria-modal="true" aria-labelledby="jump-title"><div class="sheet"><h2 id="jump-title">${jumpTitle}</h2><p class="quiet" data-jump-count></p><input type="search" autocomplete="off" aria-label="${jumpInputLabel}" aria-controls="jump-list"><ul id="jump-list" role="listbox"></ul></div></div>
<div id="layout-probe" hidden></div>
<div id="toast" role="status" aria-live="polite"></div>
<script type="module" src="/app.js"></script>
</body>
</html>
`
const cssBundle = await build({
  entryPoints: [join(root, "src/web/app.css")],
  bundle: true,
  write: false,
  minifyWhitespace: true,
  logLevel: "warning",
})
const css = cssBundle.outputFiles[0].text
const nextPage = await build({
  entryPoints: [join(root, "src/web/app/main.tsx")],
  bundle: true,
  write: false,
  platform: "browser",
  format: "esm",
  target: "es2022",
  legalComments: "none",
  minifyWhitespace: true,
  minifySyntax: true,
  minifyIdentifiers: true,
  jsx: "automatic",
  jsxImportSource: "preact",
  logLevel: "warning",
})
const nextCssBundle = await build({
  entryPoints: [join(root, "src/web/app/styles/app.css")],
  bundle: true,
  write: false,
  minifyWhitespace: true,
  logLevel: "warning",
})
const nextJs = nextPage.outputFiles[0].text
const nextCss = nextCssBundle.outputFiles[0].text
const nextHtml = `<!DOCTYPE html>
<html lang="${shellLang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>OpenBoard</title>
<script src="/theme.js"></script>
<link rel="stylesheet" href="/next.css">
</head>
<body>
<div id="app"></div>
<script type="module" src="/next.js"></script>
</body>
</html>
`
const manifest = JSON.stringify({ name: "OpenBoard", short_name: "OpenBoard", start_url: "/", display: "standalone" })
const assets = {
  "/": { type: "text/html; charset=utf-8", body: html },
  "/app.js": { type: "text/javascript; charset=utf-8", body: page.outputFiles[0].text },
  "/theme.js": { type: "text/javascript; charset=utf-8", body: theme.outputFiles[0].text },
  "/app.css": { type: "text/css; charset=utf-8", body: css },
  "/manifest.webmanifest": { type: "application/manifest+json; charset=utf-8", body: manifest },
  "/next": { type: "text/html; charset=utf-8", body: nextHtml },
  "/next.js": { type: "text/javascript; charset=utf-8", body: nextJs },
  "/next.css": { type: "text/css; charset=utf-8", body: nextCss },
}
const generated = `// Generated by scripts/build.mjs. Served from a closed table, not from disk paths.\nexport const pageAssets: Record<string, { type: string; body: string }> = ${JSON.stringify(assets)}\n`
const generatedPath = join(root, "src/web/generated.ts")
const scratch = `${generatedPath}.${process.pid}.tmp`
writeFileSync(scratch, generated)
renameSync(scratch, generatedPath)

const git = (args) => {
  const run = spawnSync("git", args, { cwd: root, encoding: "utf8" })
  return run.status === 0 ? run.stdout.trim().slice(0, 40) : ""
}
const head = git(["rev-parse", "--short=12", "HEAD"])
const builtAt = new Date().toISOString()
const dirtyRun = spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" })
const stamp = {
  built_at: builtAt,
  git_head: head,
  git_dirty: dirtyRun.status === 0 && dirtyRun.stdout.trim() !== "",
  node: process.version,
}
mkdirSync(out, { recursive: true })
const stage = mkdtempSync(join(out, ".stage-"))
try {
  writeFileSync(join(stage, "next.html"), nextHtml)
  writeFileSync(join(stage, "next.js"), nextJs)
  writeFileSync(join(stage, "next.css"), nextCss)
  await build({
    entryPoints: { plugin: join(root, "src/plugin.ts"), cli: join(root, "src/main.ts"), tui: join(root, "clients/tui/index.ts") },
    outdir: stage,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    legalComments: "none",
    banner: { js: "import { createRequire as __cr } from \"node:module\"; const require = __cr(import.meta.url);" },
    define: { OPENBOARD_VERSION: JSON.stringify(version) },
    logLevel: "warning",
  })
  writeFileSync(join(stage, "BUILD.json"), `${JSON.stringify(stamp)}\n`)
  for (const name of readdirSync(stage)) renameSync(join(stage, name), join(out, name))
} finally {
  rmSync(stage, { recursive: true, force: true })
}
