use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use ed25519_dalek::SigningKey;
use memr_proto::license::*;

fn keys() -> (SigningKey, SigningKey) {
    (
        SigningKey::from_bytes(&[7; 32]),
        SigningKey::from_bytes(&[9; 32]),
    )
}

fn claims(install: &SigningKey, exp: i64) -> Claims {
    Claims {
        sub: "acct_1".into(),
        install: "inst_1".into(),
        key: encode_key(&install.verifying_key()),
        plan: "personal".into(),
        users: 1,
        namespaces: 1,
        tunnel: true,
        iat: 0,
        exp,
    }
}

#[test]
fn round_trip_and_binding() {
    let (issuer, install) = keys();
    let token = sign(&claims(&install, 1000), &issuer);
    let c = verify_for(&token, &issuer.verifying_key(), &install.verifying_key()).unwrap();
    assert!(c.tunnel && c.users == 1 && c.namespaces == 1);
    // a license copied to another machine (different install key) is refused
    let other = SigningKey::from_bytes(&[1; 32]);
    assert_eq!(
        verify_for(&token, &issuer.verifying_key(), &other.verifying_key()),
        Err(LicenseError::WrongInstall)
    );
}

#[test]
fn tampering_and_wrong_issuer_fail() {
    let (issuer, install) = keys();
    let token = sign(&claims(&install, 1000), &issuer);
    let mut c = claims(&install, 1000);
    c.namespaces = 50;
    let forged_body = format!("v1.{}", B64.encode(serde_json::to_vec(&c).unwrap()));
    let sig = token.rsplit('.').next().unwrap();
    assert_eq!(
        verify(&format!("{forged_body}.{sig}"), &issuer.verifying_key()),
        Err(LicenseError::Signature)
    );
    assert_eq!(
        verify(&token, &install.verifying_key()),
        Err(LicenseError::Signature)
    );
    for junk in ["", "v1", "v1.a.b", "v2.a.b.c", "v1.a.b.c.d"] {
        assert!(verify(junk, &issuer.verifying_key()).is_err(), "{junk:?}");
    }
}

#[test]
fn expiry_has_a_grace_period_then_read_only() {
    let (_, install) = keys();
    let c = claims(&install, 1000);
    assert_eq!(c.state(1000), State::Valid);
    assert_eq!(c.state(1001), State::Grace);
    assert_eq!(c.state(1000 + GRACE_SECS), State::Grace);
    assert_eq!(c.state(1001 + GRACE_SECS), State::ReadOnly);
    assert!(c.allows_writes(1000 + GRACE_SECS));
    assert!(!c.allows_writes(1001 + GRACE_SECS));
}

#[test]
fn challenge_proof() {
    let (_, install) = keys();
    let sig = sign_challenge("nonce-1", &install);
    assert!(verify_challenge("nonce-1", &sig, &install.verifying_key()));
    assert!(!verify_challenge("nonce-2", &sig, &install.verifying_key()));
    assert!(!verify_challenge(
        "nonce-1",
        "not base64!",
        &install.verifying_key()
    ));
    assert_eq!(
        decode_key(&encode_key(&install.verifying_key())),
        Some(install.verifying_key())
    );
}
