import { SCHEME_KEY, schemeChoice } from "./text.ts"

function storedScheme(): string | null {
  try {
    return localStorage.getItem(SCHEME_KEY)
  } catch {
    return null
  }
}

let prefersLight = false
try {
  prefersLight = window.matchMedia("(prefers-color-scheme: light)").matches
} catch {
  prefersLight = false
}

document.documentElement.dataset.scheme = schemeChoice(storedScheme(), prefersLight)
