// The web's timeline is drawn by its screen (app/timeline): the phone app's virtual list is PhoneFeed.native.tsx.
import type { EventSummary } from "../core/shared";
import type { ReactElement } from "react";

/** `past` and `upcoming` in the order they are shown (core/feed.ts, feedOrder). */
export type FeedProps = { past: EventSummary[]; upcoming: EventSummary[]; counts: Record<string, number>; loading: boolean; error: unknown; onRetry: () => void };
export function PhoneFeed(_: FeedProps): ReactElement | null { return null; }
