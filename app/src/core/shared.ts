// The one doorway to the app's plain TypeScript modules in ../lib (types, the Api interface and memrd client, the host seam), which
// memr.io's hosted client builds on too.
export * from "../lib/api.js";
export { createApi } from "../lib/api.js";
export { configureHost, host, caps, ext, type Host, type Capabilities, type Extensions, type NamespaceSwitch, type Overlays, type OverlayLane, type OverlayEvent } from "../lib/host.js";
export { DEFAULT_LANES, type LaneDef } from "../lib/lanes.js";
export * from "../lib/notes-data.js";
export { PAGE_KINDS, isPageKind, type TodoView, type Place } from "../lib/nav.js";
export { SHOWN_ROLES, lastLines, localStamps, notesOfType, pathTo, withoutRoles, type ProjectNode, type ShownRole } from "../lib/projects.js";
export { plain } from "../lib/plain.js";
export { describeDates, bounds, formatDigits } from "../lib/dates.js";
export * as mdops from "../lib/mdedit-ops.js";
export * from "../lib/editor-data.js";
export {
  about, checkNow, connectToken, describeUpdates, ENABLE_UPDATER, MANUAL_COMMANDS, manualImagesCommand, refreshComposeCommand, setAutoUpgrade, updatesView, upgradeNow, upgradeSteps,
  type UpdatesView, type UpgradeStage,
} from "../lib/about.js";
export { connectionView, describeConnection, disconnect, startConnecting, type ConnectionView } from "../lib/memrio.js";
export { BUNDLE_URL, describeImport, exportAll, exportFileName, importerFor, saveFile, saveUrl, type ImportReport } from "../lib/export.js";
export { describeUsage, hasUsageReport, suggestionGroups, type UsageReport } from "../lib/usage.js";
export { displayName, MAX_NAME, setInstallName } from "../lib/install-name.js";
export { branchAt, layoutLines, lineKey, type LaneSpan, type Line, type Placed } from "../lib/graph-layout.js";
export { PICTURE_MAX_BYTES, PICTURE_MAX_SIDE, PICTURE_MIMES, pictureOf, preparePicture } from "../lib/picture.js";
