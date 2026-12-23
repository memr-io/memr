// The web's timeline is drawn by its screen (app/timeline): the phone app's virtual list is PhoneFeed.native.tsx.
import type { EventSummary } from "../core/shared";
import type { ReactElement } from "react";

/** `past` oldest first, `upcoming` in the order it is shown. */
export type FeedProps = { past: EventSummary[]; upcoming: EventSummary[]; counts: Record<string, number>; oldestFirst: boolean; loading: boolean; error: unknown; onRetry: () => void };
export function PhoneFeed(_: FeedProps): ReactElement | null { return null; }
