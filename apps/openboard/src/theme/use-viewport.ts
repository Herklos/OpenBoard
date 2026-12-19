import { useWindowDimensions } from "react-native"
import { classifyViewport, type ViewportInfo } from "./viewport"

export function useViewport(): ViewportInfo & { width: number; height: number } {
  const { width, height } = useWindowDimensions()
  return { width, height, ...classifyViewport(width) }
}
