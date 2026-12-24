import type { OverlayLane } from "../../core/shared";

export const byPosition = (a: OverlayLane, b: OverlayLane) => (a.position ?? 0) - (b.position ?? 0) || a.label.localeCompare(b.label);
/** An overlay lane by name, with where it is from unless that says the same. */
export const overlayName = (l: Pick<OverlayLane, "label" | "group">) => (l.group && l.group !== l.label ? `${l.label} (${l.group})` : l.label);
