import { useEffect, useRef, useState } from "react"
import { AccessibilityInfo, Animated, Platform, View } from "react-native"
import { useTheme } from "../theme"
import { AgentAvatar } from "./AgentAvatar"
import { presenceTone, type Presence } from "./presence"
import { avatar, motion } from "./tokens"

export function useReduceMotion(): boolean {
  const [reduced, setReduced] = useState(false)
  useEffect(() => {
    if (Platform.OS === "web") {
      if (typeof window === "undefined" || typeof window.matchMedia !== "function") return
      const mq = window.matchMedia("(prefers-reduced-motion: reduce)")
      setReduced(mq.matches)
      const onChange = (e: MediaQueryListEvent) => setReduced(e.matches)
      mq.addEventListener?.("change", onChange)
      return () => { mq.removeEventListener?.("change", onChange) }
    }
    let live = true
    if (typeof AccessibilityInfo?.isReduceMotionEnabled === "function") {
      void AccessibilityInfo.isReduceMotionEnabled().then((value) => { if (live) setReduced(value) })
    }
    const sub = typeof AccessibilityInfo?.addEventListener === "function"
      ? AccessibilityInfo.addEventListener("reduceMotionChanged", setReduced)
      : null
    return () => { live = false; sub?.remove?.() }
  }, [])
  return reduced
}

/**
 * Generated face plus status. The face never changes with state: the badge sits on its corner with a cut-out ring,
 * and the lease fuse sits under it. Decorative: the row next to it always says the same thing in words.
 */
export function PresenceAvatar({ seed, agent, presence, size = avatar.sizes.row, on }: { seed: string; agent: string; presence: Presence; size?: number; on?: string }) {
  const { theme } = useTheme()
  const c = theme.colors
  const s = {
    badge: { position: "absolute" as const, borderRadius: 99, borderWidth: 2, alignItems: "center" as const, justifyContent: "center" as const },
    fuse: { height: avatar.fuseHeight, marginTop: 3, borderRadius: 2, backgroundColor: c.surface3, overflow: "hidden" as const },
    fuseDashes: { flexDirection: "row" as const, gap: 2, marginTop: 3 },
    fuseDash: { flex: 1, height: avatar.fuseHeight, borderRadius: 2, backgroundColor: c.surface3 },
  }
  const reduced = useReduceMotion(), pulse = useRef(new Animated.Value(1)).current
  const busy = presence.kind === "working"
  useEffect(() => {
    if (!busy || reduced) { pulse.setValue(1); return }
    const step = (toValue: number) => Animated.timing(pulse, { toValue, duration: motion.pulse / 2, useNativeDriver: true })
    const loop = Animated.loop(Animated.sequence([step(0.35), step(1)]))
    loop.start()
    return () => loop.stop()
  }, [busy, reduced, pulse])

  const lease = presence.kind === "working" || presence.kind === "lease_low" ? presence.leaseRatio : null
  const fuse = lease === null ? c.surface3 : lease <= 0.1 ? c.danger : lease < 0.25 ? c.warn : c.ok
  const tones = { ok: c.ok, warn: c.warn, danger: c.danger, neutral: c.ink3 }
  const badge = presence.kind === "ready" ? null : tones[presenceTone(presence)]
  const hole = on ?? c.surface1, mark = avatar.badge(size), offset = size < 32 ? -3 : -4
  return (
    <View aria-hidden importantForAccessibility="no-hide-descendants" style={{ width: size }}>
      <View style={{ width: size, height: size }}>
        <AgentAvatar seed={seed} agent={agent} size={size} />
        {badge ? (
          <Animated.View style={[s.badge, { width: mark + 4, height: mark + 4, top: offset, right: offset, borderColor: hole, backgroundColor: badge, opacity: pulse }]}>
            {size >= 32 ? <Glyph presence={presence} color={hole} size={mark / 2} /> : null}
          </Animated.View>
        ) : null}
      </View>
      {size < 32 ? null : presence.kind === "waiting_slot" ? (
        <View style={s.fuseDashes}>{[0, 1, 2, 3].map((i) => <View key={i} style={s.fuseDash} />)}</View>
      ) : presence.kind === "ready" ? null : (
        <View style={s.fuse}>{lease === null ? null : <View style={{ width: `${Math.round(lease * 100)}%`, height: avatar.fuseHeight, borderRadius: 2, backgroundColor: fuse }} />}</View>
      )}
    </View>
  )
}

/** Shape carries the state too, so it survives greyscale and colour blindness. */
function Glyph({ presence: p, color, size }: { presence: Presence; color: string; size: number }) {
  const bar = { width: size / 3, height: size, backgroundColor: color }
  if (p.kind === "lease_low" || p.kind === "lease_out") return <View style={bar} />
  if (p.kind === "suspended" && p.cause === "auth") return <>{["45deg", "-45deg"].map((rotate) => <View key={rotate} style={[bar, { position: "absolute", transform: [{ rotate }] }]} />)}</>
  if (p.kind === "suspended" || p.kind === "paused" || p.kind === "runner_paused") return <View style={{ flexDirection: "row", gap: size / 3 }}><View style={bar} /><View style={bar} /></View>
  if (p.kind === "waiting_slot" || p.kind === "waiting_you" || p.kind === "daily_limit") return <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color }} />
  return null
}
