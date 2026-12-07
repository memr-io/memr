use memr_core::date::DateStatus;
use memr_core::entry::*;

fn event() -> NewEntry {
    NewEntry {
        kind: "event".into(),
        title: "Moved to Denver".into(),
        start: Some("2019-08".into()),
        lane: Some("home".into()),
        confidence: Some("confirmed".into()),
        source: Some("from-sam".into()),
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
