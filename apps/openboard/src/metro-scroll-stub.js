const React = require("react")
const { forwardRef } = React

function merge(a, b) {
  if (!a) return b
  if (!b) return a
  return { ...a, ...b }
}

const ScrollView = forwardRef(function ScrollView(props, ref) {
  const {
    horizontal, contentContainerStyle, style, children, showsHorizontalScrollIndicator,
    showsVerticalScrollIndicator, onScroll, scrollEventThrottle, refreshControl, ...rest
  } = props
  const overflow = horizontal ? { overflowX: "auto", overflowY: "hidden" } : { overflowY: "auto", overflowX: "hidden" }
  return React.createElement(
    "div",
    {
      ...rest,
      ref,
      style: merge(merge({ display: "flex", flexDirection: horizontal ? "column" : "column", minHeight: 0, minWidth: 0 }, overflow), style),
      onScroll,
    },
    React.createElement(
      "div",
      {
        style: merge(
          horizontal
            ? { display: "flex", flexDirection: "row", alignItems: "flex-start" }
            : { display: "flex", flexDirection: "column" },
          contentContainerStyle,
        ),
      },
      children,
    ),
  )
})

module.exports = ScrollView
module.exports.default = ScrollView
