import { useEffect, useRef, type ReactNode } from "react"
import { Modal, Platform, Pressable, Text, View } from "react-native"
import { attachmentLightboxOpen } from "../../board/attachments"
import { domClass, webAttrs } from "../../web-attrs"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { useTheme, useViewport } from "../../theme"
import { Button } from "./button"
import { dialogStyle } from "./styles"

const FOCUSABLE = "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])"
const INERT = ["[data-testid='app-shell']"]
let inertDepth = 0

function lightboxUp(): boolean {
  if (attachmentLightboxOpen()) return true
  if (typeof document === "undefined") return false
  return Boolean(document.querySelector("[data-lb-next], [data-lightbox], [aria-label='Attachment preview']"))
}

function holdPage(): () => void {
  if (typeof document === "undefined") return () => {}
  inertDepth += 1
  if (inertDepth === 1) for (const sel of INERT) document.querySelector(sel)?.setAttribute("inert", "")
  return () => {
    inertDepth = Math.max(0, inertDepth - 1)
    if (inertDepth === 0) for (const sel of INERT) document.querySelector(sel)?.removeAttribute("inert")
  }
}

export type DialogProps = {
  open: boolean
  onClose: () => void
  title?: string
  testID?: string
  asSheet?: boolean
  className?: string
  focusSelector?: string
  children?: ReactNode
}

export function Dialog({ open, onClose, title, testID, asSheet, className, focusSelector, children }: DialogProps) {
  const { theme } = useTheme()
  const { isPhone } = useViewport()
  const insets = useSafeAreaInsets()
  const sheetLayout = asSheet ?? isPhone
  const sheet = dialogStyle(theme, { isPhone: sheetLayout })
  const name = title?.trim() || "Dialog"
  const openerRef = useRef<HTMLElement | null>(null)
  useEffect(() => {
    if (!open || Platform.OS !== "web") return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    openerRef.current = previous
    const release = holdPage()
    const root = () => {
      const node = document.querySelector(testID ? `[data-testid='${testID}']` : "[role='dialog']")
      return node instanceof HTMLElement ? node : null
    }
    const nodes = () => [...(root()?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])]
      .filter((node) => !node.hasAttribute("disabled") && node.getAttribute("aria-hidden") !== "true")
    const focusFirst = () => {
      const preferred = focusSelector ? root()?.querySelector<HTMLElement>(focusSelector) : null
      if (focusSelector && !preferred) return false
      const list = nodes().filter((node) => node.getAttribute("aria-label") !== "Close" || !nodes().some((other) => other !== node))
      const fallback = list.find((node) => node.getAttribute("aria-label") !== "Close") ?? list[0] ?? root()
      ;(preferred ?? fallback)?.focus()
      return true
    }
    let tries = 0
    const timer = window.setInterval(() => {
      tries += 1
      if (focusFirst() || tries >= 20) window.clearInterval(timer)
    }, 20)
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" || event.code === "Escape") {
        if (lightboxUp()) {
          event.stopPropagation()
          window.dispatchEvent(new Event("ob-close-light"))
          return
        }
        event.preventDefault()
        onClose()
        return
      }
      if (event.key !== "Tab") return
      const list = nodes()
      if (!list.length) { event.preventDefault(); return }
      const first = list[0]!
      const last = list[list.length - 1]!
      const active = document.activeElement
      const inside = active instanceof Node && root()?.contains(active)
      if (event.shiftKey && (active === first || !inside)) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && (active === last || !inside)) { event.preventDefault(); first.focus() }
    }
    window.addEventListener("keydown", onKey)
    const label = () => {
      for (const node of document.querySelectorAll('[role="dialog"]')) {
        if (!(node instanceof HTMLElement)) continue
        if (!node.getAttribute("aria-modal")) node.setAttribute("aria-modal", "true")
        if (node.getAttribute("aria-label") || node.getAttribute("aria-labelledby")) continue
        node.setAttribute("aria-label", name)
      }
    }
    label()
    const pulse = window.setInterval(label, 50)
    const stop = window.setTimeout(() => window.clearInterval(pulse), 1000)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener("keydown", onKey)
      window.clearInterval(pulse)
      window.clearTimeout(stop)
      release()
      const back = openerRef.current?.isConnected ? openerRef.current : previous?.isConnected ? previous : null
      back?.focus()
    }
  }, [open, onClose, name, testID, focusSelector])
  if (!open) return null
  return (
    <Modal
      visible
      transparent
      animationType={Platform.OS === "web" ? "none" : sheetLayout ? "slide" : "fade"}
      accessibilityViewIsModal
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
          <div aria-hidden="true" onClick={onClose} style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,0.45)" }} />
        ) : (
          <Pressable accessibilityRole="button" accessibilityLabel="Dismiss" onPress={onClose} style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: "rgba(0,0,0,0.45)" }} />
        )}
        <View
          testID={testID}
          accessibilityLabel={name}
          ref={domClass(className || "")}
          {...webAttrs({ role: "dialog", "aria-modal": "true", "aria-label": name, tabIndex: -1 })}
          style={[
            sheet,
            sheetLayout ? { marginHorizontal: 0, paddingBottom: 16 + insets.bottom } : { marginHorizontal: 16 },
          ]}
        >
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: title ? 12 : 0 }}>
            {title ? (
              <Text accessibilityRole="header" style={{ flex: 1, color: theme.colors.ink, fontSize: theme.typography.card.fontSize, lineHeight: theme.typography.card.lineHeight }}>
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
