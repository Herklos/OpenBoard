import { useEffect, type ReactNode } from "react"
import { Modal, Platform, Pressable, Text, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { useTheme, useViewport } from "../../theme"
import { Button } from "./button"
import { dialogStyle } from "./styles"

export type DialogProps = {
  open: boolean
  onClose: () => void
  title?: string
  testID?: string
  asSheet?: boolean
  children?: ReactNode
}

export function Dialog({ open, onClose, title, testID, asSheet, children }: DialogProps) {
  const { theme } = useTheme()
  const { isPhone } = useViewport()
  const insets = useSafeAreaInsets()
  const sheetLayout = asSheet ?? isPhone
  const sheet = dialogStyle(theme, { isPhone: sheetLayout })
  useEffect(() => {
    if (!open || Platform.OS !== "web") return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [open, onClose])
  return (
    <Modal visible={open} transparent animationType={sheetLayout ? "slide" : "fade"} onRequestClose={onClose}>
      <View style={{ flex: 1, justifyContent: sheetLayout ? "flex-end" : "center" }}>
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
            sheetLayout ? { marginHorizontal: 0, paddingBottom: 16 + insets.bottom } : { marginHorizontal: 16 },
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
