import { useEffect, useRef, useState } from "react"
import { Platform, Text, TextInput, View } from "react-native"
import { createApiClient } from "@openboard/api"
import { Button, Dialog } from "../components/ui"
import { useTheme } from "../theme"
import { useInstances } from "./context"
import { executePairFlow, fetchPairIdentity } from "./pair-flow"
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
  const [replaceError, setReplaceError] = useState<string | null>(null)
  const [scanning, setScanning] = useState(false)
  const runIdRef = useRef(0)
  const confirmingRunRef = useRef<number | null>(null)
  useEffect(() => () => { runIdRef.current += 1 }, [])

  const platform = currentPlatform()
  const deviceName = platform === "ios" ? "OpenBoard iOS" : platform === "android" ? "OpenBoard Android" : "OpenBoard Web"
  const browserOrigin = platform === "web" && typeof window !== "undefined" ? window.location.origin : undefined

  const reset = () => {
    runIdRef.current += 1
    confirmingRunRef.current = null
    setScanning(false)
    setStep({ at: "enter" })
    setReplaceError(null)
    setLinkInput("")
    setHostInput("")
    setCodeInput("")
  }
  const close = () => { reset(); setAddOpen(false) }

  const startPreview = async (link: PairLink) => {
    const runId = ++runIdRef.current
    setStep({ at: "pairing", link: { ...link, fingerprint: "" }, board: link.host })
    const preview = await fetchPairIdentity(link.host)
    if (runIdRef.current !== runId) return
    if (!preview.ok) { setStep({ at: "enter", error: preview.error }); return }
    if (preview.fingerprint !== link.fingerprint) { setStep({ at: "enter", error: "fingerprint_mismatch" }); return }
    setStep({ at: "fingerprint", link, board: preview.name, https: preview.https, scope: "decide" })
  }

  const onContinue = async () => {
    setReplaceError(null)
    if (linkInput.trim()) {
      const link = parsePairLink(linkInput)
      if (!link) { setStep({ at: "enter", error: "not_a_link" }); return }
      await startPreview(link)
      return
    }
    const host = hostInput.trim()
    const code = formatCode(codeInput).replace("-", "")
    if (!isValidPairHost(host) || code.length !== CODE_LENGTH) {
      setStep({ at: "enter", error: "invalid" })
      return
    }
    const runId = ++runIdRef.current
    const draftLink: PairLink = { host, code, fingerprint: "" }
    setStep({ at: "pairing", link: draftLink, board: host })
    const preview = await fetchPairIdentity(host)
    if (runIdRef.current !== runId) return
    if (!preview.ok) { setStep({ at: "enter", error: preview.error }); return }
    setStep({
      at: "fingerprint",
      link: { host, code, fingerprint: preview.fingerprint },
      board: preview.name,
      https: preview.https,
      scope: "decide",
    })
  }

  const onConfirm = async () => {
    if (step.at !== "fingerprint" || confirmingRunRef.current !== null) return
    const { link, board } = step
    const runId = ++runIdRef.current
    confirmingRunRef.current = runId
    setReplaceError(null)
    setStep({ at: "pairing", link, board })
    try {
      let res: Awaited<ReturnType<typeof executePairFlow>>
      try {
        res = await executePairFlow(link, { platform, deviceName, browserOrigin })
      } catch {
        if (runIdRef.current === runId) setStep({ at: "enter", error: "unreachable" })
        return
      }
      if (runIdRef.current !== runId) {
        if (res.ok) void createApiClient({ baseUrl: res.meta.baseUrl, token: res.token }).postRevokeSelf().catch(() => {})
        return
      }
      if (!res.ok) { setStep({ at: "enter", error: res.error }); return }
      const added = await addInstance(res.meta, res.token)
      if (runIdRef.current !== runId) return
      if (!added.ok) {
        setReplaceError(added.error ?? "Could not save instance.")
        setStep({ at: "enter" })
        return
      }
      setStep({ at: "paired", board: res.meta.name })
    } finally {
      if (confirmingRunRef.current === runId) confirmingRunRef.current = null
    }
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
            void startPreview(link)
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
          {!err && replaceError ? <Text role="alert" testID="pair-error" style={{ color: colors.danger, fontSize: 13 }}>{replaceError}</Text> : null}
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: space[2] }}>
            <Button variant="ghost" onPress={close}>Cancel</Button>
            <Button testID="pair-continue" onPress={() => { void onContinue() }}>Continue</Button>
          </View>
        </View>
      ) : null}
      {step.at === "pairing" ? (
        <Text style={{ color: colors.ink2 }}>{step.link.fingerprint ? `Pairing with ${step.board}…` : `Checking ${step.board}…`}</Text>
      ) : null}
      {step.at === "fingerprint" ? (
        <View style={{ gap: space[3] }}>
          <Text style={{ color: colors.ink }}>{`Confirm fingerprint for ${step.board} (${step.link.host}):`}</Text>
          <Text testID="pair-fingerprint" style={{ fontSize: 16, fontWeight: "700", letterSpacing: 1, color: colors.accent }}>
            {showFingerprint(step.link.fingerprint) || "Unavailable"}
          </Text>
          {!step.https ? <Text style={{ fontSize: 12, color: colors.warn }}>Plain HTTP connection: decisions will be read-only unless enabled on the board.</Text> : null}
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: space[2] }}>
            <Button variant="ghost" onPress={() => { setStep({ at: "enter" }) }}>Back</Button>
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
