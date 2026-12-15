// The shapes the app and its data client share (what an event or an entry looks like on the wire).
// Types only: nothing here runs.

export type Lane = string;
export type Confidence = "confirmed" | "inferred" | "unknown";
export type Visibility = "private" | "family" | "public";
export type DateStatus = "exact" | "needs_date" | "good_enough";
export type EntityKind = "person" | "place" | "org" | "memory" | "project" | "topic" | "goal" | "note" | "todo" | "scratch";
export type LinkRole = "place" | "person" | "org";
export type Precision = "year" | "month" | "day";

export interface Link {
  entity_id: string;
  role: LinkRole;
}

/** What callers send when creating or replacing an event. */
export interface EventInput {
  id: string;
  parent_id?: string | null;
  lane: string;
  level?: number;
  importance?: number;
  title: string;
  summary?: string;
  detail?: string;
  start?: string | number | null;
  end?: string | number | null;
  ongoing?: boolean;
  /** Hosted: an event in pieces, every piece in order; replaces start, end and ongoing. null goes back to a single span. */
  spans?: { start: string; end: string | null }[] | null;
  date_status?: DateStatus | null;
  confidence: string;
  source: string;
  visibility?: string;
  sensitive?: boolean;
  meta?: Record<string, unknown>;
  links?: Link[];
}

/** An event as stored, with everything derived. */
export interface EventRecord {
  id: string;
  parent_id: string | null;
  lane: string;
  level: 1 | 2 | 3;
  importance: number;
  title: string;
  summary: string;
  detail: string;
  start: string | null;
  start_precision: Precision | null;
  end: string | null;
  end_precision: Precision | null;
  ongoing: boolean;
  /** Hosted: the pieces of an event that happens in pieces (two or more), else absent. */
  spans?: { start: string; end: string | null }[];
  sort_start: string | null;
  sort_end: string | null;
  date_status: DateStatus;
  confidence: Confidence;
  source: string;
  visibility: Visibility;
  sensitive: boolean;
  meta: Record<string, unknown>;
  created: string;
  updated: string;
  links: Link[];
}

export interface EntityInput {
  id: string;
  kind: string;
  name: string;
  subkind?: string | null;
  /** 1 to 10, like an event's: how much this matters to the person. Nudges search ranking (default 6). */
  importance?: number;
  /** For a to-do: the ids of to-dos that must be done first. Omit to leave them as they are; [] clears them. */
  blocked_by?: string[];
  detail?: string;
  confidence?: string;
  source?: string;
  visibility?: string;
  sensitive?: boolean;
  meta?: Record<string, unknown>;
}

export interface EntityRecord {
  id: string;
  kind: EntityKind;
  name: string;
  subkind: string | null;
  importance: number;
  /** To-dos only: the ids of the to-dos that must be done first (finished ones no longer block). */
  blocked_by?: string[];
  /** To-dos only: the lane that puts it on the timeline, if any. */
  lane?: string;
  detail: string;
  confidence: Confidence;
  source: string;
  visibility: Visibility;
  sensitive: boolean;
  meta: Record<string, unknown>;
  created: string;
  updated: string;
}
