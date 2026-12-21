import React from "react"
import { View } from "react-native"

export const featureFlags = { experiment: {} }
export const compatibilityFlags = {}
export function enableScreens() {}
export function enableFreeze() {}
export function screensEnabled() { return false }
export function freezeEnabled() { return false }
export function isSearchBarAvailableForCurrentPlatform() { return false }
export function executeNativeBackPress() { return false }
export function useTransitionProgress() {
  return { progress: { value: 0 }, closing: { value: 0 }, goingForward: { value: 0 } }
}

const Screen = React.forwardRef(function Screen({ children, ...props }, ref) {
  return React.createElement(View, { ...props, ref }, children)
})

export default Screen
export { Screen }
export const InnerScreen = Screen
export const ScreenContext = React.createContext(Screen)
export const ScreenStack = Screen
export const ScreenContainer = Screen
export const ScreenStackItem = Screen
export const ScreenFooter = Screen
export const ScreenContentWrapper = Screen
export const FullWindowOverlay = Screen
export const SearchBar = Screen
export const ScreenStackHeaderConfig = Screen
export const ScreenStackHeaderSubview = Screen
export const ScreenStackHeaderLeftView = Screen
export const ScreenStackHeaderCenterView = Screen
export const ScreenStackHeaderRightView = Screen
export const ScreenStackHeaderBackButtonImage = Screen
export const ScreenStackHeaderSearchBarView = Screen
