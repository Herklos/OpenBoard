const { getDefaultConfig } = require("expo/metro-config")
const path = require("path")

const config = getDefaultConfig(__dirname)
const sitemapStub = path.join(__dirname, "src/metro-sitemap-stub.js")

config.resolver.resolveRequest = (context, moduleName, platform) => {
  const name = moduleName.replaceAll("\\", "/")
  if (
    name === "./Sitemap" || name === "./Unmatched"
    || name.endsWith("/views/Sitemap") || name.endsWith("/views/Sitemap.js")
    || name.endsWith("/views/Unmatched") || name.endsWith("/views/Unmatched.js")
  ) {
    return { type: "sourceFile", filePath: sitemapStub }
  }
  return context.resolveRequest(context, moduleName, platform)
}

module.exports = config
