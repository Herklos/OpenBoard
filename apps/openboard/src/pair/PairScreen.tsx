import { useEffect, useRef, useState } from "react"
import { Platform, Text, View } from "react-native"
import { useLocalSearchParams, useRouter } from "expo-router"
import { createApiClient } from "@openboard/api"
import { Button } from "../components/ui"
import { useInstances } from "../instances/context"
import { executePairFlow, mapAddInstanceError, preflightPairLink } from "../instances/pair-flow"
import {
  PAIR_ERROR,
  baseUrlForHost,
  showFingerprint,
  type PairError,
  type PairLink,
} from "../instances/pairing"
import { triggerHaptic } from "../native/haptics"
import { useTheme } from "../theme"
import { QrScanner, canScanQr } from "./QrScanner"
import { useLinkingURL } from "expo-linking"
import { pairLinkKey, resolvePairParams } from "./pair-link"

type ScreenState =
  | { at: "confirm"; link: PairLink }
  | { at: "pairing"; link: PairLink }
  | { at: "paired"; board: string }
  | { at: "error"; error: PairError }
  | { at: "scan" }

function currentPlatform(): "web" | "ios" | "android" {
  if (Platform.OS === "ios") return "ios"
  if (Platform.OS === "android") return "android"
  return "web"
}

export function PairScreen() {
  const { theme } = useTheme()
  const { colors, space } = theme
  const router = useRouter()
  const { addInstance, setAddOpen } = useInstances()
  const rawParams = useLocalSearchParams<Record<string, string | string[]>>()
  const incomingUrl = useLinkingURL()
  const parsed = resolvePairParams(rawParams, incomingUrl, Platform.OS !== "web")
  const parsedKey = pairLinkKey(parsed)
  const [state, setState] = useState<ScreenState>(() =>
    parsed ? { at: "confirm", link: parsed } : { at: "error", error: "not_a_link" },
  )
  const lastKeyRef = useRef(parsedKey)
  const parsedRef = useRef(parsed)
  parsedRef.current = parsed
  const runIdRef = useRef(0)

  useEffect(() => {
    if (lastKeyRef.current === parsedKey) return
    lastKeyRef.current = parsedKey
    runIdRef.current += 1
    const next = parsedRef.current
    setState(next ? { at: "confirm", link: next } : { at: "error", error: "not_a_link" })
  }, [parsedKey])

  useEffect(() => () => { runIdRef.current += 1 }, [])

  const platform = currentPlatform()
  const deviceName = platform === "ios" ? "OpenBoard iOS" : platform === "android" ? "OpenBoard Android" : "OpenBoard Web"
  const browserOrigin = platform === "web" && typeof window !== "undefined" ? window.location.origin : undefined

  const confirmPair = async (link: PairLink) => {
    const runId = ++runIdRef.current
    setState({ at: "pairing", link })
    const preview = await preflightPairLink(link)
    if (runIdRef.current !== runId) return
    if (!preview.ok) {
      setState({ at: "error", error: preview.error })
      return
    }
    let res: Awaited<ReturnType<typeof executePairFlow>>
    try {
      res = await executePairFlow(link, { platform, deviceName, browserOrigin })
    } catch {
      void triggerHaptic("error")
      if (runIdRef.current === runId) setState({ at: "error", error: "unreachable" })
      return
    }
    if (runIdRef.current !== runId) {
      if (res.ok) void createApiClient({ baseUrl: res.meta.baseUrl, token: res.token }).postRevokeSelf().catch(() => {})
      return
    }
    if (!res.ok) {
      void triggerHaptic("error")
      setState({ at: "error", error: res.error })
      return
    }
    const added = await addInstance(res.meta, res.token)
    if (runIdRef.current !== runId) return
    if (!added.ok) {
      void triggerHaptic("error")
      setState({ at: "error", error: mapAddInstanceError(added.error) })
      return
    }
    void triggerHaptic("success")
    setState({ at: "paired", board: res.meta.name })
  }

  return (
    <View testID="pair-screen" style={{ flex: 1, justifyContent: "center", alignItems: "center", padding: space[4] }}>
      <View
        style={{
          width: "100%",
          maxWidth: 420,
          padding: space[5],
          borderRadius: 12,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.surface1,
          gap: space[3],
        }}
      >
        <Text style={{ fontSize: 18, fontWeight: "700", color: colors.ink }}>Pair with board</Text>

        {state.at === "confirm" ? (() => {
          const { https } = baseUrlForHost(state.link.host)
          return (
            <View style={{ gap: space[3] }}>
              <Text style={{ fontSize: 13, color: colors.ink2 }}>
                {`Check that this fingerprint matches the board at ${state.link.host}:`}
              </Text>
              <Text testID="pair-link-fingerprint" style={{ fontSize: 15, fontWeight: "700", letterSpacing: 1, color: colors.accent }}>
                {showFingerprint(state.link.fingerprint)}
              </Text>
              {!https ? (
                <Text style={{ fontSize: 12, color: colors.warn }}>
                  Plain HTTP connection: decisions will be read-only unless enabled on the board.
                </Text>
              ) : null}
              <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: space[2] }}>
                <Button variant="ghost" onPress={() => router.replace("/board")}>Cancel</Button>
                <Button testID="pair-link-confirm" onPress={() => { void confirmPair(state.link) }}>Confirm & pair</Button>
              </View>
            </View>
          )
        })() : null}

        {state.at === "pairing" ? (
          <Text style={{ fontSize: 13, color: colors.ink2 }}>{`Pairing with ${state.link.host}…`}</Text>
        ) : null}

        {state.at === "paired" ? (
          <View style={{ gap: space[3] }}>
            <Text testID="pair-link-success" style={{ fontSize: 14, color: colors.ok }}>{`Paired with ${state.board}.`}</Text>
            <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
              <Button onPress={() => router.replace("/board")}>Open board</Button>
            </View>
          </View>
        ) : null}

        {state.at === "scan" ? (
          <QrScanner
            onScanned={(link) => setState({ at: "confirm", link })}
            onCancel={() => setState({ at: "error", error: "not_a_link" })}
          />
        ) : null}

        {state.at === "error" ? (
          <View style={{ gap: space[3] }}>
            <Text testID="pair-link-error" style={{ fontSize: 13, color: colors.danger }}>
              {PAIR_ERROR[state.error].copy}
            </Text>
            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: space[2] }}>
              <Button variant="ghost" onPress={() => router.replace("/board")}>Back</Button>
              {canScanQr ? (
                <Button onPress={() => setState({ at: "scan" })}>Scan QR</Button>
              ) : (
                <Button onPress={() => { router.replace("/board"); setAddOpen(true) }}>Add manually</Button>
              )}
            </View>
          </View>
        ) : null}
      </View>
    </View>
  )
}
