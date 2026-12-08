use super::*;
use memr_proto::activation::verify_request;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};

fn k(n: u8) -> SigningKey {
    SigningKey::from_bytes(&[n; 32])
}

fn claims(install: &SigningKey, exp: i64) -> Claims {
    Claims {
        sub: "acct".into(),
        install: "inst-1".into(),
        key: license::encode_key(&install.verifying_key()),
        plan: "free".into(),
        users: 1,
        namespaces: 1,
        tunnel: false,
        iat: 0,
        exp,
    }
}

fn tmp(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("memrd-act-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

/// The (path, body) of each request the stub saw.
type Seen = Arc<Mutex<Vec<(String, String)>>>;

/// A one-thread stub of memr.io: answers each request from `answers` (path -> JSON), records the bodies.
fn stub(answers: Vec<(&'static str, u16, String)>) -> (String, Seen) {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", l.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let s2 = seen.clone();
    std::thread::spawn(move || {
        for stream in l.incoming() {
            let mut s = stream.unwrap();
            let mut buf = vec![0u8; 16384];
            let mut n = 0;
            let (head, body) = loop {
                n += s.read(&mut buf[n..]).unwrap();
                let text = String::from_utf8_lossy(&buf[..n]).to_string();
                if let Some(i) = text.find("\r\n\r\n") {
                    let len = text
                        .lines()
                        .find_map(|l| {
                            l.to_lowercase()
                                .strip_prefix("content-length: ")
                                .map(|v| v.trim().parse::<usize>().unwrap())
                        })
                        .unwrap_or(0);
                    if n >= i + 4 + len {
                        break (text[..i].to_string(), text[i + 4..i + 4 + len].to_string());
                    }
                }
            };
            let path = head.split_whitespace().nth(1).unwrap().to_string();
            s2.lock().unwrap().push((path.clone(), body));
            let (status, json) = answers
                .iter()
                .find(|(p, _, _)| *p == path)
                .map(|(_, c, j)| (*c, j.clone()))
                .unwrap_or((404, r#"{"error":"no such path"}"#.into()));
            let _ = write!(
                s,
                "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{json}",
                json.len()
            );
        }
    });
    (base, seen)
}

#[test]
fn the_compiled_in_issuer_keys_are_valid_and_distinct() {
    assert!(!ISSUER_KEYS.is_empty(), "a release that cannot activate");
    for (id, k) in ISSUER_KEYS {
        assert!(
            license::decode_key(k).is_some(),
            "issuer key {id} does not decode"
        );
    }
    let ids: std::collections::HashSet<_> = ISSUER_KEYS.iter().map(|(i, _)| i).collect();
    assert_eq!(ids.len(), ISSUER_KEYS.len(), "duplicate key ids");
}

#[test]
fn not_activated_is_free_and_writable() {
    let e = entitlement_for(None, 0);
    assert!(e.writes);
    assert_eq!(e.plan, "personal");
}

#[test]
fn a_lapsed_license_is_read_only_past_grace() {
    let c = claims(&k(1), 1000);
    assert!(entitlement_for(Some(&c), 1000).writes);
    assert!(entitlement_for(Some(&c), 1000 + license::GRACE_SECS).writes);
    assert!(!entitlement_for(Some(&c), 1000 + license::GRACE_SECS + 1).writes);
}

#[test]
fn a_license_for_another_install_or_issuer_is_refused() {
    let (issuer, install) = (k(9), k(1));
    let dir = tmp("refuse");
    let tok = license::sign(&claims(&install, 10), &issuer);
    // right everything
    accept(
        &dir,
        &[issuer.verifying_key()],
        &install.verifying_key(),
        &tok,
    )
    .unwrap();
    // another install's key
    assert!(accept(&dir, &[issuer.verifying_key()], &k(2).verifying_key(), &tok).is_err());
    // another issuer
    assert!(
        accept(
            &dir,
            &[k(8).verifying_key()],
            &install.verifying_key(),
            &tok
        )
        .is_err()
    );
    // no issuer keys compiled in: refuses rather than trusting anything
    assert!(accept(&dir, &[], &install.verifying_key(), &tok).is_err());
}

#[test]
fn rotation_accepts_either_key() {
    let (old, new, install) = (k(9), k(7), k(1));
    let issuers = [old.verifying_key(), new.verifying_key()];
    for signer in [&old, &new] {
        let tok = license::sign(&claims(&install, 10), signer);
        assert!(verify_any(&tok, &issuers, &install.verifying_key()).is_ok());
    }
}

#[test]
fn activation_saves_the_license_the_stub_issues() {
    let (issuer, install) = (k(9), k(1));
    let tok = license::sign(&claims(&install, now() + 7 * 86400), &issuer);
    let (base, seen) = stub(vec![
        (
            START_PATH,
            200,
            r#"{"device_code":"dc","user_code":"ABCD-1234","verification_url":"https://memr.io/activate?code=ABCD-1234","interval":1,"expires_in":600}"#.into(),
        ),
        (POLL_PATH, 200, format!(r#"{{"status":"approved","license":"{tok}"}}"#)),
    ]);
    let dir = tmp("activate");
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let c = rt
        .block_on(activate(
            &base,
            &dir,
            &install,
            vec![issuer.verifying_key()],
        ))
        .unwrap();
    assert_eq!(c.install, "inst-1");
    assert!(license_path(&dir).exists());
    // the public key went out, the private half never did
    let sent = seen
        .lock()
        .unwrap()
        .iter()
        .map(|(_, b)| b.clone())
        .collect::<Vec<_>>()
        .join("\n");
    assert!(sent.contains(&license::encode_key(&install.verifying_key())));
    assert!(!sent.contains(&base64_of(&install.to_bytes())));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let m = std::fs::metadata(license_path(&dir))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(m & 0o777, 0o600);
    }
}

fn base64_of(b: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b)
}

#[test]
fn a_denied_or_limited_activation_says_so() {
    let install = k(1);
    let (base, _) = stub(vec![
        (START_PATH, 200, r#"{"device_code":"dc","user_code":"X","verification_url":"u","interval":1,"expires_in":600}"#.into()),
        (POLL_PATH, 200, r#"{"status":"install_limit","message":"this account already has an active install: deactivate it first"}"#.into()),
    ]);
    let dir = tmp("limit");
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let e = rt
        .block_on(activate(&base, &dir, &install, vec![k(9).verifying_key()]))
        .unwrap_err();
    assert!(
        e.to_string().contains("already has an active install"),
        "{e}"
    );
    assert!(!license_path(&dir).exists());
}

#[test]
fn renewal_happens_only_when_due_and_sends_a_valid_signature() {
    let (issuer, install) = (k(9), k(1));
    let issuers = [issuer.verifying_key()];
    let dir = tmp("renew");
    let t = 1_000_000;
    // a license with 5 days left: not due
    let old = license::sign(&claims(&install, t + 5 * 86400), &issuer);
    accept(&dir, &issuers, &install.verifying_key(), &old).unwrap();
    let newer = license::sign(&claims(&install, t + 12 * 86400), &issuer);
    let (base, seen) = stub(vec![(
        RENEW_PATH,
        200,
        format!(r#"{{"status":"renewed","license":"{newer}"}}"#),
    )]);
    assert_eq!(
        renew_if_due(&base, &dir, &install, &issuers, t).unwrap(),
        None
    );
    assert!(seen.lock().unwrap().is_empty());
    // 2 days left: due
    let r = renew_if_due(&base, &dir, &install, &issuers, t + 3 * 86400).unwrap();
    assert_eq!(r, Some(true));
    let body = seen.lock().unwrap()[0].1.clone();
    let req: SignedRequest = serde_json::from_str(&body).unwrap();
    assert!(verify_request(
        "renew",
        &req,
        &install.verifying_key(),
        now()
    ));
    let c = current(&dir, &issuers, &install.verifying_key())
        .unwrap()
        .unwrap();
    assert_eq!(c.exp, t + 12 * 86400);
}

#[test]
fn a_revoked_install_keeps_its_license_until_it_runs_out() {
    let (issuer, install) = (k(9), k(1));
    let issuers = [issuer.verifying_key()];
    let dir = tmp("revoked");
    let tok = license::sign(&claims(&install, 100), &issuer);
    accept(&dir, &issuers, &install.verifying_key(), &tok).unwrap();
    let (base, _) = stub(vec![(RENEW_PATH, 200, r#"{"status":"revoked"}"#.into())]);
    assert_eq!(
        renew_if_due(&base, &dir, &install, &issuers, 100).unwrap(),
        Some(false)
    );
    assert!(license_path(&dir).exists());
}

#[test]
fn deactivate_tells_memr_io_then_forgets() {
    let (issuer, install) = (k(9), k(1));
    let issuers = [issuer.verifying_key()];
    let dir = tmp("deact");
    let tok = license::sign(&claims(&install, now() + 86400), &issuer);
    accept(&dir, &issuers, &install.verifying_key(), &tok).unwrap();
    // unreachable server: the license stays, and the error says why
    assert!(deactivate("http://127.0.0.1:1", &dir, &install, &issuers, false).is_err());
    assert!(license_path(&dir).exists());
    let (base, seen) = stub(vec![(DEACTIVATE_PATH, 200, "{}".into())]);
    deactivate(&base, &dir, &install, &issuers, false).unwrap();
    assert!(!license_path(&dir).exists());
    let req: SignedRequest = serde_json::from_str(&seen.lock().unwrap()[0].1).unwrap();
    assert!(verify_request(
        "deactivate",
        &req,
        &install.verifying_key(),
        now()
    ));
}

#[test]
fn settings_connect_flow_shows_a_code_then_the_license() {
    use memr_server::Connection;
    let (issuer, install) = (k(9), k(1));
    let tok = license::sign(&claims(&install, now() + 7 * 86400), &issuer);
    let (base, _) = stub(vec![
        (
            START_PATH,
            200,
            r#"{"device_code":"dc","user_code":"ABCD-1234","verification_url":"https://memr.io/activate?code=ABCD-1234","interval":1,"expires_in":600}"#.into(),
        ),
        (POLL_PATH, 200, format!(r#"{{"status":"approved","license":"{tok}"}}"#)),
        (DEACTIVATE_PATH, 200, "{}".into()),
    ]);
    let dir = tmp("manager");
    let m = Manager::new(
        base,
        dir.clone(),
        install.clone(),
        vec![issuer.verifying_key()],
    );
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    rt.block_on(async {
        assert_eq!(m.status().await["state"], "none");
        let v = m.start().await.unwrap();
        assert_eq!(v["pending"]["user_code"], "ABCD-1234");
        assert_eq!(
            v["pending"]["url"],
            "https://memr.io/activate?code=ABCD-1234"
        );
        // starting again while a code is live hands back the same one
        assert_eq!(
            m.start().await.unwrap()["pending"]["user_code"],
            "ABCD-1234"
        );
        for _ in 0..30 {
            if m.status().await["state"] == "active" {
                break;
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        let st = m.status().await;
        assert_eq!(st["state"], "active");
        assert_eq!(st["pending"], serde_json::Value::Null);
        assert_eq!(st["plan"], "free");
        m.deactivate(false).await.unwrap();
        assert_eq!(m.status().await["state"], "none");
    });
}

#[test]
fn settings_connect_reports_a_denial_and_a_missing_issuer_key() {
    use memr_server::Connection;
    let (issuer, install) = (k(9), k(1));
    let (base, _) = stub(vec![
        (START_PATH, 200, r#"{"device_code":"dc","user_code":"WXYZ-9999","verification_url":"u","interval":1,"expires_in":600}"#.into()),
        (POLL_PATH, 200, r#"{"status":"denied"}"#.into()),
    ]);
    let m = Manager::new(
        base.clone(),
        tmp("denied"),
        install.clone(),
        vec![issuer.verifying_key()],
    );
    let none = Manager::new(base, tmp("nokey"), install, vec![]);
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    rt.block_on(async {
        m.start().await.unwrap();
        for _ in 0..30 {
            if m.status().await["pending"].is_null() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        let st = m.status().await;
        assert_eq!(st["state"], "none");
        assert!(st["error"].as_str().unwrap().contains("denied"), "{st}");
        assert_eq!(none.status().await["available"], false);
        assert!(none.start().await.is_err());
    });
}
