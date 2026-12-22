import { createElement } from "react"
import { avatarNodes, detailFor, type AvatarDetail, type AvatarNode } from "./avatar"

const render = (node: AvatarNode, i: number): React.ReactNode => createElement(node.tag, { key: i, ...node.props }, node.children?.map(render))

/** Web: inline <svg>. Decorative by default; pass a label only when no agent name is next to it. */
export function AgentAvatar({ seed, agent, size, detail, label }: { seed: string; agent: string; size: number; detail?: AvatarDetail; label?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" style={{ display: "block", flex: "none" }} {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}>
      {avatarNodes(seed, agent, detail ?? detailFor(size)).map(render)}
    </svg>
  )
}
