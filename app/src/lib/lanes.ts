// The event lanes: the eight built-ins, the default until the namespace's own list (renamed, hidden or custom lanes) has loaded.

export interface LaneDef { key: string; label: string; color?: string | null; position: number; hidden: boolean; builtin: boolean }

const BUILTIN: [string, string][] = [
  ["life", "Life"], ["home", "Homes"], ["education", "School"], ["career", "Career"],
  ["relationship", "Relationships"], ["band", "Bands"], ["travel", "Travel"], ["other", "Other"],
];
export const DEFAULT_LANES: LaneDef[] = BUILTIN.map(([key, label], position) => ({ key, label, position, hidden: false, builtin: true }));
