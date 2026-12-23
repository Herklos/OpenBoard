import { Text, View } from "react-native"
import { domClass } from "../../web-attrs"
import { parseInlineMarkdown, parseMarkdownBlocks } from "./markdown"

export function MarkdownBody({ text }: { text: string }) {
  const inline = (value: string) => parseInlineMarkdown(value).map((token, idx) => token.kind === "text" ? token.text : (
    <Text key={idx} ref={domClass(token.kind === "code" ? "md-code" : "md-bold")}>{token.text}</Text>
  ))
  return (
    <View ref={domClass("md")}>
      {parseMarkdownBlocks(text).map((block, index) => block.kind === "list"
        ? <View key={index} ref={domClass("md-list")}>{block.items!.map((item, j) => <Text key={j}>{"•  "}{inline(item)}</Text>)}</View>
        : <Text key={index} accessibilityRole={block.kind === "heading" ? "header" : undefined} ref={domClass(`md-${block.kind}`)}>{block.kind === "code" ? block.text : inline(block.text!)}</Text>)}
    </View>
  )
}
