import { useLayoutEffect, useState } from "react"
import { Platform, useWindowDimensions } from "react-native"
import { classifyViewport, type ViewportInfo } from "./viewport"

export function useViewport(): ViewportInfo & { width: number; height: number } {
  const { width, height } = useWindowDimensions()
  // Web SSR emits width 0 (phone). Match that on the first client render, then
  // apply the real size in useLayoutEffect so the shell never paints phone chrome
  // on desktop before the first browser paint.
  const [ready, setReady] = useState(Platform.OS !== "web")
  useLayoutEffect(() => {
    setReady(true)
  }, [])
  const w = ready ? width : 0
  const h = ready ? height : 0
  return { width: w, height: h, ...classifyViewport(w) }
}
