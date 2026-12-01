//! The license: a short-lived claim, signed by memr.io, that this install belongs to an
//! account in good standing. It is verified offline with a public key compiled into the
//! daemon, so the daemon never needs to reach memr.io to start, only to renew.
//!
//! Wire format: `v1.<base64url(claims JSON)>.<base64url(Ed25519 signature of "v1.<claims>")>`.
//!
//! What this is not: copy protection. A local binary can always be patched; the license
//! makes the honest path easy and ties the tunnel (the part that costs money to run) to
//! an account. See the design in memr (project "memr self-hosted"), "What the license does and does not do".

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use serde::{Deserialize, Serialize};

const PREFIX: &str = "v1";
/// After expiry the daemon keeps working fully this long, so a missed renewal never surprises anyone.
pub const GRACE_SECS: i64 = 14 * 24 * 3600;
/// Licenses are short, so a cancelled subscription ends within a week, and renewal is routine.
pub const DEFAULT_TTL_SECS: i64 = 7 * 24 * 3600;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Claims {
    /// memr.io account id.
    pub sub: String,
    /// This installation.
    pub install: String,
    /// The install's own public key (base64url): the license is useless on a machine without the private half.
    pub key: String,
    /// Plan name, for display.
    pub plan: String,
    /// Always 1 for self-hosted; present so the daemon enforces what the license says, not a constant.
    pub users: u32,
    pub namespaces: u32,
    /// Whether the memr.io relay may carry this install's MCP traffic (the subscriber benefit).
    pub tunnel: bool,
    pub iat: i64,
    pub exp: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    Valid,
    /// Expired, but inside [`GRACE_SECS`]: works normally, and the daemon nags to renew.
    Grace,
    /// Past grace: reads and exports work, writes are refused. Nothing is ever hidden or deleted.
    ReadOnly,
}

impl Claims {
    pub fn state(&self, now: i64) -> State {
        if now <= self.exp {
            State::Valid
        } else if now <= self.exp + GRACE_SECS {
            State::Grace
        } else {
            State::ReadOnly
        }
    }

    pub fn allows_writes(&self, now: i64) -> bool {
        self.state(now) != State::ReadOnly
    }
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum LicenseError {
    #[error("not a v1 license")]
    Format,
    #[error("signature does not match")]
    Signature,
    #[error("license is for a different installation")]
    WrongInstall,
    #[error("claims unreadable: {0}")]
    Claims(String),
}

/// Sign claims (relay side).
pub fn sign(claims: &Claims, key: &SigningKey) -> String {
    let body = format!(
        "{PREFIX}.{}",
        B64.encode(serde_json::to_vec(claims).expect("claims serialize"))
    );
    let sig = key.sign(body.as_bytes());
    format!("{body}.{}", B64.encode(sig.to_bytes()))
}

/// Check the signature and read the claims (daemon side). Expiry is not checked here:
/// callers ask [`Claims::state`], because an expired license still has a grace period.
pub fn verify(token: &str, issuer: &VerifyingKey) -> Result<Claims, LicenseError> {
    let mut parts = token.split('.');
    let (Some(v), Some(claims), Some(sig), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err(LicenseError::Format);
    };
    if v != PREFIX {
        return Err(LicenseError::Format);
    }
    let sig_bytes: [u8; 64] = B64
        .decode(sig)
        .map_err(|_| LicenseError::Format)?
        .try_into()
        .map_err(|_| LicenseError::Format)?;
    issuer
        .verify(
            format!("{v}.{claims}").as_bytes(),
            &Signature::from_bytes(&sig_bytes),
        )
        .map_err(|_| LicenseError::Signature)?;
    let raw = B64.decode(claims).map_err(|_| LicenseError::Format)?;
    serde_json::from_slice(&raw).map_err(|e| LicenseError::Claims(e.to_string()))
}

/// `verify`, plus: the license must name this install's key.
pub fn verify_for(
    token: &str,
    issuer: &VerifyingKey,
    install_key: &VerifyingKey,
) -> Result<Claims, LicenseError> {
    let c = verify(token, issuer)?;
    if c.key != B64.encode(install_key.to_bytes()) {
        return Err(LicenseError::WrongInstall);
    }
    Ok(c)
}

/// The install's public key as it appears in claims and in activation requests.
pub fn encode_key(k: &VerifyingKey) -> String {
    B64.encode(k.to_bytes())
}

pub fn decode_key(s: &str) -> Option<VerifyingKey> {
    let b: [u8; 32] = B64.decode(s).ok()?.try_into().ok()?;
    VerifyingKey::from_bytes(&b).ok()
}

/// Prove possession of the install key: sign a nonce the relay chose.
pub fn sign_challenge(nonce: &str, key: &SigningKey) -> String {
    B64.encode(
        key.sign(format!("memr-tunnel-v1:{nonce}").as_bytes())
            .to_bytes(),
    )
}

pub fn verify_challenge(nonce: &str, sig: &str, key: &VerifyingKey) -> bool {
    let Ok(bytes) = B64.decode(sig) else {
        return false;
    };
    let Ok(arr) = <[u8; 64]>::try_from(bytes) else {
        return false;
    };
    key.verify(
        format!("memr-tunnel-v1:{nonce}").as_bytes(),
        &Signature::from_bytes(&arr),
    )
    .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
