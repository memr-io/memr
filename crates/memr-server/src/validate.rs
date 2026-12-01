//! Argument validation in the words hosted's MCP SDK (zod v4) uses, driven by the same JSON Schema the tool list advertises.
//! Hosted refuses a call before any tool code runs: `Input validation error: Invalid arguments for tool X: path: message`.
//! The schema is the one in `hosted-tools.json`; the few messages zod takes from a custom check (a date, a lane key, a
//! colour) are keyed by the pattern they belong to.

use serde_json::Value;

const UUID_RE: &str = "^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$";

/// Arguments that were renamed: the error for one names its replacement (hosted `RENAMED_ARGUMENTS`).
const RENAMED: &[(&str, &str)] = &[("group", "namespace")];

fn pattern_message(p: &str) -> String {
    match p {
        UUID_RE => "Invalid UUID".into(),
        r"^\d{4}(-\d{2}(-\d{2})?)?$" => "YYYY, YYYY-MM or YYYY-MM-DD".into(),
        "^[a-z][a-z0-9_-]{0,31}$" => "a lane key: lowercase letters, digits, - or _".into(),
        "^#[0-9a-fA-F]{6}$" => "#rrggbb".into(),
        other => format!("Invalid string: must match pattern /{other}/"),
    }
}

fn received(v: Option<&Value>) -> &'static str {
    match v {
        None => "undefined",
        Some(Value::Null) => "null",
        Some(Value::Bool(_)) => "boolean",
        Some(Value::Number(_)) => "number",
        Some(Value::String(_)) => "string",
        Some(Value::Array(_)) => "array",
        Some(Value::Object(_)) => "object",
    }
}

fn unknown_arguments(keys: &[&str]) -> String {
    let mut s = format!(
        "Unknown argument{}: {}. ",
        if keys.len() > 1 { "s" } else { "" },
        keys.iter()
            .map(|k| format!("`{k}`"))
            .collect::<Vec<_>>()
            .join(", ")
    );
    for k in keys {
        if let Some((_, to)) = RENAMED.iter().find(|(from, _)| from == k) {
            s.push_str(&format!("`{k}` was renamed to `{to}`; use that. "));
        }
    }
    s.push_str("Nothing was done.");
    s
}

type Issues = Vec<(String, String)>;

fn join_path(base: &str, seg: &str) -> String {
    if base.is_empty() {
        seg.to_string()
    } else {
        format!("{base}.{seg}")
    }
}

fn check(schema: &Value, v: Option<&Value>, path: &str, top: bool, out: &mut Issues) {
    // A union (zod `.nullable()` / `.optional()` / a real union).
    if let Some(any) = schema.get("anyOf").and_then(Value::as_array) {
        let is_null = |s: &Value| s.get("type").and_then(Value::as_str) == Some("null");
        if matches!(v, Some(Value::Null)) && any.iter().any(is_null) {
            return;
        }
        let rest: Vec<&Value> = any.iter().filter(|s| !is_null(s)).collect();
        if rest.len() == 1 {
            return check(rest[0], v, path, top, out);
        }
        for s in &rest {
            let mut tmp = vec![];
            check(s, v, path, top, &mut tmp);
            if tmp.is_empty() {
                return;
            }
        }
        out.push((path.into(), "Invalid input".into()));
        return;
    }
    let Some(val) = v else {
        // Missing: reported by the object that requires it.
        return;
    };
    let ty = schema.get("type").and_then(Value::as_str);
    let bad_type = |expected: &str, out: &mut Issues| {
        out.push((
            path.into(),
            format!(
                "Invalid input: expected {expected}, received {}",
                received(v)
            ),
        ));
    };
    match ty {
        Some("string") => {
            let Some(s) = val.as_str() else {
                return bad_type("string", out);
            };
            let n = s.chars().count() as u64;
            if let Some(min) = schema.get("minLength").and_then(Value::as_u64)
                && n < min
            {
                out.push((
                    path.into(),
                    format!("Too small: expected string to have >={min} characters"),
                ));
            }
            if let Some(max) = schema.get("maxLength").and_then(Value::as_u64)
                && n > max
            {
                out.push((
                    path.into(),
                    format!("Too big: expected string to have <={max} characters"),
                ));
            }
            if let Some(p) = schema.get("pattern").and_then(Value::as_str) {
                let ok = regex_ok(p, s);
                if !ok {
                    out.push((path.into(), pattern_message(p)));
                }
            }
            if let Some(e) = schema.get("enum").and_then(Value::as_array)
                && !e.iter().any(|x| x == val)
            {
                out.push((path.into(), enum_message(e)));
            }
        }
        Some("number") | Some("integer") => {
            let Some(n) = val.as_f64() else {
                return bad_type("number", out);
            };
            if ty == Some("integer") && n.fract() != 0.0 {
                return bad_type("int", out);
            }
            if let Some(min) = schema.get("minimum").and_then(Value::as_f64)
                && n < min
            {
                out.push((
                    path.into(),
                    format!("Too small: expected number to be >={}", num(min)),
                ));
            }
            if let Some(max) = schema.get("maximum").and_then(Value::as_f64)
                && n > max
            {
                out.push((
                    path.into(),
                    format!("Too big: expected number to be <={}", num(max)),
                ));
            }
        }
        Some("boolean") => {
            if !val.is_boolean() {
                bad_type("boolean", out);
            }
        }
        Some("null") => {
            if !val.is_null() {
                bad_type("null", out);
            }
        }
        Some("array") => {
            let Some(items) = val.as_array() else {
                return bad_type("array", out);
            };
            if let Some(min) = schema.get("minItems").and_then(Value::as_u64)
                && (items.len() as u64) < min
            {
                out.push((
                    path.into(),
                    format!("Too small: expected array to have >={min} items"),
                ));
            }
            if let Some(max) = schema.get("maxItems").and_then(Value::as_u64)
                && (items.len() as u64) > max
            {
                out.push((
                    path.into(),
                    format!("Too big: expected array to have <={max} items"),
                ));
            }
            if let Some(is) = schema.get("items") {
                for (i, x) in items.iter().enumerate() {
                    check(is, Some(x), &join_path(path, &i.to_string()), false, out);
                }
            }
        }
        Some("object") => {
            let Some(obj) = val.as_object() else {
                return bad_type("object", out);
            };
            let props = schema.get("properties").and_then(Value::as_object);
            let required: Vec<&str> = schema
                .get("required")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).collect())
                .unwrap_or_default();
            if let Some(props) = props {
                for (k, sub) in props {
                    let p = join_path(path, k);
                    match obj.get(k) {
                        Some(x) => check(sub, Some(x), &p, false, out),
                        None if required.contains(&k.as_str()) && sub.get("enum").is_some() => {
                            out.push((
                                p,
                                enum_message(sub["enum"].as_array().map_or(&[][..], Vec::as_slice)),
                            ));
                        }
                        None if required.contains(&k.as_str()) => {
                            // zod names the type the schema wanted
                            let want = match sub.get("type").and_then(Value::as_str) {
                                Some("integer") => "number",
                                Some(t) => t,
                                None => "input",
                            };
                            out.push((
                                p,
                                format!("Invalid input: expected {want}, received undefined"),
                            ));
                        }
                        None => {}
                    }
                }
            }
            match schema.get("additionalProperties") {
                Some(Value::Bool(false)) => {
                    let unknown: Vec<&str> = obj
                        .keys()
                        .map(String::as_str)
                        .filter(|k| props.is_none_or(|p| !p.contains_key(*k)))
                        .collect();
                    if !unknown.is_empty() {
                        let msg = if top {
                            unknown_arguments(&unknown)
                        } else if unknown.len() == 1 {
                            format!("Unrecognized key: \"{}\"", unknown[0])
                        } else {
                            format!(
                                "Unrecognized keys: {}",
                                unknown
                                    .iter()
                                    .map(|k| format!("\"{k}\""))
                                    .collect::<Vec<_>>()
                                    .join(", ")
                            )
                        };
                        out.push((path.into(), msg));
                    }
                }
                Some(sub) if sub.is_object() => {
                    for (k, x) in obj {
                        if props.is_none_or(|p| !p.contains_key(k)) {
                            check(sub, Some(x), &join_path(path, k), false, out);
                        }
                    }
                }
                _ => {}
            }
        }
        _ => {
            if let Some(e) = schema.get("enum").and_then(Value::as_array)
                && !e.iter().any(|x| x == val)
            {
                out.push((path.into(), enum_message(e)));
            }
        }
    }
}

fn num(f: f64) -> String {
    if f.fract() == 0.0 {
        format!("{}", f as i64)
    } else {
        f.to_string()
    }
}

fn enum_message(e: &[Value]) -> String {
    format!(
        "Invalid option: expected one of {}",
        e.iter()
            .map(|x| x.to_string())
            .collect::<Vec<_>>()
            .join("|")
    )
}

fn regex_ok(pattern: &str, s: &str) -> bool {
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};
    static CACHE: OnceLock<Mutex<HashMap<String, regex::Regex>>> = OnceLock::new();
    let mut c = CACHE.get_or_init(Default::default).lock().unwrap();
    // JavaScript's \d is ASCII only; Rust's is Unicode.
    let re = c.entry(pattern.to_string()).or_insert_with(|| {
        regex::Regex::new(&pattern.replace(r"\d", "[0-9]"))
            .expect("a valid pattern in the tool schema")
    });
    re.is_match(s)
}

/// What zod hands the tool after a successful parse: keys in the schema's order, defaults filled in.
fn normalize(schema: &Value, v: &Value) -> Value {
    if let Some(any) = schema.get("anyOf").and_then(Value::as_array) {
        let mut tmp = vec![];
        for s in any {
            tmp.clear();
            check(s, Some(v), "", false, &mut tmp);
            if tmp.is_empty() {
                return normalize(s, v);
            }
        }
        return v.clone();
    }
    match v {
        Value::Object(obj) => {
            let Some(props) = schema.get("properties").and_then(Value::as_object) else {
                return v.clone();
            };
            let mut out = serde_json::Map::new();
            for (k, sub) in props {
                match obj.get(k) {
                    Some(x) => {
                        out.insert(k.clone(), normalize(sub, x));
                    }
                    None => {
                        if let Some(d) = sub.get("default") {
                            out.insert(k.clone(), d.clone());
                        }
                    }
                }
            }
            for (k, x) in obj {
                if !out.contains_key(k) {
                    out.insert(k.clone(), x.clone());
                }
            }
            Value::Object(out)
        }
        Value::Array(a) => match schema.get("items") {
            Some(items) => Value::Array(a.iter().map(|x| normalize(items, x)).collect()),
            None => v.clone(),
        },
        _ => v.clone(),
    }
}

/// The arguments as the tool receives them if they satisfy the tool's input schema; otherwise hosted's error text.
pub fn arguments(tool: &str, schema: &Value, args: &Value) -> Result<Value, String> {
    let mut issues: Issues = vec![];
    check(schema, Some(args), "", true, &mut issues);
    if issues.is_empty() {
        return Ok(normalize(schema, args));
    }
    let body = issues
        .iter()
        .map(|(p, m)| {
            if p.is_empty() {
                m.clone()
            } else {
                format!("{p}: {m}")
            }
        })
        .collect::<Vec<_>>()
        .join(", ");
    Err(format!(
        "Input validation error: Invalid arguments for tool {tool}: {body}"
    ))
}
