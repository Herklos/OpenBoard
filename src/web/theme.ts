import { DENSITY_KEY, SCHEME_KEY, schemeChoice } from "./text.ts"

function storedScheme(): string | null {
  try {
    return localStorage.getItem(SCHEME_KEY)
  } catch {
    return null
  }
}

function mediaPrefersLight(): boolean {
  try {
    return window.matchMedia("(prefers-color-scheme: light)").matches
  } catch {
    return false
  }
}

function applyTheme(): void {
  document.documentElement.dataset.theme = schemeChoice(storedScheme(), mediaPrefersLight())
}

applyTheme()

try {
  const density = localStorage.getItem(DENSITY_KEY)
  if (density === "compact" || density === "comfortable") document.documentElement.dataset.density = density
} catch {
  void 0
}

try {
  const mq = window.matchMedia("(prefers-color-scheme: light)")
  const onChange = () => {
    if (storedScheme() === "system") applyTheme()
  }
  if (typeof mq.addEventListener === "function") mq.addEventListener("change", onChange)
  else if (typeof mq.addListener === "function") mq.addListener(onChange)
} catch {
  void 0
}
