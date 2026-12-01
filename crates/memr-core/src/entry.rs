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

/// Source given to a note that has none (hosted: `fromWho`).
pub const DEFAULT_NOTE_SOURCE: &str = "from-assistant";

impl NewEntry {
    pub fn is_event(&self) -> bool {
        self.kind == "event"
    }

    pub fn validate(&self) -> Result<Checked, ValidationError> {
        if let Some(i) = self.importance {
            if !(1..=10).contains(&i) {
                return Err(ValidationError::one(format!(
                    "importance must be 1 to 10, got {i}"
                )));
            }
        }
        let join = |parts: &[&str]| parts.join(" ");
        if !self.is_event() {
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
                &join(&[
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
            return Ok(Checked {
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
            });
        }
        // An event.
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
            &join(&[&self.title, &self.summary, &self.body, source]),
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

#[cfg(test)]
mod tests {
    use super::*;

    fn event() -> NewEntry {
        NewEntry {
            kind: "event".into(),
            title: "Moved to Denver".into(),
            start: Some("2019-08".into()),
            lane: Some("home".into()),
            confidence: Some("confirmed".into()),
            source: Some("from-kyle".into()),
            ..Default::default()
        }
    }

    #[test]
    fn event_ids_and_defaults_match_hosted() {
        let c = event().validate().unwrap();
        assert_eq!(c.id_base, "ev:2019-08-moved-to-denver");
        assert_eq!(
            (c.importance, c.type_.as_str(), c.status),
            (5, "home", DateStatus::NeedsDate)
        );
        assert_eq!(c.dates.sort_end.as_deref(), Some("2019-08-31")); // a point in time ends where it starts
        let mut undated = event();
        undated.start = None;
        assert_eq!(
            undated.validate().unwrap().id_base,
            "ev:undated-moved-to-denver"
        ); // undated events are allowed
    }

    #[test]
    fn event_rules_use_hosted_messages() {
        let mut e = event();
        e.lane = None;
        assert_eq!(
            e.validate().unwrap_err().0,
            vec!["title and lane are required for an event"]
        );
        let mut e = event();
        e.confidence = None;
        assert_eq!(
            e.validate().unwrap_err().0,
            vec!["source and confidence are required for an event"]
        );
        let mut e = event();
        e.start = Some("2020-06-01".into());
        e.end = Some("2020-05".into());
        e.summary = "mail me at a@b.co".into();
        let msgs = e.validate().unwrap_err().0;
        assert!(msgs.contains(&"contains an email address".to_string()));
        assert!(msgs.contains(&"end 2020-05 is before start 2020-06-01".to_string()));
    }

    #[test]
    fn rows_have_the_keys_hosted_sends_to_save_entry() {
        let e = event();
        let row = e.validate().unwrap().row("ev:2019-08-moved-to-denver", &e);
        assert_eq!(row["type"], "home");
        assert_eq!(row["lane"], "home");
        assert_eq!(
            (row["start_prec"].as_str(), row["sort_end"].as_str()),
            (Some("month"), Some("2019-08-31"))
        );
        assert_eq!(row["date_status"], "needs_date");
        assert!(row["end_date"].is_null());
        let n = NewEntry {
            kind: "person".into(),
            title: " Sam Lee ".into(),
            summary: "ignored for notes".into(),
            ..Default::default()
        };
        let row = n.validate().unwrap().row("person:sam-lee", &n);
        assert_eq!(
            (
                row["title"].as_str(),
                row["type"].as_str(),
                row["kind"].as_str()
            ),
            (Some("Sam Lee"), Some("person"), Some("note"))
        );
        assert!(
            row.get("summary").is_none()
                && row.get("start_date").is_none()
                && row.get("lane").is_none()
        );
        assert_eq!(row["source"], "from-assistant");
    }

    #[test]
    fn notes_default_like_hosted() {
        let n = NewEntry {
            kind: "person".into(),
            title: "Sam Lee".into(),
            ..Default::default()
        };
        let c = n.validate().unwrap();
        assert_eq!(
            (
                c.id_base.as_str(),
                c.importance,
                c.source.as_str(),
                c.unique_by_name
            ),
            ("person:sam-lee", 6, "from-assistant", true)
        );
        assert!(
            NewEntry {
                kind: "diary".into(),
                title: "x".into(),
                ..Default::default()
            }
            .validate()
            .is_err()
        );
        assert_eq!(
            NewEntry {
                kind: "todo".into(),
                title: " ".into(),
                ..Default::default()
            }
            .validate()
            .unwrap_err()
            .0,
            vec!["name is required"]
        );
    }
}
