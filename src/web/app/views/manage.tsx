import { Dialog } from "../ui/dialog.tsx"
import { Field } from "../ui/field.tsx"
import { READ_ONLY_VIEWS } from "../../../view-query.ts"

export function ViewActions(props: {
  name: string
  where: "board" | "browser"
  write: boolean
  isDefault: boolean
  onRename: () => void
  onMove: () => void
  onDefault: () => void
  onLink: () => void
  onDelete: () => void
}) {
  const boardLocked = props.where === "board" && !props.write
  return (
    <ul class="menu view-actions" role="menu" data-view-actions>
      <li role="none"><button type="button" role="menuitem" data-view-rename-start={props.name} disabled={boardLocked} title={boardLocked ? READ_ONLY_VIEWS : "Rename"} onClick={props.onRename}>Rename</button></li>
      <li role="none"><button type="button" role="menuitem" data-view-move={props.name} disabled={!props.write} title={props.write ? "" : READ_ONLY_VIEWS} onClick={props.onMove}>{props.where === "board" ? "Keep only in this browser" : "Share to this board"}</button></li>
      <li role="none"><button type="button" role="menuitemcheckbox" data-view-default={props.name} aria-checked={props.isDefault ? "true" : "false"} onClick={props.onDefault}>Open this view by default</button></li>
      <li role="none"><button type="button" role="menuitem" data-view-link={props.name} onClick={props.onLink}>Copy link</button></li>
      <li role="none"><button type="button" role="menuitem" data-view-delete={props.name} aria-label={`Delete view ${props.name}`} disabled={boardLocked} title={boardLocked ? READ_ONLY_VIEWS : `Delete view ${props.name}`} onClick={props.onDelete}>Delete</button></li>
    </ul>
  )
}

export function SaveViewDialog(props: {
  name: string
  err: string
  saves: string
  who: string
  write: boolean
  onName: (value: string) => void
  onWho: (who: "board" | "browser") => void
  onClose: () => void
  onSave: () => void
}) {
  return (
    <Dialog title="Save current view" bare onClose={props.onClose}>
      <Field label="Name" value={props.name} hint={props.err} onChange={props.onName} />
      <p class="view-saves" data-view-saves>Saves: {props.saves}</p>
      <fieldset class="view-who">
        <legend>Who sees it</legend>
        <label class={props.who === "board" ? "is-on" : ""}><input type="radio" name="view-who" data-view-who="board" disabled={!props.write} title={props.write ? "This board" : READ_ONLY_VIEWS} checked={props.who === "board"} onChange={() => { if (props.write) props.onWho("board") }} /> This board</label>
        <label class={props.who === "browser" ? "is-on" : ""}><input type="radio" name="view-who" data-view-who="browser" checked={props.who === "browser"} onChange={() => props.onWho("browser")} /> Only this browser</label>
      </fieldset>
      <div class="dialog-actions">
        <button type="button" class="btn btn-ghost" onClick={props.onClose}>Cancel</button>
        <button type="button" class="btn btn-accent" data-view-save onClick={props.onSave}>Save view</button>
      </div>
    </Dialog>
  )
}
