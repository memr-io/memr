use super::*;
use serde_json::json;

#[test]
fn levels_parse_with_info_as_the_default() {
    assert_eq!(parse_level(""), Level::Info);
    assert_eq!(parse_level("nonsense"), Level::Info);
    assert_eq!(parse_level("WARN"), Level::Warn);
    assert_eq!(parse_level("error"), Level::Error);
    assert_eq!(parse_level("debug"), Level::Debug);
}

#[test]
fn outcomes_keep_only_the_kind_of_a_refusal() {
    let ok =
        json!({"jsonrpc": "2.0", "id": 1, "result": {"content": [{"type": "text", "text": "{}"}]}});
    assert_eq!(mcp_outcome(&ok), Outcome::Ok);
    let refused = json!({"result": {"isError": true, "content": [{"text": "not found: note:my-secret-diary"}]}});
    assert_eq!(mcp_outcome(&refused), Outcome::Refused("not found".into()));
    let long = json!({"result": {"isError": true, "content": [{"text": "x".repeat(200)}]}});
    assert_eq!(mcp_outcome(&long), Outcome::Refused("refused".into()));
    let internal = json!({"result": {"isError": true, "content": [{"text": "internal error"}]}});
    assert_eq!(
        mcp_outcome(&internal),
        Outcome::Error("internal error".into())
    );
    let unavailable = json!({"error": {"code": -32000, "message": "the database is unavailable: internal error"}});
    assert!(matches!(mcp_outcome(&unavailable), Outcome::Error(_)));
    let unknown = json!({"error": {"code": -32602, "message": "Tool secret-word not found"}});
    assert_eq!(
        mcp_outcome(&unknown),
        Outcome::Refused("unknown tool".into())
    );
}

#[test]
fn a_line_names_the_tool_never_the_arguments() {
    let req = json!({"method": "tools/call", "params": {"name": "search", "arguments": {"query": "private words"}}});
    let call = Call::for_mcp(&req, Some("0123456789abcdef"));
    call.phases
        .lock()
        .unwrap()
        .push(("db_acquire", Duration::from_millis(12)));
    let stats = PoolStats {
        size: 4,
        in_use: 1,
        idle: 2,
        waiting: 0,
    };
    let line = call.line(Duration::from_millis(2500), &Outcome::Ok, true, Some(stats));
    let start = format!(
        "mcp req={} tool=search session=01234567 ms=2500 ok SLOW",
        call.id
    );
    assert!(line.starts_with(&start), "{line}");
    assert!(
        line.ends_with("phases=db_acquire:12 pool=size:4,in_use:1,idle:2,waiting:0"),
        "{line}"
    );
    assert!(!line.contains("private"), "{line}");
}

#[test]
fn odd_characters_in_a_tool_name_are_dropped() {
    let req = json!({"method": "tools/call", "params": {"name": "a b\"\ncd"}});
    let call = Call::for_mcp(&req, None);
    assert_eq!(call.what, "tool=abcd");
}

#[tokio::test]
async fn phases_belong_to_the_call_running_them() {
    let call = Call::new("mcp", "tool=x".into());
    phase("outside", Duration::from_millis(1));
    let tag = run(call.clone(), async {
        timed("inner", async {}).await;
        tag()
    })
    .await;
    assert_eq!(tag, format!(" req={}", call.id));
    let p = call.phases();
    assert!(p.starts_with("inner:"), "{p}");
}
