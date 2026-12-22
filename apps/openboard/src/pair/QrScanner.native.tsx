import { useRef, useState } from "react"
import { Text, View } from "react-native"
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from "expo-camera"
import { Button } from "../components/ui"
import { PAIR_ERROR, type PairLink } from "../instances/pairing"
import { useTheme } from "../theme"
import { parseQrPairPayload } from "./pair-link"

export const canScanQr = true

export type QrScannerProps = {
  onScanned: (link: PairLink) => void
  onCancel: () => void
}

export function QrScanner({ onScanned, onCancel }: QrScannerProps) {
  const { theme } = useTheme()
  const { colors, space } = theme
  const [permission, requestPermission] = useCameraPermissions()
  const [error, setError] = useState<string | null>(null)
  const lockedRef = useRef(false)

  const handleScan = (result: BarcodeScanningResult) => {
    if (lockedRef.current) return
    const link = parseQrPairPayload(result.data)
    if (!link) {
      setError(PAIR_ERROR.not_a_link.copy)
      return
    }
    lockedRef.current = true
    setError(null)
    onScanned(link)
  }

  if (!permission) {
    return (
      <View style={{ gap: space[3] }}>
        <Text style={{ fontSize: 13, color: colors.ink2 }}>Checking camera permission…</Text>
        <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
          <Button variant="ghost" onPress={onCancel}>Cancel</Button>
        </View>
      </View>
    )
  }

  if (!permission.granted) {
    return (
      <View style={{ gap: space[3] }}>
        <Text style={{ fontSize: 13, color: colors.ink2 }}>
          Camera access is needed to scan a pairing QR code from your OpenBoard instance.
        </Text>
        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: space[2] }}>
          <Button variant="ghost" onPress={onCancel}>Cancel</Button>
          <Button testID="qr-grant-camera" onPress={() => { void requestPermission() }}>Allow camera</Button>
        </View>
      </View>
    )
  }

  return (
    <View style={{ gap: space[3] }}>
      <View style={{ height: 240, borderRadius: 12, overflow: "hidden", backgroundColor: colors.surface2 }}>
        <CameraView
          testID="qr-camera-view"
          style={{ flex: 1 }}
          facing="back"
          barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
          onBarcodeScanned={handleScan}
        />
      </View>
      {error ? <Text testID="qr-scan-error" style={{ fontSize: 12, color: colors.danger }}>{error}</Text> : null}
      <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
        <Button variant="ghost" onPress={onCancel}>Cancel</Button>
      </View>
    </View>
  )
}
