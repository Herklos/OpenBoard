import { Text, View } from "react-native"
import { useTheme } from "../../theme"
import { parseInlineMarkdown, parseMarkdownBlocks, type MarkdownBlock } from "./markdown"

export function MarkdownBody({ text }: { text: string }) {
  const { theme } = useTheme()
  const c = theme.colors, sp = theme.space, ty = theme.typography
  const body = { color: c.ink, fontSize: ty.body.fontSize, lineHeight: ty.body.lineHeight }
  const inline = (value: string) => parseInlineMarkdown(value).map((token, idx) => token.kind === "text" ? token.text : (
    <Text key={idx} style={token.kind === "code" ? { fontFamily: theme.fonts.mono, backgroundColor: c.surface2 } : token.kind === "bold" ? { fontWeight: "700" } : { fontStyle: "italic" }}>{token.text}</Text>
  ))
  const render = (block: MarkdownBlock, index: number) => {
    if (block.kind === "heading") {
      const size = block.level === 1 ? 17 : block.level === 2 ? 15 : 14
      return <Text key={index} accessibilityRole="header" style={{ color: c.ink, fontSize: size, fontWeight: "700", marginTop: index ? sp[1] : 0 }}>{inline(block.text)}</Text>
    }
    if (block.kind === "code") return <Text key={index} style={{ fontFamily: theme.fonts.mono, fontSize: ty.meta.fontSize, color: c.ink, backgroundColor: c.surface2, padding: sp[2], borderRadius: theme.radius.control }}>{block.text}</Text>
    if (block.kind === "list") return (
      <View key={index} style={{ gap: sp[1], paddingLeft: sp[2] }}>
        {block.items.map((item, j) => <Text key={j} style={body}>{`${block.ordered ? `${j + 1}.` : "•"}  `}{inline(item)}</Text>)}
      </View>
    )
    return <Text key={index} style={body}>{inline(block.text)}</Text>
  }
  return <View style={{ gap: sp[2] }}>{parseMarkdownBlocks(text).map(render)}</View>
}
