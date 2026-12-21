import { useLayoutEffect, useState } from "react"
import { Platform, useWindowDimensions } from "react-native"
import { classifyViewport, type ViewportInfo } from "./viewport"

export function useViewport(): ViewportInfo & { width: number; height: number } {
  const { width, height } = useWindowDimensions()
  const [ready, setReady] = useState(Platform.OS !== "web")
  useLayoutEffect(() => {
    setReady(true)
  }, [])
  const w = ready ? width : 0
  const h = ready ? height : 0
  return { width: w, height: h, ...classifyViewport(w) }
}
