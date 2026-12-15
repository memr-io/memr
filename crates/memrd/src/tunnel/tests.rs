use super::*;
use memr_proto::license::{self, Claims};
use memr_proto::tunnel::ServerFrame;
use tokio::net::TcpListener;
use tokio_tungstenite::WebSocketStream;

#[test]
fn backoff_grows_stays_under_the_cap_and_resets() {
    let mut b = Backoff::new(Duration::from_secs(1), Duration::from_secs(60));
    let mut ceiling = Duration::from_secs(1);
    for _ in 0..12 {
        let w = b.next();
        assert!(w >= Duration::from_millis(500), "{w:?}");
        assert!(
            w <= ceiling.max(Duration::from_secs(1)),
            "{w:?} > {ceiling:?}"
        );
        ceiling = (ceiling * 2).min(Duration::from_secs(60));
    }
    assert!(b.next() <= Duration::from_secs(60));
    b.reset();
    assert!(b.next() <= Duration::from_secs(1));
}

#[test]
fn a_refusal_waits_longer_than_a_drop() {
    assert!(wait_after_bye("license_expired") > wait_after_bye("something_new"));
    assert!(wait_after_bye("superseded") >= Duration::from_secs(300));
}

#[test]
fn an_answer_too_big_for_a_frame_is_an_error_not_a_dropped_tunnel() {
    let ask = json!({"jsonrpc": "2.0", "id": 4, "method": "tools/call"});
    let small = json!({"jsonrpc": "2.0", "id": 4, "result": {"ok": true}});
    assert_eq!(fit(small.clone(), &ask), small);
    let huge = json!({"jsonrpc": "2.0", "id": 4, "result": "x".repeat(MAX_FRAME_BYTES)});
    let a = fit(huge, &ask);
    assert_eq!(a["id"], 4);
    assert!(a["error"]["message"].as_str().unwrap().contains("1 MiB"));
    assert!(serde_json::to_string(&a).unwrap().len() < MAX_FRAME_BYTES);
}

// ---- the client against a stand-in for the other end of the wire format --------------------------------------

type Peer = WebSocketStream<tokio::net::TcpStream>;

fn handle() -> McpHandle {
    // ping, initialize and notifications are answered without the database, so a URL that goes nowhere will do
    let services = memr_server::Services {
        auth: Box::new(crate::local::NoAuth::new(vec![])),
        tenancy: Box::new(crate::local::OwnerTenancy),
        entitlements: Box::new(crate::activation::Licensed {
            dir: std::env::temp_dir(),
            issuers: vec![],
            install: None,
        }),
        capabilities: serde_json::json!({}),
        pictures: None,
        embedder: None,
        extras: None,
    };
    memr_server::build(
        memr_server::Db::new("postgres://nobody@127.0.0.1:1/none"),
        services,
        memr_server::WebOptions::default(),
    )
    .1
}

struct Fixture {
    listener: TcpListener,
    issuer: SigningKey,
    install: SigningKey,
    dir: PathBuf,
}

async fn fixture() -> Fixture {
    let dir = std::env::temp_dir().join(format!("memrd-tunnel-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    Fixture {
        listener: TcpListener::bind("127.0.0.1:0").await.unwrap(),
        issuer: SigningKey::from_bytes(&[7; 32]),
        install: SigningKey::from_bytes(&[9; 32]),
        dir,
    }
}

impl Fixture {
    fn claims(&self, exp_in: i64) -> Claims {
        let now = crate::activation::now();
        Claims {
            sub: "acct_1".into(),
            install: "inst_1".into(),
            key: license::encode_key(&self.install.verifying_key()),
            plan: "personal".into(),
            users: 1,
            namespaces: 1,
            tunnel: true,
            iat: now,
            exp: now + exp_in,
        }
    }

    /// The client, in the background, against whatever accepts on this fixture's port.
    fn client(&self) -> tokio::task::JoinHandle<Result<Ended>> {
        let claims = self.claims(3600);
        let token = license::sign(&claims, &self.issuer);
        let cfg = Config {
            url: format!("ws://{}/", self.listener.local_addr().unwrap()),
            dir: self.dir.clone(),
            key: self.install.clone(),
            issuers: vec![self.issuer.verifying_key()],
        };
        let handle = handle();
        tokio::spawn(async move { session(&cfg, &token, &claims, &handle).await })
    }

    async fn accept(&self) -> Peer {
        let (tcp, _) = self.listener.accept().await.unwrap();
        tokio_tungstenite::accept_async(tcp).await.unwrap()
    }

    /// Takes the client through the handshake, checking what it sends: the hello names this install and carries a
    /// license that verifies, and the proof is a signature by the install's key over the challenge.
    async fn handshake(&self, ws: &mut Peer) {
        let Some(ClientFrame::Hello {
            proto,
            install,
            license: token,
        }) = recv(ws).await
        else {
            panic!("expected a hello");
        };
        assert_eq!(proto, PROTO_VERSION);
        assert_eq!(install, "inst_1");
        let claims = license::verify(&token, &self.issuer.verifying_key()).unwrap();
        assert_eq!(claims.install, "inst_1");
        send(
            ws,
            &ServerFrame::Challenge {
                nonce: "n-123".into(),
            },
        )
        .await;
        let Some(ClientFrame::Proof { sig }) = recv(ws).await else {
            panic!("expected a proof");
        };
        assert!(license::verify_challenge(
            "n-123",
            &sig,
            &self.install.verifying_key()
        ));
        send(ws, &ServerFrame::Ready { license: None }).await;
    }
}

async fn send(ws: &mut Peer, f: &ServerFrame) {
    ws.send(Message::text(serde_json::to_string(f).unwrap()))
        .await
        .unwrap();
}

async fn recv(ws: &mut Peer) -> Option<ClientFrame> {
    loop {
        let m = tokio::time::timeout(Duration::from_secs(5), ws.next())
            .await
            .expect("the client should have sent something")?
            .ok()?;
        if let Message::Text(t) = m {
            return serde_json::from_str(t.as_str()).ok();
        }
    }
}

async fn ended(client: tokio::task::JoinHandle<Result<Ended>>) -> Ended {
    tokio::time::timeout(Duration::from_secs(5), client)
        .await
        .expect("the client should have stopped")
        .unwrap()
        .unwrap()
}

#[tokio::test]
async fn the_client_proves_the_install_key_and_answers_requests_with_the_mcp_code() {
    let f = fixture().await;
    let client = f.client();
    let mut ws = f.accept().await;
    f.handshake(&mut ws).await;

    let ask = |id: u64, body: Value| ServerFrame::Request { id, body };
    send(
        &mut ws,
        &ask(7, json!({"jsonrpc": "2.0", "id": 5, "method": "ping"})),
    )
    .await;
    let Some(ClientFrame::Response { id, body }) = recv(&mut ws).await else {
        panic!("expected a response");
    };
    assert_eq!(
        (id, body),
        (7, json!({"jsonrpc": "2.0", "id": 5, "result": {}}))
    );

    // a notification has nothing to say: the response carries no body
    send(
        &mut ws,
        &ask(
            8,
            json!({"jsonrpc": "2.0", "method": "notifications/initialized"}),
        ),
    )
    .await;
    let Some(ClientFrame::Response { id, body }) = recv(&mut ws).await else {
        panic!("expected a response");
    };
    assert_eq!((id, body), (8, Value::Null));

    // several at once come back each under its own id
    for i in 10..20u64 {
        send(
            &mut ws,
            &ask(i, json!({"jsonrpc": "2.0", "id": i, "method": "ping"})),
        )
        .await;
    }
    let mut seen = Vec::new();
    for _ in 10..20 {
        let Some(ClientFrame::Response { id, body }) = recv(&mut ws).await else {
            panic!("expected a response");
        };
        assert_eq!(body["id"], id);
        seen.push(id);
    }
    seen.sort_unstable();
    assert_eq!(seen, (10..20).collect::<Vec<_>>());
    client.abort();
}

#[tokio::test]
async fn the_client_answers_a_ping_with_the_same_number() {
    let f = fixture().await;
    let client = f.client();
    let mut ws = f.accept().await;
    f.handshake(&mut ws).await;
    send(&mut ws, &ServerFrame::Ping { n: 41 }).await;
    assert_eq!(recv(&mut ws).await, Some(ClientFrame::Pong { n: 41 }));
    client.abort();
}

#[tokio::test]
async fn a_bye_ends_the_session_with_its_reason_in_the_handshake_and_after() {
    // in the middle of the handshake
    let f = fixture().await;
    let client = f.client();
    let mut ws = f.accept().await;
    assert!(matches!(
        recv(&mut ws).await,
        Some(ClientFrame::Hello { .. })
    ));
    send(
        &mut ws,
        &ServerFrame::Bye {
            reason: "license_expired".into(),
        },
    )
    .await;
    assert_eq!(ended(client).await, Ended::Bye("license_expired".into()));

    // once established
    let f = fixture().await;
    let client = f.client();
    let mut ws = f.accept().await;
    f.handshake(&mut ws).await;
    send(
        &mut ws,
        &ServerFrame::Bye {
            reason: "superseded".into(),
        },
    )
    .await;
    assert_eq!(ended(client).await, Ended::Bye("superseded".into()));
}

#[tokio::test]
async fn a_dropped_connection_is_a_drop_to_retry_not_a_refusal() {
    let f = fixture().await;
    let client = f.client();
    let mut ws = f.accept().await;
    f.handshake(&mut ws).await;
    drop(ws);
    // a connection that just goes away is either a clean end or a protocol error; neither is a refusal, and `run` backs
    // off and retries on both
    let result = tokio::time::timeout(Duration::from_secs(5), client)
        .await
        .expect("the client should have stopped")
        .unwrap();
    assert!(matches!(result, Ok(Ended::Dropped) | Err(_)), "{result:?}");
}

#[test]
fn only_a_valid_license_with_the_tunnel_connects() {
    let issuer = SigningKey::from_bytes(&[7; 32]);
    let install = SigningKey::from_bytes(&[9; 32]);
    let dir = std::env::temp_dir().join(format!("memrd-tunnel-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let cfg = Config {
        url: String::new(),
        dir: dir.clone(),
        key: install.clone(),
        issuers: vec![issuer.verifying_key()],
    };
    assert!(tunnel_license(&cfg).is_none(), "not activated");
    let now = crate::activation::now();
    let claims = |tunnel, exp| Claims {
        sub: "a".into(),
        install: "i".into(),
        key: license::encode_key(&install.verifying_key()),
        plan: "personal".into(),
        users: 1,
        namespaces: 1,
        tunnel,
        iat: now,
        exp,
    };
    let put = |c: &Claims| std::fs::write(dir.join("license"), license::sign(c, &issuer)).unwrap();
    put(&claims(false, now + 3600));
    assert!(tunnel_license(&cfg).is_none(), "no tunnel on the plan");
    put(&claims(true, now - 10));
    assert!(
        tunnel_license(&cfg).is_none(),
        "expired (grace is for the data, not the tunnel)"
    );
    put(&claims(true, now + 3600));
    assert!(tunnel_license(&cfg).is_some());
}
