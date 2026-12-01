//! Types, dates and validation for the memr life database. No I/O.
//!
//! **This crate is a port, and parity with hosted is a tested contract, not a hope.** The functions here mirror
//! `supabase/functions/mcp/core.ts` (and the event/note rules in `tools.ts`), quirks included. They are checked
//! against golden vectors generated from the real hosted code (recorded as `tests/vectors/core.json`,
//! replayed by `tests/parity.rs`). Do not "fix" a behavior here without changing hosted first: hosted is the reference.

pub mod date;
pub mod entry;
pub mod kinds;
pub mod spans;
pub mod text;

pub use date::{DateError, DateStatus, NormalizedDates, Precision};
pub use entry::{Checked, Entry, Kind, NewEntry, ValidationError};
pub use kinds::{LANES, LINKABLE_KINDS, NOTE_KINDS, PROJECT_ROLES};
