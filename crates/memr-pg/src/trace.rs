//! Which request a log line belongs to. The service runs each call inside [`scope`] with a short id, and the data layer's
//! own log lines (an internal database error) carry it, so they can be matched with the service's line for the same call.

use std::future::Future;

tokio::task_local! {
    static REQUEST: String;
}

/// Run `f` as the request `id`: log lines written while it runs say ` req=<id>`.
pub async fn scope<F: Future>(id: String, f: F) -> F::Output {
    REQUEST.scope(id, f).await
}

/// ` req=<id>` inside [`scope`], otherwise nothing.
pub fn tag() -> String {
    REQUEST
        .try_with(|id| format!(" req={id}"))
        .unwrap_or_default()
}

/// An error and every cause under it, `: `-joined, leaving out a cause whose text the one above already shows.
pub fn chain(e: &dyn std::error::Error) -> String {
    let mut out = e.to_string();
    let mut next = e.source();
    while let Some(c) = next {
        let s = c.to_string();
        if !out.contains(&s) {
            out.push_str(": ");
            out.push_str(&s);
        }
        next = c.source();
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Debug)]
    struct E(&'static str, Option<Box<E>>);
    impl std::fmt::Display for E {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str(self.0)
        }
    }
    impl std::error::Error for E {
        fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
            self.1.as_deref().map(|e| e as _)
        }
    }

    #[test]
    fn chain_lists_causes_once() {
        let e = E(
            "outer",
            Some(Box::new(E("inner", Some(Box::new(E("outer", None)))))),
        );
        assert_eq!(chain(&e), "outer: inner");
    }

    #[tokio::test]
    async fn tag_only_inside_a_scope() {
        assert_eq!(tag(), "");
        assert_eq!(scope("ab12".into(), async { tag() }).await, " req=ab12");
    }
}
