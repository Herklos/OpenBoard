const { getDefaultConfig } = require("expo/metro-config")
const path = require("path")

const config = getDefaultConfig(__dirname)
const sitemapStub = path.join(__dirname, "src/metro-sitemap-stub.js")
const animatedStub = path.join(__dirname, "src/metro-animated-stub.js")
const rnStub = path.join(__dirname, "src/metro-rn-stub.js")
const scrollStub = path.join(__dirname, "src/metro-scroll-stub.js")
const screensStub = path.join(__dirname, "src/metro-screens-stub.js")
const stackClientStub = path.join(__dirname, "src/metro-stack-client-stub.js")

const WEB_UNUSED_EXPORTS = new Set([
  "./views/useSitemap",
  "./views/NavigationAwareActivity",
  "./views/Splash",
  "./layouts/Tabs",
  "./layouts/experimental-stack",
  "./react-navigation/native-stack",
  "./react-navigation/native-stack/views/headerAppearance",
  "./layouts/createBaseTabProps",
  "./layouts/createNativeStackProps",
  "./layouts/stack-utils/createBaseStackProps",
  "./LocaleProvider",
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
    if (name === "react-native-screens" || name.startsWith("react-native-screens/")) {
      return { type: "sourceFile", filePath: screensStub }
    }
  }
  const resolved = context.resolveRequest(context, moduleName, platform)
  const filePath = resolved && resolved.filePath ? resolved.filePath.replaceAll("\\", "/") : ""
  if (
    platform === "web"
    && (
      /expo-router\/build\/utils\/splash(?:\.js)?$/.test(filePath)
      || /expo-router\/build\/views\/Splash(?:\.js)?$/.test(filePath)
      || /expo-router\/build\/views\/NavigationAwareActivity(?:\.js)?$/.test(filePath)
      || /expo-router\/build\/layouts\/StackClient(?:\.js)?$/.test(filePath)
      || /expo-splash-screen/.test(filePath)
      || /expo-status-bar/.test(filePath)
      || /react-native-screens(\/|$)/.test(filePath)
    )
  ) {
    if (/expo-router\/build\/layouts\/StackClient(?:\.js)?$/.test(filePath)) {
      return { type: "sourceFile", filePath: stackClientStub }
    }
    if (/react-native-screens(\/|$)/.test(filePath)) {
      return { type: "sourceFile", filePath: screensStub }
    }
    return { type: "sourceFile", filePath: sitemapStub }
  }
  if (platform === "web" && /react-native-web\/.*\/exports\/ScrollView(\/|$)/.test(filePath)) {
    return { type: "sourceFile", filePath: scrollStub }
  }
  if (platform === "web" && /react-native(-web)?\/.*\/(VirtualizedList|VirtualizedSectionList|FlatList|SectionList|FillRateHelper|ActivityIndicator|ProgressBar|ProgressViewIOS|RefreshControl|DrawerLayoutAndroid|TouchableNativeFeedback|CheckBox|DatePickerIOS|MaskedViewIOS|PickerIOS|ProgressView|SegmentedControlIOS|SnapshotViewIOS|SwipeableListView|ToastAndroid|ToolbarAndroid|ViewPagerAndroid|InputAccessoryView|KeyboardAvoidingView|Modal|Switch|Picker|ImageBackground|AccessibilityInfo|PanResponder|StatusBar|Share|Vibration|Clipboard|LayoutAnimation|Easing|BackHandler|LogBox|YellowBox|InteractionManager|Alert)(\/|$)/.test(filePath)) {
    return { type: "sourceFile", filePath: rnStub }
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

config.transformer = config.transformer || {}
config.transformer.minifierConfig = {
  compress: {
    drop_console: ["log", "debug", "info", "trace", "warn"],
    passes: 3,
    pure_getters: true,
    unsafe: true,
    unsafe_comps: true,
    unsafe_math: true,
    hoist_funs: true,
  },
  mangle: { toplevel: true },
  output: { comments: false, ascii_only: true },
}
module.exports = config
