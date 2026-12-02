//! The activation exchange between an install and memr.io (device-code style): the install sends its public key and
//! gets a code for the person to approve in a browser; it polls until approved and receives a signed license, then
//! renews it in the background. Both sides use these types so the wire format cannot drift.
//!
//! Paths (under the memr.io hostname): `POST /api/installs/start`, `POST /api/installs/poll`,
//! `POST /api/installs/renew`, `POST /api/installs/deactivate`.

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use serde::{Deserialize, Serialize};

pub const START_PATH: &str = "/api/installs/start";
pub const POLL_PATH: &str = "/api/installs/poll";
pub const RENEW_PATH: &str = "/api/installs/renew";
pub const DEACTIVATE_PATH: &str = "/api/installs/deactivate";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct StartRequest {
    /// The install's public key (base64url).
    pub key: String,
    /// A name for this install, shown in the person's account (the machine's host name, say).
    pub label: String,
    /// The daemon's version, for support.
    pub version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct StartResponse {
    /// Secret the install polls with; never shown to the person.
    pub device_code: String,
    /// Short code the person sees and confirms on the verification page.
    pub user_code: String,
    /// Where to approve (with the code already filled in).
    pub verification_url: String,
    /// Seconds between polls.
    pub interval: u32,
    /// Seconds until the code stops working.
    pub expires_in: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PollRequest {
    pub device_code: String,
    pub key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum PollResponse {
    Pending,
    Denied,
    Expired,
    /// The account already has an active install (one per account): deactivate it first.
    InstallLimit {
        message: String,
    },
    Approved {
        license: String,
    },
}

/// Renew and deactivate are authenticated by the install's key: a signature over the purpose, the install id and a
/// timestamp, so no password or token ever sits on the machine.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SignedRequest {
    pub install: String,
    pub ts: i64,
    pub sig: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum RenewResponse {
    Renewed {
        license: String,
    },
    /// The person revoked this install (or closed the account): do not renew, the license runs out as usual.
    Revoked,
}

/// How long a signed request is accepted, either side of the server's clock.
pub const MAX_SKEW_SECS: i64 = 300;

fn message(purpose: &str, install: &str, ts: i64) -> String {
    format!("memr-install-v1:{purpose}:{install}:{ts}")
}

pub fn sign_request(purpose: &str, install: &str, ts: i64, key: &SigningKey) -> SignedRequest {
    SignedRequest {
        install: install.to_string(),
        ts,
        sig: B64.encode(
            key.sign(message(purpose, install, ts).as_bytes())
                .to_bytes(),
        ),
    }
}

/// Server side: the signature is by `key` for this purpose and `now` is within [`MAX_SKEW_SECS`] of the timestamp.
pub fn verify_request(purpose: &str, req: &SignedRequest, key: &VerifyingKey, now: i64) -> bool {
    if (now - req.ts).abs() > MAX_SKEW_SECS {
        return false;
    }
    let Ok(bytes) = B64.decode(&req.sig) else {
        return false;
    };
    let Ok(arr) = <[u8; 64]>::try_from(bytes) else {
        return false;
    };
    key.verify(
        message(purpose, &req.install, req.ts).as_bytes(),
        &Signature::from_bytes(&arr),
    )
    .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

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
        use crate::license::{self, Claims};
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
}
