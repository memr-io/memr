// The one doorway to memr/ui's DOM-free modules (types, the Api interface and memrd client, the host seam). They stay in ui/src
// until cutover so there is a single copy; at cutover they move into this folder and only this file's paths change.
export * from "../../../ui/src/api.js";
export { createApi } from "../../../ui/src/api.js";
export { configureHost, host, caps, ext, type Host, type Capabilities, type Extensions } from "../../../ui/src/host.js";
export { DEFAULT_LANES, type LaneDef } from "../../../ui/src/lanes.js";
export * from "../../../ui/src/notes-data.js";
export { PAGE_KINDS, isPageKind, type TodoView, type Place } from "../../../ui/src/nav.js";
export { SHOWN_ROLES, lastLines, withoutRoles, type ProjectNode, type ShownRole } from "../../../ui/src/projects.js";
export { plain } from "../../../ui/src/plain.js";
export { describeDates, bounds, formatDigits } from "../../../ui/src/dates.js";
export * as mdops from "../../../ui/src/mdedit-ops.js";
export * from "../../../ui/src/editor-data.js";
