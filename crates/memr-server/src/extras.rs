//! Extra information a deployment may add to an event or to another entry: a few lines of text, and the credit those
//! lines need, shown on the event's card (`GET /api/events/{id}/extra`), on the entry's page
//! (`GET /api/entities/{id}/extra`) and in the `get` tool's answer (`extra`).
//!
//! An entry's page may also offer a few extra actions the deployment carries out (`POST /api/entities/{id}/extra`,
//! `{action, value}`): each is a button, and one that asks for text has a field beside it. The answer is the entry's
//! extra information as it is after the action, which may offer new actions (a choice among several, say). Actions are
//! for people on the page only: the `get` tool shows the lines and the credit.
//!
//! The shared code adds nothing of its own: without an [`Extras`] in [`Services`](crate::Services) nothing has extra
//! information or actions, and every card, page and tool answer looks as it always did.

use crate::Principal;
use async_trait::async_trait;
use serde::Serialize;
use serde_json::Value;

/// A credit line for extra information, with a link when it has one.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Credit {
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

/// An action an entry's page offers: a button labelled `label` that sends `id` (and `value`) back to the deployment.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Action {
    /// What to send back as `action`.
    pub id: String,
    /// The button's text.
    pub label: String,
    /// When set, the action asks for text: a field with this placeholder sits beside the button, and what is typed is
    /// sent as `value`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input: Option<String>,
    /// A fixed `value` to send (for an action without `input`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    /// For an action with `input`: the field (as [`Extras::suggest`] knows it) to ask for suggestions as the person
    /// types. Picking one sends this action with the suggestion's value; typing and sending still works.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub suggest: Option<String>,
}

/// Something a field could mean, offered as the person types: `label` is shown, `value` is what picking it sends.
///
/// In a field that links an entry (the event editor's people, places and orgs), a suggestion may also be one of the
/// person's own entries (`entry`: picking it links that one), or something to add (`act`: picking it adds a new entry
/// named `label` and then carries out that entry action on it with `value`, so the new entry starts out filled in).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Suggestion {
    pub label: String,
    pub value: String,
    /// The id of the person's own entry this suggestion is.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entry: Option<String>,
    /// An [`Action::id`] to carry out, with `value`, on the entry added from this suggestion.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub act: Option<String>,
}

/// The most suggestions a field shows.
pub const MAX_SUGGESTIONS: usize = 8;

/// The extra lines for one event or entry and the credit they need, and for an entry's page the actions it offers and a
/// note on the last one (what it did, or why it could not). Shown as they are: lines, note, actions, then the credit.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Extra {
    pub lines: Vec<String>,
    pub credit: Vec<Credit>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub actions: Vec<Action>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

impl Extra {
    /// Nothing to show: no lines, no actions and no note.
    pub fn is_empty(&self) -> bool {
        self.lines.is_empty() && self.actions.is_empty() && self.note.is_none()
    }

    pub fn to_json(&self) -> Value {
        serde_json::to_value(self).unwrap_or(Value::Null)
    }

    /// What an assistant sees (the `get` tool): the lines and their credit, without the page's actions.
    pub fn shown(&self) -> Option<Value> {
        (!self.lines.is_empty())
            .then(|| serde_json::json!({ "lines": self.lines, "credit": self.credit }))
    }
}

/// Supplies extra lines for events and entries, and carries out an entry's extra actions. Every method has a default
/// that adds nothing, so a deployment implements only what it fills.
#[async_trait]
pub trait Extras: Send + Sync {
    /// The extra lines for event `id` in `who`'s namespace, read as `who`. `locale` is the reader's (a BCP 47 tag such as
    /// `en-US`, when the caller has one) for numbers and units; `None` when there is no reader's locale (an assistant).
    /// None, or an empty [`Extra`], means nothing to add; so does a failure, which should not keep the event from showing.
    async fn event(&self, _who: &Principal, _id: &str, _locale: Option<&str>) -> Option<Extra> {
        None
    }

    /// The extra lines and actions for entry `id` (a person, place, org or note; not an event) in `who`'s namespace,
    /// read as `who`; `locale` as for [`Extras::event`]. None or an empty [`Extra`] adds nothing.
    async fn entry(&self, _who: &Principal, _id: &str, _locale: Option<&str>) -> Option<Extra> {
        None
    }

    /// Carry out `action` (an [`Action::id`] the entry's page offered) on entry `id` as `who`, with the `value` typed
    /// or fixed. Answers the entry's extra information after it (with a `note` to say what happened), or `Err` with a
    /// message for the person when the action cannot be done.
    async fn act(
        &self,
        _who: &Principal,
        _id: &str,
        _action: &str,
        _value: Option<&str>,
        _locale: Option<&str>,
    ) -> Result<Extra, String> {
        Err("There is nothing to do here.".into())
    }

    /// Suggestions for what `who` has typed so far (`typed`, trimmed, never empty) in `field` (a name the deployment
    /// gave out, such as an [`Action::suggest`]), best first. None for a field it does not know, or on a failure: the
    /// field then works as a plain text field.
    async fn suggest(
        &self,
        _who: &Principal,
        _field: &str,
        _typed: &str,
        _locale: Option<&str>,
    ) -> Vec<Suggestion> {
        Vec::new()
    }

    /// The credit the suggestions for `field` need, shown under them whenever there are some.
    fn suggest_credit(&self, _field: &str) -> Vec<Credit> {
        Vec::new()
    }
}

/// Suggestions for `field` from `extras`, at most [`MAX_SUGGESTIONS`], and the credit they need (both empty when the
/// deployment has no [`Extras`] or no suggestions).
pub async fn suggest(
    extras: Option<&dyn Extras>,
    who: &Principal,
    field: &str,
    typed: &str,
    locale: Option<&str>,
) -> (Vec<Suggestion>, Vec<Credit>) {
    let Some(x) = extras else {
        return (Vec::new(), Vec::new());
    };
    let mut s = x.suggest(who, field, typed, locale).await;
    s.truncate(MAX_SUGGESTIONS);
    let credit = if s.is_empty() {
        Vec::new()
    } else {
        x.suggest_credit(field)
    };
    (s, credit)
}

/// The extra lines for an event from `extras`, if any (none when the deployment has no [`Extras`] or adds nothing).
pub async fn event(
    extras: Option<&dyn Extras>,
    who: &Principal,
    id: &str,
    locale: Option<&str>,
) -> Option<Extra> {
    extras?
        .event(who, id, locale)
        .await
        .filter(|e| !e.is_empty())
}

/// The extra lines and actions for an entry from `extras`, if any.
pub async fn entry(
    extras: Option<&dyn Extras>,
    who: &Principal,
    id: &str,
    locale: Option<&str>,
) -> Option<Extra> {
    extras?
        .entry(who, id, locale)
        .await
        .filter(|e| !e.is_empty())
}

/// A locale as a caller sent it, kept only when it looks like a language tag (letters, digits and hyphens, short).
pub fn clean_locale(raw: Option<&str>) -> Option<&str> {
    let l = raw?.trim();
    (!l.is_empty()
        && l.len() <= 64
        && l.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
    .then_some(l)
}

/// The first language of an `Accept-Language` header (`en-US,en;q=0.9` is `en-US`).
pub fn from_accept_language(header: Option<&str>) -> Option<&str> {
    clean_locale(header?.split(',').next()?.split(';').next())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locales() {
        assert_eq!(clean_locale(Some(" en-US ")), Some("en-US"));
        assert_eq!(
            clean_locale(Some("de-DE-u-mu-celsius")),
            Some("de-DE-u-mu-celsius")
        );
        assert_eq!(clean_locale(Some("")), None);
        assert_eq!(clean_locale(Some("en US")), None);
        assert_eq!(clean_locale(Some("<x>")), None);
        assert_eq!(clean_locale(None), None);
        assert_eq!(from_accept_language(Some("en-US,en;q=0.9")), Some("en-US"));
        assert_eq!(from_accept_language(Some("fr;q=0.8")), Some("fr"));
        assert_eq!(from_accept_language(Some("*")), None);
        assert_eq!(from_accept_language(None), None);
    }

    #[test]
    fn empty_extra_is_nothing() {
        assert!(Extra::default().is_empty());
        let e = Extra {
            lines: vec!["a".into()],
            credit: vec![Credit {
                text: "b".into(),
                url: None,
            }],
            ..Extra::default()
        };
        assert_eq!(
            e.to_json(),
            serde_json::json!({"lines": ["a"], "credit": [{"text": "b"}]})
        );
        assert_eq!(e.shown(), Some(e.to_json()));
        let acting = Extra {
            actions: vec![Action {
                id: "x".into(),
                label: "Do".into(),
                input: Some("what".into()),
                value: None,
                suggest: Some("names".into()),
            }],
            note: Some("done".into()),
            ..e.clone()
        };
        assert!(!acting.is_empty());
        assert_eq!(
            acting.to_json(),
            serde_json::json!({"lines": ["a"], "credit": [{"text": "b"}], "actions": [{"id": "x", "label": "Do", "input": "what", "suggest": "names"}], "note": "done"})
        );
        assert_eq!(acting.shown(), e.shown(), "an assistant sees no actions");
        let only_actions = Extra {
            actions: acting.actions.clone(),
            ..Extra::default()
        };
        assert!(!only_actions.is_empty());
        assert_eq!(only_actions.shown(), None);
    }
}
