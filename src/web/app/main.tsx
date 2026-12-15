import { render } from "preact"
import { boot } from "./data.ts"
import { Shell } from "./shell.tsx"

boot()
const root = document.querySelector("#app")
if (root) render(<Shell />, root)
