import { createContext } from "react"
export const BottomTabBarHeightContext = createContext(undefined)
export function Sitemap() { return null }
export function Unmatched() { return null }
export function Tabs() { return null }
export function ExperimentalStack() { return null }
export function NativeStackView() { return null }
export function Badge() { return null }
export function Icon() { return null }
export function Label() { return null }
export function VectorIcon() { return null }
export function NavigationAwareActivity({ children }) { return children ?? null }
export function RouteActivity({ children }) { return children ?? null }
export function useActivityMode() { return "visible" }
export function LocaleProvider({ children }) { return children ?? null }
export function useSitemap() { return null }
export function getNavOptions() { return {} }
export function createBaseStackProps() { return {} }
export function createBaseTabProps() { return {} }
export function createNativeStackProps() { return {} }
export function enableLegacyHeaderAppearance() {}
export function maybeHideSplashScreen() {}
export function hide() {}
export function hideAsync() { return Promise.resolve() }
export function preventAutoHideAsync() { return Promise.resolve() }
export function cancelSplashScreenAnimationFrame() {}
export function _internal_maybeHideAsync() { return Promise.resolve(false) }
export function _internal_preventAutoHideAsync() { return Promise.resolve(false) }
export function setStatusBarStyle() {}
export function setStatusBarHidden() {}
export function setStatusBarNetworkActivityIndicatorVisible() {}
export function setStatusBarBackgroundColor() {}
export function setStatusBarTranslucent() {}
export default function StubRoute() { return null }
