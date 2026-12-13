// app.json, with the web build's base path taken from MEMR_BASE_URL when it is set: memrd serves the app at / (the
// default), a deployment can serve it elsewhere (memr.io: /app).
// A native build (the iOS simulator run in CI) takes its bundle id from MEMR_BUNDLE_ID: this app has no store id of its own,
// memr.io's phone app (built from these screens) has that.
const id = process.env.MEMR_BUNDLE_ID;
module.exports = ({ config }) => ({
  ...config,
  ...(id ? { ios: { ...config.ios, bundleIdentifier: id }, android: { ...config.android, package: id } } : {}),
  experiments: { ...config.experiments, baseUrl: process.env.MEMR_BASE_URL || config.experiments.baseUrl },
});
