import { useEffect, useState } from "react"
import { Platform, useWindowDimensions } from "react-native"
import { classifyViewport, type ViewportInfo } from "./viewport"

export function useViewport(): ViewportInfo & { width: number; height: number } {
  const { width, height } = useWindowDimensions()
  const [hydrated, setHydrated] = useState(Platform.OS !== "web")
  useEffect(() => {
    setHydrated(true)
  }, [])
  const w = hydrated ? width : 0
  const h = hydrated ? height : 0
  return { width: w, height: h, ...classifyViewport(w) }
}
