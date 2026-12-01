//! Constants shared with hosted (`core.ts`). Checked against the vectors' `constants` block.

pub const LANES: &[&str] = &[
    "home",
    "career",
    "education",
    "relationship",
    "band",
    "travel",
    "life",
    "other",
];
pub const LINKABLE_KINDS: &[&str] = &["person", "place", "org"];
pub const DURABLE_NOTE_KINDS: &[&str] = &["memory", "project", "topic", "goal", "note"];
pub const SHORT_LIVED_KINDS: &[&str] = &["todo", "scratch"];
pub const NOTE_KINDS: &[&str] = &[
    "person", "place", "org", "memory", "project", "topic", "goal", "note", "todo", "scratch",
];
pub const PROJECT_ROLES: &[&str] = &["rules", "decisions", "log", "scratch"];
pub const CONFIDENCES: &[&str] = &["confirmed", "inferred", "unknown"];
