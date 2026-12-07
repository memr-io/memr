use ed25519_dalek::SigningKey;
use memr_proto::activation::*;

fn key(n: u8) -> SigningKey {
    SigningKey::from_bytes(&[n; 32])
}

#[test]
fn a_signed_request_verifies_for_its_purpose_only() {
    let k = key(1);
    let r = sign_request("renew", "inst-1", 1000, &k);
    assert!(verify_request("renew", &r, &k.verifying_key(), 1000));
    assert!(!verify_request("deactivate", &r, &k.verifying_key(), 1000));
    assert!(!verify_request("renew", &r, &key(2).verifying_key(), 1000));
}

#[test]
fn stale_or_future_requests_are_refused() {
    let k = key(1);
    let r = sign_request("renew", "inst-1", 1000, &k);
    assert!(verify_request(
        "renew",
        &r,
        &k.verifying_key(),
        1000 + MAX_SKEW_SECS
    ));
    assert!(!verify_request(
        "renew",
        &r,
        &k.verifying_key(),
        1000 + MAX_SKEW_SECS + 1
    ));
    assert!(!verify_request(
        "renew",
        &r,
        &k.verifying_key(),
        1000 - MAX_SKEW_SECS - 1
    ));
}

#[test]
fn another_install_id_does_not_verify() {
    let k = key(1);
    let mut r = sign_request("renew", "inst-1", 1000, &k);
    r.install = "inst-2".into();
    assert!(!verify_request("renew", &r, &k.verifying_key(), 1000));
}

#[test]
fn poll_responses_use_a_status_tag() {
    let j = serde_json::to_string(&PollResponse::Approved {
        license: "v1.x.y".into(),
    })
    .unwrap();
    assert_eq!(j, r#"{"status":"approved","license":"v1.x.y"}"#);
    assert_eq!(
        serde_json::from_str::<PollResponse>(r#"{"status":"pending"}"#).unwrap(),
        PollResponse::Pending
    );
}

/// The same constants the hosted side asserts (memr.io's supabase/functions/installs/core.test.ts): both sides sign with
/// deterministic Ed25519 and the same field order, so the bytes must be identical, and each accepts the other's.
#[test]
fn agrees_with_the_hosted_side() {
    use memr_proto::license::{self, Claims};
    let install_id = "11111111-1111-1111-1111-111111111111";
    let (issuer, install) = (key(9), key(1));
    assert_eq!(
        license::encode_key(&issuer.verifying_key()),
        "_RckOFqgx1tk-3jNYC-h2ZH96_drE8WO1wLqyDXp9hg"
    );
    assert_eq!(
        license::encode_key(&install.verifying_key()),
        "iojj3XQJ8ZX9UtstPLpdcspnCb8dlBIb83SIAbQPb1w"
    );
    let claims = Claims {
        sub: "user-1".into(),
        install: install_id.into(),
        key: license::encode_key(&install.verifying_key()),
        plan: "personal".into(),
        users: 1,
        namespaces: 1,
        tunnel: true,
        iat: 1_800_000_000,
        exp: 1_800_000_000 + license::DEFAULT_TTL_SECS,
    };
    let hosted_license = "v1.eyJzdWIiOiJ1c2VyLTEiLCJpbnN0YWxsIjoiMTExMTExMTEtMTExMS0xMTExLTExMTEtMTExMTExMTExMTExIiwia2V5IjoiaW9qajNYUUo4Wlg5VXRzdFBMcGRjc3BuQ2I4ZGxCSWI4M1NJQWJRUGIxdyIsInBsYW4iOiJwZXJzb25hbCIsInVzZXJzIjoxLCJuYW1lc3BhY2VzIjoxLCJ0dW5uZWwiOnRydWUsImlhdCI6MTgwMDAwMDAwMCwiZXhwIjoxODAwNjA0ODAwfQ.DocrN5Vqk-vWnn-34ZUAYuonv6Wev_SCosdgVdR80KB-EhmXLo885YBnBxH8jbgWQFwcDRDV4qa3pCqAC9BtAg";
    assert_eq!(license::sign(&claims, &issuer), hosted_license);
    assert_eq!(
        license::verify_for(
            hosted_license,
            &issuer.verifying_key(),
            &install.verifying_key()
        )
        .unwrap(),
        claims
    );
    let r = sign_request("renew", install_id, 1_800_000_000, &install);
    assert_eq!(
        r.sig,
        "GAIRC4BKvCbl6oSNnuJEzpiSkgWxwnIqluzVtoEuqtemyLdsxUnssmPcLZ6M7knp-LhedY-2eZA3tpYTmCdhDA"
    );
}
