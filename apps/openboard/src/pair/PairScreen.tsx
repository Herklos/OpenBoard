import { useEffect, useRef, useState } from "react"
import { Platform } from "react-native"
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
    if (!link) { setInputError(PAIR_ERROR.not_a_link.copy); return }
    setInputError("")
    setState({ at: "confirm", link, fromEntry: true })
  }

  const confirmPair = async (link: PairLink) => {
    const runId = ++runIdRef.current
    setState({ at: "pairing", link })
    const preview = await preflightPairLink(link)
    if (runIdRef.current !== runId) return
    if (!preview.ok) { setState({ at: "error", error: preview.error }); return }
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
    if (!res.ok) { void triggerHaptic("error"); setState({ at: "error", error: res.error }); return }
    const added = await addInstance(res.meta, res.token)
    if (runIdRef.current !== runId) return
    if (!added.ok) { void triggerHaptic("error"); setState({ at: "error", error: mapAddInstanceError(added.error) }); return }
    void triggerHaptic("success")
    setState({ at: "paired", board: res.meta.name })
  }

  const scanBtn = canScanQr ? <Button variant="secondary" onPress={() => setState({ at: "scan" })}>Scan QR</Button> : null
  const backBtn = <Button variant="secondary" onPress={() => router.replace("/board")}>← Back</Button>

  return (
    <div data-pair="">
      <Page title="Pair a device" subtitle="Connect this device to an OpenBoard instance." width="narrow" testID="pair-screen">
        <Card>
          <div className="pair-st">
            {state.at === "entry" ? (
              <div className="pair-bl">
                <Field label="Pairing link" hint="Paste an openboard://pair?… link from Settings → Devices." error={inputError || undefined}>
                  <Input
                    value={manual}
                    onChangeText={(value) => { setManual(value); if (inputError) setInputError("") }}
                    placeholder="openboard://pair?h=…&c=…&fp=…"
                    autoCapitalize="none"
                    autoCorrect={false}
                    onSubmitEditing={submitManual}
                  />
                </Field>
                <div className="pair-ac">{backBtn}{scanBtn}<Button onPress={submitManual}>Continue</Button></div>
              </div>
            ) : null}

            {state.at === "confirm" ? (() => {
              const { https } = baseUrlForHost(state.link.host)
              return (
                <div className="pair-bl">
                  <p className="pair-body">{`Check that this fingerprint matches the board at ${state.link.host}:`}</p>
                  <p data-testid="pair-link-fingerprint" className="pair-fp">{showFingerprint(state.link.fingerprint)}</p>
                  {!https ? (
                    <p className="pair-warn">Plain HTTP connection: decisions will be read-only unless enabled on the board.</p>
                  ) : null}
                  <div className="pair-ac">
                    <Button variant="ghost" onPress={() => { if (state.fromEntry) { setInputError(""); setState({ at: "entry" }) } else router.replace("/board") }}>Cancel</Button>
                    <Button testID="pair-link-confirm" onPress={() => { void confirmPair(state.link) }}>Confirm & pair</Button>
                  </div>
                </div>
              )
            })() : null}

            {state.at === "pairing" ? <p className="pair-body">{`Pairing with ${state.link.host}…`}</p> : null}

            {state.at === "paired" ? (
              <div className="pair-bl">
                <p data-testid="pair-link-success" className="pair-ok">{`Paired with ${state.board}.`}</p>
                <div className="pair-ac"><Button onPress={() => router.replace("/board")}>Open board</Button></div>
              </div>
            ) : null}

            {state.at === "scan" ? (
              <QrScanner onScanned={(link) => setState({ at: "confirm", link, fromEntry: true })} onCancel={() => setState({ at: "entry" })} />
            ) : null}

            {state.at === "error" ? (
              <div className="pair-bl">
                <ErrorState testID="pair-link-error" title="Pairing failed" message={PAIR_ERROR[state.error].copy} />
                <div className="pair-ac">
                  {backBtn}{scanBtn}
                  <Button onPress={() => { setInputError(""); setState({ at: "entry" }) }}>Enter link</Button>
                </div>
              </div>
            ) : null}
          </div>
        </Card>
      </Page>
    </div>
  )
}
