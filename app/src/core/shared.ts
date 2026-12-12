// The one doorway to memr/ui's DOM-free modules (types, the Api interface and memrd client, the host seam). They stay in ui/src
// until cutover so there is a single copy; at cutover they move into this folder and only this file's paths change.
export * from "../../../ui/src/api.js";
export { createApi } from "../../../ui/src/api.js";
export { configureHost, host, caps, ext, type Host, type Capabilities, type Extensions } from "../../../ui/src/host.js";
export { DEFAULT_LANES, type LaneDef } from "../../../ui/src/lanes.js";
