// The page kinds and list views the app's lists are built from (notes-data.ts and the screens).

/** Which list of to-dos is shown: open ones, the plan (ready, blocked, by date), finished ones, or a page's tree. */
export type TodoView = "open" | "plan" | "done" | "tree";
/** The two places the lists live: the to-dos, and the pages. */
export type Place = "todos" | "pages";

/** The kinds a page can be. A to-do is a page with a checkbox; these are the rest, in the order the add menu offers them. */
export const PAGE_KINDS = ["project", "note", "memory", "topic", "goal"] as const;
/** Whether a note kind opens as a page (to-dos, people, places and orgs open on their own entry screen). */
export const isPageKind = (kind: string): boolean => (PAGE_KINDS as readonly string[]).includes(kind) || kind === "scratch";
