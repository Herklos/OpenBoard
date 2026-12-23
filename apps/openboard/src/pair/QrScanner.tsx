import { Text, View } from "react-native"
import { Button } from "../components/ui"
import type { PairLink } from "../instances/pairing"
import { useTheme } from "../theme"

export const canScanQr = false

export type QrScannerProps = {
  onScanned: (link: PairLink) => void
  onCancel: () => void
}

export function QrScanner({ onCancel }: QrScannerProps) {
  const { theme } = useTheme()
  return (
    <View style={{ gap: theme.space[2] }}>
      <Text style={{ fontSize: 13, color: theme.colors.ink2 }}>
        QR scanning is available in the native iOS and Android app. Paste the pairing link or enter the host and code instead.
      </Text>
      <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
        <Button variant="ghost" onPress={onCancel}>Close</Button>
      </View>
    </View>
  )
}
