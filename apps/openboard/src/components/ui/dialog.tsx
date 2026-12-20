import { useEffect, type ReactNode } from "react"
import { Modal, Platform, Pressable, Text, View } from "react-native"
import { attachmentLightboxOpen } from "../../board/attachments"
import { domClass } from "../../web-attrs"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { useTheme, useViewport } from "../../theme"
import { Button } from "./button"
import { dialogStyle } from "./styles"

function lightboxUp(): boolean {
  if (attachmentLightboxOpen()) return true
  if (typeof document === "undefined") return false
  return Boolean(document.querySelector("[data-lb-next], [data-lightbox], [aria-label='Attachment preview']"))
}

export type DialogProps = {
  open: boolean
  onClose: () => void
  title?: string
  testID?: string
  asSheet?: boolean
  className?: string
  children?: ReactNode
}

export function Dialog({ open, onClose, title, testID, asSheet, className, children }: DialogProps) {
  const { theme } = useTheme()
  const { isPhone } = useViewport()
  const insets = useSafeAreaInsets()
  const sheetLayout = asSheet ?? isPhone
  const sheet = dialogStyle(theme, { isPhone: sheetLayout })
  const name = title?.trim() || "Dialog"
  useEffect(() => {
    if (!open || Platform.OS !== "web") return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" || event.code === "Escape") {
        if (lightboxUp()) {
          event.stopPropagation()
          window.dispatchEvent(new Event("ob-close-light"))
          return
        }
        onClose()
      }
    }
    window.addEventListener("keydown", onKey)
    const label = () => {
      for (const node of document.querySelectorAll('[role="dialog"], [aria-modal="true"]')) {
        if (!(node instanceof HTMLElement)) continue
        if (node.getAttribute("aria-label") || node.getAttribute("aria-labelledby")) continue
        node.setAttribute("aria-label", name)
      }
    }
    label()
    const timer = window.setInterval(label, 50)
    const stop = window.setTimeout(() => window.clearInterval(timer), 1000)
    return () => {
      window.removeEventListener("keydown", onKey)
      window.clearInterval(timer)
      window.clearTimeout(stop)
    }
  }, [open, onClose, name])
  if (!open) return null
  return (
    <Modal
      visible
      transparent
      animationType={Platform.OS === "web" ? "none" : sheetLayout ? "slide" : "fade"}
      accessibilityLabel={name}
      onRequestClose={() => {
        if (lightboxUp()) {
          window.dispatchEvent(new Event("ob-close-light"))
          return
        }
        onClose()
      }}
    >
      <View style={{ flex: 1, justifyContent: sheetLayout ? "flex-end" : "center" }}>
        {Platform.OS === "web" ? (
          <div
            role="button"
            aria-label="Dismiss"
            tabIndex={0}
            onClick={onClose}
            onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") onClose() }}
            style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, background: "rgba(0,0,0,0.45)" }}
          />
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Dismiss"
            onPress={onClose}
            style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: "rgba(0,0,0,0.45)" }}
          />
        )}
        <View
          testID={testID}
          accessibilityLabel={name}
          ref={domClass(className || "")}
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
            <Button variant="ghost" size="sm" accessibilityLabel="Close" onPress={onClose}>
              Close
            </Button>
          </View>
          {children}
        </View>
      </View>
    </Modal>
  )
}
