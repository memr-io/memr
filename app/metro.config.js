// The new app imports the DOM-free modules of ../ui/src where they are until cutover (one copy during the migration), so Metro
// watches that folder too and resolves its packages from this app's node_modules only.
const { getDefaultConfig } = require("expo/metro-config");
const path = require("node:path");

const config = getDefaultConfig(__dirname);
config.watchFolders = [path.resolve(__dirname, "../ui/src")];
config.resolver.nodeModulesPaths = [path.resolve(__dirname, "node_modules")];
config.resolver.disableHierarchicalLookup = true;

// ui/src writes relative imports the way TypeScript's ESM output wants them ("./api.js" for api.ts); Metro takes the name
// literally, so a relative ".js" that does not resolve is retried without the extension.
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName.startsWith(".") && moduleName.endsWith(".js")) {
    try { return context.resolveRequest(context, moduleName, platform); }
    catch { return context.resolveRequest(context, moduleName.slice(0, -3), platform); }
  }
  return context.resolveRequest(context, moduleName, platform);
};
module.exports = config;
