import { createElement, type ComponentType } from "react"
import Svg, { Circle, Ellipse, G, Path, Rect } from "react-native-svg"
import { avatarNodes, detailFor, type AvatarDetail, type AvatarNode } from "./avatar"

const TAGS: Record<AvatarNode["tag"], ComponentType<any>> = { path: Path, rect: Rect, circle: Circle, ellipse: Ellipse, g: G }
const render = (node: AvatarNode, i: number): React.ReactNode => createElement(TAGS[node.tag], { key: i, ...node.props }, node.children?.map(render))

/** iOS and Android: the same nodes through react-native-svg. */
export function AgentAvatar({ seed, agent, size, detail, label }: { seed: string; agent: string; size: number; detail?: AvatarDetail; label?: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 48 48" {...(label ? { accessible: true, accessibilityRole: "image" as const, accessibilityLabel: label } : { accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" as const })}>
      {avatarNodes(seed, agent, detail ?? detailFor(size)).map(render)}
    </Svg>
  )
}
