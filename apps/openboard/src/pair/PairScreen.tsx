import { useEffect, useRef, useState } from "react"
import { Platform, Text, View } from "react-native"
import { useLocalSearchParams, useRouter } from "expo-router"
import { createApiClient } from "@openboard/api"
import { Button, Card, ErrorState, Field, Input, Page } from "../components/ui"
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
import { initialPairState, pairLinkKey, parsePairLink } from "./pair-link"

type ScreenState =
  | { at: "entry" }
  | { at: "confirm"; link: PairLink; fromEntry?: boolean }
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
  const { addInstance } = useInstances()
  const rawParams = useLocalSearchParams<Record<string, string | string[]>>()
  const incomingUrl = useLinkingURL()
  const initial = initialPairState(rawParams, incomingUrl, Platform.OS !== "web")
  const initialKey = initial.at === "confirm" ? `confirm:${pairLinkKey(initial.link)}` : initial.at
  const [state, setState] = useState<ScreenState>(() => initial)
  const [manual, setManual] = useState("")
  const [inputError, setInputError] = useState("")
  const lastKeyRef = useRef(initialKey)
  const initialRef = useRef(initial)
  initialRef.current = initial
  const runIdRef = useRef(0)

  useEffect(() => {
    if (lastKeyRef.current === initialKey) return
    lastKeyRef.current = initialKey
    runIdRef.current += 1
    setInputError("")
    setState(initialRef.current)
  }, [initialKey])

  useEffect(() => () => { runIdRef.current += 1 }, [])

  const platform = currentPlatform()
  const deviceName = platform === "ios" ? "OpenBoard iOS" : platform === "android" ? "OpenBoard Android" : "OpenBoard Web"
  const browserOrigin = platform === "web" && typeof window !== "undefined" ? window.location.origin : undefined

  const submitManual = () => {
    const link = parsePairLink(manual.trim())
    if (!link) {
      setInputError(PAIR_ERROR.not_a_link.copy)
      return
    }
    setInputError("")
    setState({ at: "confirm", link, fromEntry: true })
  }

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
    <Page title="Pair a device" subtitle="Connect this device to an OpenBoard instance." width="narrow" testID="pair-screen">
      <Card>
        <View style={{ gap: space[4] }}>
          {state.at === "entry" ? (
            <View style={{ gap: space[3] }}>
              <Field
                label="Pairing link"
                hint="Paste an openboard://pair?… link from Settings → Devices."
                error={inputError || undefined}
              >
                <Input
                  value={manual}
                  onChangeText={(value) => { setManual(value); if (inputError) setInputError("") }}
                  placeholder="openboard://pair?h=…&c=…&fp=…"
                  autoCapitalize="none"
                  autoCorrect={false}
                  onSubmitEditing={submitManual}
                />
              </Field>
              <View style={{ flexDirection: "row", justifyContent: "flex-end", flexWrap: "wrap", gap: space[2] }}>
                <Button variant="ghost" onPress={() => router.replace("/board")}>Back</Button>
                {canScanQr ? (
                  <Button variant="secondary" onPress={() => setState({ at: "scan" })}>Scan QR</Button>
                ) : null}
                <Button onPress={submitManual}>Continue</Button>
              </View>
            </View>
          ) : null}

          {state.at === "confirm" ? (() => {
            const { https } = baseUrlForHost(state.link.host)
            return (
              <View style={{ gap: space[3] }}>
                <Text style={{ fontSize: theme.typography.body.fontSize, color: colors.ink2 }}>
                  {`Check that this fingerprint matches the board at ${state.link.host}:`}
                </Text>
                <Text testID="pair-link-fingerprint" style={{ fontSize: 15, fontWeight: "700", letterSpacing: 1, fontFamily: theme.fonts.mono, color: colors.accent }}>
                  {showFingerprint(state.link.fingerprint)}
                </Text>
                {!https ? (
                  <Text style={{ fontSize: theme.typography.meta.fontSize, color: colors.warn }}>
                    Plain HTTP connection: decisions will be read-only unless enabled on the board.
                  </Text>
                ) : null}
                <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: space[2] }}>
                  <Button variant="ghost" onPress={() => { if (state.fromEntry) { setInputError(""); setState({ at: "entry" }) } else router.replace("/board") }}>Cancel</Button>
                  <Button testID="pair-link-confirm" onPress={() => { void confirmPair(state.link) }}>Confirm & pair</Button>
                </View>
              </View>
            )
          })() : null}

          {state.at === "pairing" ? (
            <Text style={{ fontSize: theme.typography.body.fontSize, color: colors.ink2 }}>{`Pairing with ${state.link.host}…`}</Text>
          ) : null}

          {state.at === "paired" ? (
            <View style={{ gap: space[3] }}>
              <Text testID="pair-link-success" style={{ fontSize: theme.typography.body.fontSize, fontWeight: "600", color: colors.ok }}>{`Paired with ${state.board}.`}</Text>
              <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
                <Button onPress={() => router.replace("/board")}>Open board</Button>
              </View>
            </View>
          ) : null}

          {state.at === "scan" ? (
            <QrScanner
              onScanned={(link) => setState({ at: "confirm", link, fromEntry: true })}
              onCancel={() => setState({ at: "entry" })}
            />
          ) : null}

          {state.at === "error" ? (
            <View style={{ gap: space[3] }}>
              <ErrorState testID="pair-link-error" title="Pairing failed" message={PAIR_ERROR[state.error].copy} />
              <View style={{ flexDirection: "row", justifyContent: "flex-end", flexWrap: "wrap", gap: space[2] }}>
                <Button variant="ghost" onPress={() => router.replace("/board")}>Back</Button>
                {canScanQr ? (
                  <Button variant="secondary" onPress={() => setState({ at: "scan" })}>Scan QR</Button>
                ) : null}
                <Button onPress={() => { setInputError(""); setState({ at: "entry" }) }}>Enter link</Button>
              </View>
            </View>
          ) : null}
        </View>
      </Card>
    </Page>
  )
}
