// Packages resolve from this app's node_modules only.
const { getDefaultConfig } = require("expo/metro-config");
const path = require("node:path");

const config = getDefaultConfig(__dirname);
config.watchFolders = [];
// A deployment's own Settings tabs (src/host/tabs.ts): MEMR_HOST_TABS names its module, which Metro then watches too.
const HOST_TABS = process.env.MEMR_HOST_TABS ? path.resolve(process.env.MEMR_HOST_TABS) : null;
if (HOST_TABS) config.watchFolders.push(path.dirname(HOST_TABS));
config.resolver.nodeModulesPaths = [path.resolve(__dirname, "node_modules")];
config.resolver.disableHierarchicalLookup = true;

// src/lib writes relative imports the way TypeScript's ESM output wants them (memr.io compiles them too) ("./api.js" for api.ts); Metro takes the name
// literally, so a relative ".js" that does not resolve is retried without the extension.
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === "@memr/host-tabs") return { type: "sourceFile", filePath: HOST_TABS ?? require.resolve("./src/host/tabs.ts") };
  if (moduleName.startsWith("@memr/app/")) return context.resolveRequest(context, path.resolve(__dirname, "src", moduleName.slice(10)), platform);
  if (moduleName.startsWith(".") && moduleName.endsWith(".js")) {
    try { return context.resolveRequest(context, moduleName, platform); }
    catch { return context.resolveRequest(context, moduleName.slice(0, -3), platform); }
  }
  return context.resolveRequest(context, moduleName, platform);
};
module.exports = config;
