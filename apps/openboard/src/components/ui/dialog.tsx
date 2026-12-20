import type { ReactNode } from "react"
import { Modal, Pressable, Text, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { useTheme, useViewport } from "../../theme"
import { Button } from "./button"
import { dialogStyle } from "./styles"

export type DialogProps = {
  open: boolean
  onClose: () => void
  title?: string
  testID?: string
  children?: ReactNode
}

export function Dialog({ open, onClose, title, testID, children }: DialogProps) {
  const { theme } = useTheme()
  const { detailMode } = useViewport()
  const insets = useSafeAreaInsets()
  const asSheet = detailMode === "sheet"
  const sheet = dialogStyle(theme, { isPhone: asSheet })
  return (
    <Modal visible={open} transparent animationType={asSheet ? "slide" : "fade"} onRequestClose={onClose}>
      <View style={{ flex: 1, justifyContent: asSheet ? "flex-end" : "center" }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Dismiss"
          onPress={onClose}
          style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: "rgba(0,0,0,0.45)" }}
        />
        <View
          testID={testID}
          style={[
            sheet,
            asSheet ? { marginHorizontal: 0, paddingBottom: 16 + insets.bottom } : { marginHorizontal: 16 },
          ]}
        >
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: title ? 12 : 0 }}>
            {title ? (
              <Text style={{ flex: 1, color: theme.colors.ink, fontSize: theme.typography.card.fontSize, lineHeight: theme.typography.card.lineHeight }}>
                {title}
              </Text>
            ) : (
              <View style={{ flex: 1 }} />
            )}
            <Button variant="ghost" size="sm" iconOnly accessibilityLabel="Close" onPress={onClose}>
              ×
            </Button>
          </View>
          {children}
        </View>
      </View>
    </Modal>
  )
}
