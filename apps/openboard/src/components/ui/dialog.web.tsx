import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { attachmentLightboxOpen } from "../../board/attach/lightbox-state"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { useViewport } from "../../theme"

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

function focusOpener(node: HTMLElement | null) {
  if (!node) return
  if (node.isConnected) { node.focus(); return }
  const slot = node.closest?.("[data-slot]")?.getAttribute("data-slot")
  const testid = node.getAttribute("data-testid") || node.closest?.("[data-testid]")?.getAttribute("data-testid")
  const id = node.id
  const aria = node.getAttribute("aria-label")
  const q = (sel: string) => document.querySelector(sel)
  const next = (slot && q(`[data-slot='${slot}'] button, [data-slot='${slot}'] [href], [data-slot='${slot}'] [role='button']`))
    || (testid && q(`[data-testid='${testid}']`))
    || (id && document.getElementById(id))
    || (aria && q(`[aria-label=${JSON.stringify(aria)}]`))
  if (next instanceof HTMLElement) next.focus()
}

export type DialogProps = {
  open: boolean
  onClose: () => void
  title?: string
  testID?: string
  asSheet?: boolean
  placement?: "center" | "top"
  className?: string
  focusSelector?: string
  children?: ReactNode
}

export function Dialog({ open, onClose, title, testID, asSheet, placement = "center", className, focusSelector, children }: DialogProps) {
  const { isPhone } = useViewport()
  const insets = useSafeAreaInsets()
  const sheetLayout = asSheet ?? isPhone
  const top = placement === "top"
  const name = title?.trim() || "Dialog"
  const nameRef = useRef(name)
  nameRef.current = name
  const openerRef = useRef<HTMLElement | null>(null)
  const wasOpen = useRef(false)
  const closeRef = useRef(onClose)
  const [mounted, setMounted] = useState(false)
  closeRef.current = onClose
  useEffect(() => { setMounted(true) }, [])
  if (open && !wasOpen.current && typeof document !== "undefined") {
    const active = document.activeElement
    openerRef.current = active instanceof HTMLElement && !active.closest("[role='dialog']") ? active : openerRef.current
  }
  wasOpen.current = open
  useEffect(() => {
    if (!open || !mounted) return
    const previous = openerRef.current
    const release = holdPage()
    const root = () => {
      const node = document.querySelector(testID ? `[data-testid='${testID}']` : "[role='dialog']")
      return node instanceof HTMLElement ? node : null
    }
    const nodes = () => {
      const raw = [...(root()?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])]
        .filter((node) => !node.hasAttribute("disabled") && node.getAttribute("aria-hidden") !== "true")
        .filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden" && !el.closest("[hidden], [inert]"))
      const pick = new Map<string, HTMLInputElement>()
      for (const el of raw) {
        if (!(el instanceof HTMLInputElement) || el.type !== "radio" || !el.name) continue
        const cur = pick.get(el.name)
        if (!cur || (el.checked && !cur.checked)) pick.set(el.name, el)
      }
      return raw.filter((el) => !(el instanceof HTMLInputElement) || el.type !== "radio" || !el.name || pick.get(el.name) === el)
    }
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
        if (lightboxUp()) return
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
        node.setAttribute("aria-label", nameRef.current)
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
  }, [open, mounted, testID, focusSelector])
  if (!open || !mounted) return null
  const isDrawer = (className || "").split(/\s+/).includes("drawer")
  const sheetStyle: CSSProperties | undefined = !isDrawer && sheetLayout
    ? { left: 0, right: 0, bottom: 0, top: "auto", transform: "none", width: "100%", maxWidth: "none", borderRadius: "14px 14px 0 0", paddingBottom: 16 + insets.bottom }
    : top ? { top: 80 } : undefined
  return createPortal(
    <>
      <div className="dialog-back" aria-hidden="true" onClick={onClose} />
      <div
        data-testid={testID}
        className={className || "dialog"}
        role="dialog"
        aria-modal="true"
        aria-label={name}
        tabIndex={-1}
        style={sheetStyle}
      >
        {isDrawer ? null : (
          <>
            {title ? <h2>{title}</h2> : null}
            <button type="button" aria-label="Close" onClick={onClose} className="btn btn-ghost btn-sm dialog-x">Close</button>
          </>
        )}
        {children}
      </div>
    </>,
    document.body,
  )
}
