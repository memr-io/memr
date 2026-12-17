//! A few words from an entry's text around what a search matched, so a hit shows why it was found: the first place any word
//! of the query appears, with some text before and after it, cut at word boundaries and never inside a `[[link]]`.

/// How much text to show before and after the first match, in characters (about two lines of a result).
const BEFORE: usize = 60;
const AFTER: usize = 140;

/// The text around the first word of `query` found in `body` (markdown, as stored), on one line, or "" when no word of
/// the query is in it (a match by meaning, or one in the title or summary only): the hit then shows its summary.
pub fn snippet(body: &str, query: &str) -> String {
    let words: Vec<Vec<char>> = query
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.chars().count() >= 2)
        .map(|w| w.chars().flat_map(char::to_lowercase).collect())
        .collect();
    if words.is_empty() {
        return String::new();
    }
    let text: Vec<char> = flatten(body).chars().collect();
    let lower: Vec<char> = text
        .iter()
        .map(|c| c.to_lowercase().next().unwrap_or(*c))
        .collect();
    let Some(at) = (0..lower.len()).find(|&i| words.iter().any(|w| lower[i..].starts_with(w)))
    else {
        return String::new();
    };
    let mut start = at.saturating_sub(BEFORE);
    let mut end = (at + AFTER).min(text.len());
    // out of a [[link]] the window cuts into: the reader sees the whole name or none of it
    if let Some(open) = last_open(&text[..start]) {
        start = open;
    }
    if let Some(close) = unclosed_to(&text, end) {
        end = close;
    }
    // to word boundaries, unless that would lose the match
    if start > 0 {
        while start < at && !text[start - 1].is_whitespace() {
            start += 1;
        }
    }
    if end < text.len() {
        while end > at && !text[end].is_whitespace() {
            end -= 1;
        }
    }
    let shown: String = text[start..end].iter().collect();
    let shown = shown.trim();
    format!(
        "{}{shown}{}",
        if start > 0 { "… " } else { "" },
        if end < text.len() { " …" } else { "" }
    )
}

/// The body on one line: markdown's line markers (headings, list items, quotes, check boxes, table pipes) dropped, and
/// any run of white space made a single space.
fn flatten(body: &str) -> String {
    let mut out = String::new();
    let mut fence = false;
    for line in body.lines() {
        let l = line.trim();
        if l.starts_with("```") {
            fence = !fence;
            continue;
        }
        if fence
            || l.is_empty()
            || l.chars()
                .all(|c| matches!(c, '-' | '|' | ':' | ' ' | '=' | '*' | '_'))
        {
            continue;
        }
        let mut l = l
            .trim_start_matches('#')
            .trim_start_matches('>')
            .trim_start();
        for m in [
            "- [ ] ", "- [x] ", "- [X] ", "* [ ] ", "* [x] ", "- ", "* ", "+ ",
        ] {
            if let Some(rest) = l.strip_prefix(m) {
                l = rest;
                break;
            }
        }
        let l = l.trim_matches('|').replace('|', " · ");
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(&l);
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Where a `[[` before `end` opens that has no `]]` after it (so `end` is inside a link), if any.
fn last_open(t: &[char]) -> Option<usize> {
    let s: String = t.iter().collect();
    let open = s.rfind("[[")?;
    if s[open..].contains("]]") {
        return None;
    }
    Some(s[..open].chars().count())
}

/// When `end` falls inside a `[[link]]`, the position just past its `]]`.
fn unclosed_to(t: &[char], end: usize) -> Option<usize> {
    let open = last_open(&t[..end])?;
    let rest: String = t[open..].iter().collect();
    rest.find("]]")
        .map(|i| open + rest[..i].chars().count() + 2)
}

#[cfg(test)]
mod tests {
    use super::snippet;

    #[test]
    fn shows_the_words_around_the_match() {
        let body = format!(
            "{} the boat sank near the harbour. {}",
            "word ".repeat(40),
            "more ".repeat(60)
        );
        let s = snippet(&body, "boat");
        assert!(s.starts_with("… ") && s.ends_with(" …"), "{s}");
        assert!(s.contains("the boat sank near the harbour."), "{s}");
        assert!(
            !s.contains("wor …") && !s.contains("… ord"),
            "cut at word boundaries: {s}"
        );
    }

    #[test]
    fn any_word_of_the_query_case_ignored() {
        assert_eq!(
            snippet("We sailed the Boat home.", "old BOAT"),
            "We sailed the Boat home."
        );
    }

    #[test]
    fn nothing_when_the_text_does_not_say_it() {
        assert_eq!(snippet("About something else.", "boat"), "");
        assert_eq!(snippet("", "boat"), "");
        assert_eq!(snippet("a boat", "?"), "");
    }

    #[test]
    fn markdown_lines_become_one_line() {
        let s = snippet(
            "# Trip\n\n- packed the **boat**\n- [ ] buy rope\n\n| a | b |\n|---|---|\n| x | y |",
            "boat",
        );
        assert_eq!(s, "Trip packed the **boat** buy rope a · b x · y");
    }

    #[test]
    fn never_cuts_a_link_in_half() {
        let body = format!(
            "[[Somebody With A Long Name]] {} boat {}",
            "x ".repeat(25),
            "y ".repeat(80)
        );
        let s = snippet(&body, "boat");
        assert!(!s.contains("Name]]") || s.contains("[[Somebody"), "{s}");
        let body = format!("boat {} [[Another Long Linked Name]] tail", "z ".repeat(66));
        let s = snippet(&body, "boat");
        assert!(!s.contains("[[") || s.contains("Name]]"), "{s}");
    }
}
