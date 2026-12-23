import type { ReactNode } from "react"
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { computeSheetInsets } from "../../native/safe-area"
import { MIN_TOUCH_TARGET } from "../../native/touch-target"
import { useTheme, useViewport } from "../../theme"
import { Button } from "./button"
import { dialogStyle } from "./styles"

export type DialogProps = {
  open: boolean
  onClose: () => void
  title?: string
  testID?: string
  asSheet?: boolean
  placement?: "center" | "top"
  className?: string
  focusSelector?: string
  scrollable?: boolean
  children?: ReactNode
}

export function Dialog({ open, onClose, title, testID, asSheet, placement = "center", className, scrollable, children }: DialogProps) {
  const { theme } = useTheme()
  const { isPhone } = useViewport()
  const insets = useSafeAreaInsets()
  if (!open) return null

  const sheetLayout = asSheet ?? isPhone
  const top = placement === "top"
  const isDrawer = (className || "").split(/\s+/).includes("drawer")
  const useScroll = scrollable ?? !isDrawer
  const sheet = dialogStyle(theme, { isPhone: sheetLayout })
  const name = title?.trim() || "Dialog"
  const pad = computeSheetInsets(insets, { sheetLayout, placement, basePadding: 16 })
  const justify = top ? "flex-start" : sheetLayout ? "flex-end" : "center"

  const panelStyle = sheetLayout
    ? top
      ? {
          marginHorizontal: 0,
          flex: 1,
          alignSelf: "stretch" as const,
          borderTopLeftRadius: 0,
          borderTopRightRadius: 0,
          borderBottomLeftRadius: 0,
          borderBottomRightRadius: 0,
          ...pad,
        }
      : {
          marginHorizontal: 0,
          maxHeight: "90%" as const,
          ...pad,
        }
    : {
        marginHorizontal: 16,
        maxHeight: "88%" as const,
        ...pad,
      }

  return (
    <Modal
      visible
      transparent
      animationType={sheetLayout && !top ? "slide" : "fade"}
      accessibilityViewIsModal
      accessibilityLabel={name}
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={{ flex: 1, justifyContent: justify }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Dismiss"
          onPress={onClose}
          style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: "rgba(0,0,0,0.45)" }}
        />
        <View
          testID={testID}
          accessibilityLabel={name}
          style={[sheet, panelStyle]}
        >
          {sheetLayout && !top && !isDrawer ? (
            <View style={{ alignItems: "center", paddingBottom: 10 }}>
              <View style={{ width: 36, height: 4, borderRadius: 2, backgroundColor: theme.colors.borderStrong }} />
            </View>
          ) : null}
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: title && !isDrawer ? 12 : 4 }}>
            {title && !isDrawer ? (
              <Text accessibilityRole="header" style={{ flex: 1, color: theme.colors.ink, fontSize: theme.typography.card.fontSize, lineHeight: theme.typography.card.lineHeight, fontWeight: "600" }}>
                {title}
              </Text>
            ) : (
              <View style={{ flex: 1 }} />
            )}
            <Button
              variant="ghost"
              size="sm"
              accessibilityLabel="Close"
              onPress={onClose}
              style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET }}
            >
              Close
            </Button>
          </View>
          {useScroll ? (
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1 }}>
              {children}
            </ScrollView>
          ) : (
            <View style={{ flexShrink: 1 }}>
              {children}
            </View>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  )
}
