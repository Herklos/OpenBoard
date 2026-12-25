import { useEffect, useRef, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { Modal, Platform, Pressable, Text, View } from "react-native"
import { attachmentLightboxOpen } from "../../board/attach/lightbox-state"
import { domClass, webAttrs } from "../../web-attrs"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { useTheme, useViewport } from "../../theme"
import { Button } from "./button"
import { dialogStyle } from "./styles"

const FOCUSABLE = "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])"
const INERT = ["[data-testid='app-shell']"]
let inertDepth = 0
const layers: { onKey: (event: KeyboardEvent) => void }[] = []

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

/** Re-find the opener after React replaces the DOM node on close. */
function focusOpener(node: HTMLElement | null) {
  if (!node) return
  if (node.isConnected) { node.focus(); return }
  const slot = node.closest?.("[data-slot]")?.getAttribute("data-slot")
  const testid = node.getAttribute("data-testid") || node.closest?.("[data-testid]")?.getAttribute("data-testid")
  const aria = node.getAttribute("aria-label")
  const id = node.id
  const next = (
    (slot && document.querySelector(`[data-slot='${slot}'] button, [data-slot='${slot}'] [href], [data-slot='${slot}'] [role='button'], [data-slot='${slot}'] [tabindex]:not([tabindex='-1'])`))
    || (testid && document.querySelector(`[data-testid='${testid}']`))
    || (id && document.getElementById(id))
    || (aria && document.querySelector(`[aria-label=${JSON.stringify(aria)}]`))
  )
  if (next instanceof HTMLElement) next.focus()
}

export type DialogProps = {
  open: boolean
  onClose: () => void
  title?: string
  testID?: string
  asSheet?: boolean
  /** Desktop default is centered; `"top"` pins the panel (Search uses top: 80 / phone top: 0). */
  placement?: "center" | "top"
  className?: string
  focusSelector?: string
  children?: ReactNode
}

export function Dialog({ open, onClose, title, testID, asSheet, placement = "center", className, focusSelector, children }: DialogProps) {
  const { theme } = useTheme()
  const { isPhone } = useViewport()
  const insets = useSafeAreaInsets()
  const sheetLayout = asSheet ?? isPhone
  const top = placement === "top"
  const sheet = dialogStyle(theme, { isPhone: sheetLayout })
  const name = title?.trim() || "Dialog"
  const openerRef = useRef<HTMLElement | null>(null)
  const wasOpen = useRef(false)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  // Capture the opener before children mount/autoFocus replace document.activeElement.
  // Ignore focus already inside a dialog (Strict Mode remount / focusSelector).
  if (open && !wasOpen.current && Platform.OS === "web" && typeof document !== "undefined") {
    const active = document.activeElement
    openerRef.current = active instanceof HTMLElement && !active.closest("[role='dialog']") ? active : openerRef.current
  }
  if (!open && wasOpen.current) { /* keep openerRef for the close effect */ }
  wasOpen.current = open
  useEffect(() => {
    if (!open || Platform.OS !== "web") return
    const previous = openerRef.current
    const release = holdPage()
    const root = () => {
      const node = document.querySelector(testID ? `[data-testid='${testID}']` : "[role='dialog']")
      return node instanceof HTMLElement ? node : null
    }
    const nodes = () => [...(root()?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])]
      .filter((node) => !node.hasAttribute("disabled") && node.getAttribute("aria-hidden") !== "true")
      .filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden" && !el.closest("[hidden], [inert]"))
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
    const layer = {
      onKey: (event: KeyboardEvent) => {
        if (event.key === "Escape" || event.code === "Escape") {
          if (event.defaultPrevented) return
          if (lightboxUp()) {
            event.preventDefault()
            event.stopPropagation()
            window.dispatchEvent(new Event("ob-close-light"))
            return
          }
          event.preventDefault()
          closeRef.current()
          return
        }
        if (event.key !== "Tab") return
        const list = nodes()
        if (!list.length) { event.preventDefault(); return }
        const active = document.activeElement
        const index = active instanceof HTMLElement ? list.indexOf(active) : -1
        event.preventDefault()
        if (event.shiftKey) (index <= 0 ? list[list.length - 1] : list[index - 1])!.focus()
        else (index < 0 || index >= list.length - 1 ? list[0] : list[index + 1])!.focus()
      },
    }
    layers.push(layer)
    const onKey = (event: KeyboardEvent) => {
      if (layers[layers.length - 1] !== layer) return
      layer.onKey(event)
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
      const at = layers.indexOf(layer)
      if (at >= 0) layers.splice(at, 1)
      window.clearInterval(pulse)
      window.clearTimeout(stop)
      release()
      focusOpener(previous)
    }
  }, [open, name, testID, focusSelector])
  if (!open) return null
  const justify = top ? "flex-start" : sheetLayout ? "flex-end" : "center"
  const panelStyle = sheetLayout
    ? top
      ? { marginHorizontal: 0, flex: 1, alignSelf: "stretch" as const, borderTopLeftRadius: 0, borderTopRightRadius: 0, borderBottomLeftRadius: 0, borderBottomRightRadius: 0, paddingBottom: 16 + insets.bottom }
      : { marginHorizontal: 0, paddingBottom: 16 + insets.bottom }
    : { marginHorizontal: 16, ...(top ? { marginTop: 80 } : {}) }
  const isDrawer = (className || "").split(/\s+/).includes("drawer")
  // Web-only fixed layers (RN ViewStyle has no "fixed"); cast for DOM hit-testing above .shell.
  const webLayer = (Platform.OS === "web"
    ? (isDrawer
      ? { position: "fixed", top: 0, right: 0, bottom: 0, width: 480, maxWidth: "100%", zIndex: 41, marginHorizontal: 0, alignSelf: "flex-end", paddingVertical: 0, paddingHorizontal: 0, borderRadius: 0, borderWidth: 0 }
      : sheetLayout
        ? { position: "fixed", left: 0, right: 0, bottom: 0, zIndex: 41, marginHorizontal: 0, alignSelf: "stretch" }
        : { position: "fixed", top: top ? 80 : "12vh", left: "50%", transform: "translateX(-50%)", zIndex: 41, width: "min(600px, calc(100% - 32px))", maxWidth: 600, marginHorizontal: 0 })
    : null) as object | null
  const panel = (
    <View style={{ flex: 1, justifyContent: justify }}>
      {Platform.OS === "web" ? (
        <div className="dialog-back" aria-hidden="true" onClick={onClose} style={{ position: "fixed", inset: 0, zIndex: 40, background: "rgba(0,0,0,0.45)" }} />
      ) : (
        <Pressable accessibilityRole="button" accessibilityLabel="Dismiss" onPress={onClose} style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: "rgba(0,0,0,0.45)" }} />
      )}
      <View
        testID={testID}
        accessibilityLabel={name}
        ref={domClass(className || "dialog")}
        {...webAttrs({ role: "dialog", "aria-modal": "true", "aria-label": name, tabIndex: -1 })}
        style={[sheet, panelStyle, webLayer as never]}
      >
        {isDrawer ? null : (
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: title ? 12 : 0 }}>
            {title ? (
              <Text accessibilityRole="header" style={{ flex: 1, color: theme.colors.ink, fontSize: theme.typography.card.fontSize, lineHeight: theme.typography.card.lineHeight }}>
                {title}
              </Text>
            ) : (
              <View style={{ flex: 1 }} />
            )}
            {Platform.OS === "web" ? (
              <button type="button" aria-label="Close" onClick={onClose} className="btn btn-ghost btn-sm ob-close">×</button>
            ) : (
              <Button variant="ghost" size="sm" accessibilityLabel="Close" onPress={onClose}>Close</Button>
            )}
          </View>
        )}
        {children}
      </View>
    </View>
  )
  // Web: portal avoids RNW ModalFocusTrap stealing focus on close.
  if (Platform.OS === "web" && typeof document !== "undefined") {
    return createPortal(
      <div style={{ position: "fixed", inset: 0, zIndex: 40, display: "flex", flexDirection: "column" }}>{panel}</div>,
      document.body,
    )
  }
  return (
    <Modal
      visible
      transparent
      animationType={sheetLayout && !top ? "slide" : "fade"}
      accessibilityViewIsModal
      accessibilityLabel={name}
      onRequestClose={() => {
        if (lightboxUp()) {
          window.dispatchEvent(new Event("ob-close-light"))
          return
        }
        onClose()
      }}
    >
      {panel}
    </Modal>
  )
}
