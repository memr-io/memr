//! The one `entry` shape that events and notes share, and the rules for creating one.
//! The rules mirror the `add` tool in hosted `tools.ts` (messages included), not an invention of this crate.

use crate::date::{self, DateStatus, NormalizedDates};
use crate::kinds::{CONFIDENCES, LANES, LINKABLE_KINDS, NOTE_KINDS};
use crate::text::{common_problems, slug};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Event,
    Note,
}

impl Kind {
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Event => "event",
            Kind::Note => "note",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{}", .0.join("; "))]
pub struct ValidationError(pub Vec<String>);

impl ValidationError {
    fn one(msg: impl Into<String>) -> Self {
        ValidationError(vec![msg.into()])
    }
}

/// What a caller supplies, in the hosted tool's terms: `kind` is `event` or a note kind (person, place, org, memory,
/// project, topic, goal, note, todo, scratch); `title` is the event title or the note's name.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct NewEntry {
    pub kind: String,
    pub title: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub body: String,
    pub lane: Option<String>,
    pub confidence: Option<String>,
    pub source: Option<String>,
    pub importance: Option<i64>,
    pub start: Option<String>,
    pub end: Option<String>,
    #[serde(default)]
    pub ongoing: bool,
    pub parent_id: Option<String>,
    #[serde(default)]
    pub sensitive: bool,
    #[serde(default)]
    pub data: Value,
}

/// A request that passed every rule, with everything derived from it.
#[derive(Debug, Clone)]
pub struct Checked {
    pub kind: Kind,
    /// An event's lane, or a note's kind.
    pub type_: String,
    pub dates: NormalizedDates,
    pub status: DateStatus,
    /// The id before any uniqueness suffix: `ev:<slug of start and title>` or `<kind>:<slug of name>`.
    pub id_base: String,
    pub importance: i64,
    pub confidence: String,
    pub source: String,
    /// Only people, places and orgs are unique by name; the store refuses a second one.
    pub unique_by_name: bool,
}

impl Checked {
    /// The JSON row hosted's `add` tool hands to the `save_entry` SQL function (see `tools.ts`): same keys, same
    /// defaults, and a note carries no summary or dates. `id` is the final id (after any uniqueness suffix).
    pub fn row(&self, id: &str, new: &NewEntry) -> Value {
        let mut data = if new.data.is_null() {
            serde_json::json!({})
        } else {
            new.data.clone()
        };
        if let (true, Some(obj)) = (self.kind == Kind::Event, data.as_object_mut()) {
            obj.retain(|k, _| k == "spans"); // an event's data holds spans only
        }
        match self.kind {
            Kind::Note => serde_json::json!({
                "id": id, "kind": "note", "type": self.type_, "title": new.title.trim(), "body": new.body, "data": data,
                "importance": self.importance, "confidence": self.confidence, "source": self.source, "sensitive": new.sensitive,
                "date_status": "needs_date", "parent_id": new.parent_id,
            }),
            Kind::Event => serde_json::json!({
                "id": id, "kind": "event", "type": self.type_, "lane": self.type_, "title": new.title.trim(),
                "summary": new.summary, "body": new.body, "data": data, "importance": self.importance,
                "start_date": self.dates.start, "start_prec": self.dates.start_precision, "end_date": self.dates.end,
                "end_prec": self.dates.end_precision, "ongoing": self.dates.ongoing, "sort_start": self.dates.sort_start,
                "sort_end": self.dates.sort_end, "date_status": self.status, "parent_id": new.parent_id,
                "confidence": self.confidence, "source": self.source, "sensitive": new.sensitive,
            }),
        }
    }
}

/// The parts of an entry's text, as one string to check.
fn join_words(parts: &[&str]) -> String {
    parts.join(" ")
}

/// Source given to a note that has none (hosted: `fromWho`).
pub const DEFAULT_NOTE_SOURCE: &str = "from-assistant";

impl NewEntry {
    pub fn is_event(&self) -> bool {
        self.kind == "event"
    }

    pub fn validate(&self) -> Result<Checked, ValidationError> {
        // 0 is a journal entry: an event kept out of the way until it is asked for or made more important
        let lowest = i64::from(!self.is_event());
        if let Some(i) = self.importance
            && !(lowest..=10).contains(&i)
        {
            return Err(ValidationError::one(format!(
                "importance must be {lowest} to 10, got {i}"
            )));
        }
        if self.is_event() {
            self.validate_event()
        } else {
            self.validate_note()
        }
    }

    /// The rules for a note: a known kind, a name, clean text and a known confidence.
    fn validate_note(&self) -> Result<Checked, ValidationError> {
        if !NOTE_KINDS.contains(&self.kind.as_str()) {
            return Err(ValidationError::one(format!(
                "kind {:?} is not event or one of {}",
                self.kind,
                NOTE_KINDS.join(", ")
            )));
        }
        if self.title.trim().is_empty() {
            return Err(ValidationError::one("name is required"));
        }
        let source = self
            .source
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(DEFAULT_NOTE_SOURCE)
            .to_string();
        let problems = common_problems(
            Some(self.sensitive),
            None,
            &join_words(&[
                &self.title,
                &self.body,
                self.source.as_deref().unwrap_or(""),
            ]),
        );
        if !problems.is_empty() {
            return Err(ValidationError(problems));
        }
        let confidence = self
            .confidence
            .clone()
            .unwrap_or_else(|| "confirmed".into());
        if !CONFIDENCES.contains(&confidence.as_str()) {
            return Err(ValidationError::one(format!(
                "confidence must be one of {}",
                CONFIDENCES.join(", ")
            )));
        }
        Ok(Checked {
            kind: Kind::Note,
            type_: self.kind.clone(),
            dates: NormalizedDates {
                start: None,
                start_precision: None,
                end: None,
                end_precision: None,
                ongoing: false,
                sort_start: None,
                sort_end: None,
            },
            status: DateStatus::NeedsDate,
            id_base: format!("{}:{}", self.kind, slug(self.title.trim())),
            importance: self.importance.unwrap_or(6),
            confidence,
            source,
            unique_by_name: LINKABLE_KINDS.contains(&self.kind.as_str()),
        })
    }

    /// The rules for an event: title, lane, source and confidence, clean text and valid dates.
    fn validate_event(&self) -> Result<Checked, ValidationError> {
        let lane = self.lane.as_deref().unwrap_or("");
        if self.title.is_empty() || lane.is_empty() {
            return Err(ValidationError::one(
                "title and lane are required for an event",
            ));
        }
        let source = self.source.as_deref().unwrap_or("");
        if source.is_empty() || self.confidence.is_none() {
            return Err(ValidationError::one(
                "source and confidence are required for an event",
            ));
        }
        let mut problems = common_problems(
            Some(self.sensitive),
            None,
            &join_words(&[&self.title, &self.summary, &self.body, source]),
        );
        if !CONFIDENCES.contains(&self.confidence.as_deref().unwrap_or("")) {
            problems.push(format!(
                "confidence must be one of {}",
                CONFIDENCES.join(", ")
            ));
        }
        // Lanes are per namespace (custom lanes exist); the store checks them. Built-ins are listed in `kinds::LANES`.
        let _ = LANES;
        let opt = |s: &Option<String>| s.as_ref().map_or(Value::Null, |s| Value::String(s.clone()));
        let dates = date::normalize_dates(
            &opt(&self.start),
            &opt(&self.end),
            &Value::Bool(self.ongoing),
            &mut problems,
        );
        if !problems.is_empty() {
            return Err(ValidationError(problems));
        }
        let status = date::date_status(dates.start.as_deref(), dates.end.as_deref(), None);
        Ok(Checked {
            kind: Kind::Event,
            type_: lane.to_string(),
            status,
            id_base: format!(
                "ev:{}",
                slug(&format!(
                    "{} {}",
                    self.start.as_deref().unwrap_or("undated"),
                    self.title
                ))
            ),
            importance: self.importance.unwrap_or(5),
            confidence: self.confidence.clone().unwrap(),
            source: source.trim().to_string(),
            unique_by_name: false,
            dates,
        })
    }
}

/// A stored entry, as read back.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Entry {
    pub id: String,
    pub kind: Kind,
    #[serde(rename = "type")]
    pub type_: String,
    pub title: String,
    pub summary: String,
    pub body: String,
    pub data: Value,
    pub lane: Option<String>,
    pub importance: i64,
    pub start_date: Option<String>,
    pub start_prec: Option<String>,
    pub end_date: Option<String>,
    pub end_prec: Option<String>,
    pub ongoing: bool,
    pub sort_start: Option<String>,
    pub sort_end: Option<String>,
    pub date_status: String,
    pub parent_id: Option<String>,
    pub confidence: String,
    pub source: String,
    pub sensitive: bool,
    pub deleted: bool,
    pub created_at: i64,
    pub updated_at: i64,
}
