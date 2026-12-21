const router = require("expo-router/build/layouts/stack-router")

function Stack() {
  return null
}
Stack.Screen = function Screen() { return null }
Stack.Header = function Header() { return null }
Stack.Title = function Title() { return null }
Stack.Toolbar = function Toolbar() { return null }

module.exports = {
  StackRouter: router.StackRouter,
  stackRouterOverride: router.stackRouterOverride,
  default: Stack,
}
