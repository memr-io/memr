//! Extra information a deployment may add to an event: a few lines of text, and the credit those lines need, shown on
//! the event's card (`GET /api/events/{id}/extra`) and in the `get` tool's answer for the event (`extra`).
//!
//! The shared code adds nothing of its own: without an [`Extras`] in [`Services`](crate::Services) an event has no
//! extra information, and the card and the tool answer look as they always did.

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

/// The extra lines for one event and the credit they need. Shown as they are, lines first, then the credit.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Extra {
    pub lines: Vec<String>,
    pub credit: Vec<Credit>,
}

impl Extra {
    pub fn is_empty(&self) -> bool {
        self.lines.is_empty()
    }

    pub fn to_json(&self) -> Value {
        serde_json::to_value(self).unwrap_or(Value::Null)
    }
}

/// Supplies extra lines for an event.
#[async_trait]
pub trait Extras: Send + Sync {
    /// The extra lines for event `id` in `who`'s namespace, read as `who`. `locale` is the reader's (a BCP 47 tag such as
    /// `en-US`, when the caller has one) for numbers and units; `None` when there is no reader's locale (an assistant).
    /// None, or an empty [`Extra`], means nothing to add; so does a failure, which should not keep the event from showing.
    async fn event(&self, who: &Principal, id: &str, locale: Option<&str>) -> Option<Extra>;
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
        };
        assert_eq!(
            e.to_json(),
            serde_json::json!({"lines": ["a"], "credit": [{"text": "b"}]})
        );
    }
}
