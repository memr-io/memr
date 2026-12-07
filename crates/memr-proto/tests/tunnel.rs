use memr_proto::tunnel::*;

#[test]
fn frames_use_a_tag_and_round_trip() {
    let f = ClientFrame::Hello {
        proto: PROTO_VERSION,
        install: "i".into(),
        license: "l".into(),
    };
    let json = serde_json::to_string(&f).unwrap();
    assert_eq!(
        json,
        r#"{"t":"hello","proto":1,"install":"i","license":"l"}"#
    );
    assert_eq!(serde_json::from_str::<ClientFrame>(&json).unwrap(), f);

    let r = ServerFrame::Request {
        id: 7,
        body: serde_json::json!({"jsonrpc": "2.0", "method": "tools/list"}),
    };
    assert_eq!(
        serde_json::from_str::<ServerFrame>(&serde_json::to_string(&r).unwrap()).unwrap(),
        r
    );
}

#[test]
fn unknown_frames_are_errors_not_panics() {
    assert!(serde_json::from_str::<ServerFrame>(r#"{"t":"nope"}"#).is_err());
    assert!(serde_json::from_str::<ServerFrame>("[]").is_err());
}
