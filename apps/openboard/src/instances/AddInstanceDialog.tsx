import { useEffect, useRef, useState } from "react"
import { Platform, Text, TextInput, View } from "react-native"
import { createApiClient } from "@openboard/api"
import { Button, Dialog } from "../components/ui"
import { useTheme } from "../theme"
import { useInstances } from "./context"
import { executePairFlow } from "./pair-flow"
import {
  CODE_LENGTH,
  PAIR_ERROR,
  baseUrlForHost,
  formatCode,
  isValidPairHost,
  parsePairLink,
  showFingerprint,
  type PairLink,
  type PairStep,
} from "./pairing"
import { QrScanner, canScanQr } from "../pair/QrScanner"
import { tagForName } from "./store"

function currentPlatform(): "web" | "ios" | "android" {
  if (Platform.OS === "ios") return "ios"
  if (Platform.OS === "android") return "android"
  return "web"
}

export function AddInstanceDialog() {
  const { theme } = useTheme()
  const { colors, space } = theme
  const { addOpen, setAddOpen, addInstance } = useInstances()
  const [linkInput, setLinkInput] = useState("")
  const [hostInput, setHostInput] = useState("")
  const [codeInput, setCodeInput] = useState("")
  const [step, setStep] = useState<PairStep>({ at: "enter" })
  const [scanning, setScanning] = useState(false)
  const runIdRef = useRef(0)
  const pendingRef = useRef<{ host: string; token: string } | null>(null)
  useEffect(() => {
    pendingRef.current = step.at === "fingerprint" && step.pendingToken ? { host: step.link.host, token: step.pendingToken } : null
  }, [step])
  useEffect(() => () => {
    runIdRef.current += 1
    const p = pendingRef.current
    if (p) {
      pendingRef.current = null
      const { baseUrl } = baseUrlForHost(p.host)
      void createApiClient({ baseUrl, token: p.token }).revokeSelf().catch(() => {})
    }
  }, [])

  const platform = currentPlatform()
  const deviceName = platform === "ios" ? "OpenBoard iOS" : platform === "android" ? "OpenBoard Android" : "OpenBoard Web"
  const browserOrigin = platform === "web" && typeof window !== "undefined" ? window.location.origin : undefined

  const revokePending = () => {
    const p = pendingRef.current ?? (step.at === "fingerprint" && step.pendingToken ? { host: step.link.host, token: step.pendingToken } : null)
    pendingRef.current = null
    if (p) {
      const { baseUrl } = baseUrlForHost(p.host)
      void createApiClient({ baseUrl, token: p.token }).revokeSelf().catch(() => {})
    }
  }
  const reset = () => {
    runIdRef.current += 1
    revokePending()
    setScanning(false)
    setStep({ at: "enter" })
    setLinkInput("")
    setHostInput("")
    setCodeInput("")
  }
  const close = () => { reset(); setAddOpen(false) }

  const onContinue = async () => {
    if (linkInput.trim()) {
      const link = parsePairLink(linkInput)
      if (!link) { setStep({ at: "enter", error: "not_a_link" }); return }
      const { https } = baseUrlForHost(link.host)
      setStep({ at: "fingerprint", link, board: link.host, https, scope: "decide" })
      return
    }
    const host = hostInput.trim()
    const code = formatCode(codeInput).replace("-", "")
    if (!isValidPairHost(host) || code.length !== CODE_LENGTH) {
      setStep({ at: "enter", error: "invalid" })
      return
    }
    const link: PairLink = { host, code, fingerprint: "" }
    const runId = ++runIdRef.current
    setStep({ at: "pairing", link, board: host })
    let res: Awaited<ReturnType<typeof executePairFlow>>
    try {
      res = await executePairFlow(link, { platform, deviceName, browserOrigin })
    } catch {
      if (runIdRef.current === runId) setStep({ at: "enter", error: "unreachable" })
      return
    }
    if (runIdRef.current !== runId) {
      if (res.ok) void createApiClient({ baseUrl: res.meta.baseUrl, token: res.token }).revokeSelf().catch(() => {})
      return
    }
    if (!res.ok) { setStep({ at: "enter", error: res.error }); return }
    pendingRef.current = { host: link.host, token: res.token }
    setStep({
      at: "fingerprint",
      link: { ...link, fingerprint: res.meta.fingerprint ?? "" },
      board: res.meta.name,
      https: res.meta.https,
      scope: res.meta.scope,
      pendingToken: res.token,
      instanceId: res.meta.id,
    })
  }

  const onConfirm = async () => {
    if (step.at !== "fingerprint") return
    const { link, board, https, scope, pendingToken, instanceId } = step
    if (pendingToken) {
      pendingRef.current = null
      const { baseUrl } = baseUrlForHost(link.host)
      try {
        await addInstance({
          id: instanceId || link.host,
          name: board,
          tag: tagForName(board),
          kind: "remote",
          baseUrl,
          host: link.host,
          https,
          scope,
          allowHttpDecisions: false,
          version: "",
          fingerprint: link.fingerprint,
          misses: 0,
        }, pendingToken)
      } catch {
        void createApiClient({ baseUrl, token: pendingToken }).revokeSelf().catch(() => {})
        setStep({ at: "enter", error: "storage_failed" })
        return
      }
      setStep({ at: "paired", board })
      return
    }
    const runId = ++runIdRef.current
    setStep({ at: "pairing", link, board })
    let res: Awaited<ReturnType<typeof executePairFlow>>
    try {
      res = await executePairFlow(link, { platform, deviceName, browserOrigin })
    } catch {
      if (runIdRef.current === runId) setStep({ at: "enter", error: "unreachable" })
      return
    }
    if (runIdRef.current !== runId) {
      if (res.ok) void createApiClient({ baseUrl: res.meta.baseUrl, token: res.token }).revokeSelf().catch(() => {})
      return
    }
    if (!res.ok) { setStep({ at: "enter", error: res.error }); return }
    try {
      await addInstance(res.meta, res.token)
    } catch {
      void createApiClient({ baseUrl: res.meta.baseUrl, token: res.token }).revokeSelf().catch(() => {})
      if (runIdRef.current === runId) setStep({ at: "enter", error: "storage_failed" })
      return
    }
    if (runIdRef.current === runId) setStep({ at: "paired", board: res.meta.name })
  }

  const err = step.at === "enter" && step.error ? PAIR_ERROR[step.error] : null
  const inputStyle = {
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface2,
    color: colors.ink,
    fontSize: 13,
  } as const

  return (
    <Dialog open={addOpen} onClose={close} title="Add instance" testID="add-instance-dialog">
      {step.at === "enter" && scanning ? (
        <QrScanner
          onScanned={(link) => {
            setScanning(false)
            const { https } = baseUrlForHost(link.host)
            setStep({ at: "fingerprint", link, board: link.host, https, scope: "decide" })
          }}
          onCancel={() => setScanning(false)}
        />
      ) : null}
      {step.at === "enter" && !scanning ? (
        <View style={{ gap: space[3] }}>
          {canScanQr ? (
            <Button testID="pair-scan-qr" variant="ghost" onPress={() => setScanning(true)}>Scan QR code</Button>
          ) : null}
          <View style={{ gap: 4 }}>
            <Text style={{ fontSize: 13, color: colors.ink2 }}>Paste pairing link</Text>
            <TextInput
              testID="pair-link-input"
              placeholder="openboard://pair?h=…&c=…&fp=…"
              placeholderTextColor={colors.ink3}
              value={linkInput}
              onChangeText={setLinkInput}
              autoCapitalize="none"
              autoCorrect={false}
              style={inputStyle}
            />
          </View>
          <Text style={{ fontSize: 12, color: colors.ink3, textAlign: "center" }}>or enter host and 8-character code</Text>
          <View style={{ flexDirection: "row", gap: space[2] }}>
            <TextInput
              testID="pair-host-input"
              placeholder="mac.tail.ts.net:3000"
              placeholderTextColor={colors.ink3}
              value={hostInput}
              onChangeText={setHostInput}
              autoCapitalize="none"
              autoCorrect={false}
              style={[inputStyle, { flex: 1 }]}
            />
            <TextInput
              testID="pair-code-input"
              placeholder="7KQM-4F2X"
              placeholderTextColor={colors.ink3}
              value={codeInput}
              onChangeText={(t) => setCodeInput(formatCode(t))}
              autoCapitalize="characters"
              autoCorrect={false}
              style={[inputStyle, { width: 124 }]}
            />
          </View>
          {err ? <Text role="alert" testID="pair-error" style={{ color: colors.danger, fontSize: 13 }}>{err.copy}</Text> : null}
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: space[2] }}>
            <Button variant="ghost" onPress={close}>Cancel</Button>
            <Button testID="pair-continue" onPress={() => { void onContinue() }}>Continue</Button>
          </View>
        </View>
      ) : null}
      {step.at === "pairing" ? (
        <Text style={{ color: colors.ink2 }}>{`Pairing with ${step.board}…`}</Text>
      ) : null}
      {step.at === "fingerprint" ? (
        <View style={{ gap: space[3] }}>
          <Text style={{ color: colors.ink }}>{`Confirm fingerprint for ${step.board} (${step.link.host}):`}</Text>
          <Text testID="pair-fingerprint" style={{ fontSize: 16, fontWeight: "700", letterSpacing: 1, color: colors.accent }}>
            {showFingerprint(step.link.fingerprint) || "Unavailable"}
          </Text>
          {!step.https ? <Text style={{ fontSize: 12, color: colors.warn }}>Plain HTTP connection: decisions will be read-only unless enabled on the board.</Text> : null}
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: space[2] }}>
            <Button variant="ghost" onPress={() => { revokePending(); setStep({ at: "enter" }) }}>Back</Button>
            <Button testID="pair-confirm" disabled={!showFingerprint(step.link.fingerprint)} onPress={() => { void onConfirm() }}>Confirm & pair</Button>
          </View>
        </View>
      ) : null}
      {step.at === "paired" ? (
        <View style={{ gap: space[3] }}>
          <Text testID="pair-success" style={{ color: colors.ok }}>{`Paired with ${step.board}.`}</Text>
          <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
            <Button onPress={close}>Done</Button>
          </View>
        </View>
      ) : null}
    </Dialog>
  )
}
