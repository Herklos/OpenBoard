import { useEffect, useRef, useState } from "preact/hooks"
import { h } from "preact"
import { Info } from "lucide-preact"
import { LFS_TRACK, LFS_UNTRACK, pendingLine } from "./text.ts"

export function ConfirmCommit(props: {
  commit: boolean
  files: number
  bytes: number
  lfs: boolean
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
  onCopied: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const [copied, setCopied] = useState("")
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const node = dialog.current
    node?.showModal()
    cancel.current?.focus()
    const back = () => opener?.focus()
    node?.addEventListener("close", back)
    return () => { node?.removeEventListener("close", back); if (node?.open) node.close() }
  }, [])
  const copy = (command: string) => {
    void navigator.clipboard?.writeText(command).then(() => {
      setCopied(command)
      props.onCopied()
      window.setTimeout(() => setCopied(""), 2000)
    })
  }
  const command = props.commit ? LFS_UNTRACK : LFS_TRACK
  const pending = props.commit ? undefined : pendingLine(props.files, props.bytes)
  return h("dialog", {
    ref: dialog,
    class: "dialog",
    "aria-labelledby": "store-title",
    "aria-describedby": "store-body",
    onCancel: (event: Event) => { if (props.busy) event.preventDefault(); else props.onCancel() },
  },
  h("h2", { id: "store-title" }, props.commit ? "Stop committing attachments?" : "Commit attachments to git?"),
  props.commit
    ? h("div", { id: "store-body" },
      h("p", null, "New files will be ignored by git again. Files already committed stay in history, and git keeps tracking them until you run:"),
      h("div", { class: "store-cmd" }, h("code", null, command), h("button", { type: "button", class: "btn btn-ghost", onClick: () => copy(command) }, copied === command ? "Copied" : "Copy")),
      h("p", { class: "meta" }, "Your files stay on this machine. Other clones lose them on their next pull."))
    : h("ul", { id: "store-body" },
      h("li", null, "Files become part of git history. Anyone who clones the repo gets them."),
      h("li", null, "Removing a file later doesn't erase it from history."),
      pending ? h("li", null, pending) : null,
      h("li", null, "OpenBoard backs up .gitignore, then stops ignoring .board/attachments/.")),
  props.commit ? null : h("div", { class: "callout callout-info" },
    h(Info, { size: 16, "aria-hidden": true }),
    props.lfs
      ? h("p", null, "Git LFS is set up for these files.")
      : h("div", null,
        h("p", null, "Tip: set up Git LFS first so clones stay small."),
        h("div", { class: "store-cmd" }, h("code", null, LFS_TRACK), h("button", { type: "button", class: "btn btn-ghost", onClick: () => copy(LFS_TRACK) }, copied === LFS_TRACK ? "Copied" : "Copy")))),
  h("div", { class: "dialog-actions" },
    h("button", { ref: cancel, type: "button", class: "btn btn-secondary", disabled: props.busy, onClick: props.onCancel }, "Cancel"),
    h("button", { type: "button", class: "btn btn-accent", disabled: props.busy, onClick: props.onConfirm }, props.commit ? "Stop committing" : "Commit attachments")))
}
