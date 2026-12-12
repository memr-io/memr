// app.json, with the web build's base path taken from MEMR_BASE_URL when it is set: memrd serves the app at /next (the
// default), a deployment can serve it elsewhere (memr.io: /app/next).
module.exports = ({ config }) => ({
  ...config,
  experiments: { ...config.experiments, baseUrl: process.env.MEMR_BASE_URL || config.experiments.baseUrl },
});
