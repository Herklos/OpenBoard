const { getDefaultConfig } = require("expo/metro-config")
const path = require("path")

const config = getDefaultConfig(__dirname)
const sitemapStub = path.join(__dirname, "src/metro-sitemap-stub.js")
const animatedStub = path.join(__dirname, "src/metro-animated-stub.js")

const WEB_UNUSED_EXPORTS = new Set([
  "./views/useSitemap",
  "./layouts/Tabs",
  "./layouts/experimental-stack",
  "./react-navigation/native-stack",
  "./react-navigation/native-stack/views/headerAppearance",
  "./layouts/createBaseTabProps",
  "./layouts/createNativeStackProps",
])

config.resolver.resolveRequest = (context, moduleName, platform) => {
  const name = moduleName.replaceAll("\\", "/")
  if (
    name === "./Sitemap" || name === "./Unmatched"
    || name.endsWith("/views/Sitemap") || name.endsWith("/views/Sitemap.js")
    || name.endsWith("/views/Unmatched") || name.endsWith("/views/Unmatched.js")
  ) {
    return { type: "sourceFile", filePath: sitemapStub }
  }
  const origin = (context.originModulePath || "").replaceAll("\\", "/")
  if (platform === "web") {
    if (origin.endsWith("/expo-router/build/exports.js") && WEB_UNUSED_EXPORTS.has(name)) {
      return { type: "sourceFile", filePath: sitemapStub }
    }
    if (name === "../react-navigation/bottom-tabs" && (origin.endsWith("/expo-router/build/views/ErrorBoundary.js") || origin.endsWith("/expo-router/build/views/Toast.js"))) {
      return { type: "sourceFile", filePath: sitemapStub }
    }
  }
  const resolved = context.resolveRequest(context, moduleName, platform)
  const filePath = resolved && resolved.filePath ? resolved.filePath.replaceAll("\\", "/") : ""
  if (platform === "web" && /react-native(-web)?\/.*\/(VirtualizedList|VirtualizedSectionList|FlatList|SectionList|FillRateHelper)(\/|$)/.test(filePath)) {
    return { type: "sourceFile", filePath: sitemapStub }
  }
  if (
    platform === "web"
    && (
      /\/exports\/Animated(?:\/index)?\.js$/.test(filePath)
      || /\/vendor\/react-native\/Animated\/Animated\.js$/.test(filePath)
    )
  ) {
    return { type: "sourceFile", filePath: animatedStub }
  }
  return resolved
}

module.exports = config
