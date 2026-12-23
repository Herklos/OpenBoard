import { useEffect, useRef, type ReactNode } from "react"
import { AccessibilityInfo, Animated, type ViewStyle } from "react-native"

export function Shimmer({ style, children }: { style?: ViewStyle | ViewStyle[]; children?: ReactNode }) {
  const opacity = useRef(new Animated.Value(1)).current
  useEffect(() => {
    let loop: Animated.CompositeAnimation | undefined
    let live = true
    void AccessibilityInfo.isReduceMotionEnabled().then((reduce) => {
      if (!live || reduce) return
      loop = Animated.loop(Animated.sequence([
        Animated.timing(opacity, { toValue: 0.5, duration: 700, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 1, duration: 700, useNativeDriver: true }),
      ]))
      loop.start()
    })
    return () => {
      live = false
      loop?.stop()
    }
  }, [opacity])
  return <Animated.View importantForAccessibility="no-hide-descendants" style={[style, { opacity }]}>{children}</Animated.View>
}
