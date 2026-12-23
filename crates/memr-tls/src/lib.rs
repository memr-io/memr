//! The certificate authorities memrd trusts for its own outbound connections (the version check, activation, the model
//! download and the tunnel).
//!
//! By default that is Mozilla's root list, compiled in: the image has no system certificate store. A network that inspects
//! TLS (a company VPN or proxy) re-signs every connection with its own authority, which that list does not hold, so nothing
//! outbound works there. The person can name that authority in a PEM file; its certificates are trusted **in addition to**
//! Mozilla's, never instead of them.
//!
//! The file is `MEMR_EXTRA_CA_FILE` if set, else [`DEFAULT_FILE`] (where the compose file mounts it). A missing default
//! file, or an empty one, means no extra authorities. A file that cannot be read or holds no certificate is reported once
//! and ignored: the service still starts, and connections fall back to Mozilla's list.

use std::path::Path;
use std::sync::{Arc, OnceLock};

pub use rustls_pki_types::CertificateDer;
use rustls_pki_types::pem::PemObject;

/// Where the compose file mounts the extra authorities (read-only).
pub const DEFAULT_FILE: &str = "/etc/memr/extra-ca.pem";

/// The certificates in a PEM file (other PEM sections, such as keys, are skipped). An empty file is no certificates; a file
/// with something in it but no certificate (a binary DER export, say) is an error, so it is not silently ignored.
pub fn load(path: &Path) -> Result<Vec<CertificateDer<'static>>, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("cannot read {}: {e}", path.display()))?;
    let certs = CertificateDer::pem_slice_iter(&bytes)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("{} is not a PEM certificate file: {e}", path.display()))?;
    if certs.is_empty() && !bytes.trim_ascii().is_empty() {
        return Err(format!(
            "{} holds no PEM certificate (a binary .cer export? convert it with: openssl x509 -inform der -in it.cer -out extra-ca.pem)",
            path.display()
        ));
    }
    Ok(certs)
}

/// The extra authorities of this process, read once. Problems are written to stderr the first time.
pub fn extra_roots() -> &'static [CertificateDer<'static>] {
    static ROOTS: OnceLock<Vec<CertificateDer<'static>>> = OnceLock::new();
    ROOTS.get_or_init(|| {
        let (path, named) = match std::env::var_os("MEMR_EXTRA_CA_FILE").filter(|p| !p.is_empty()) {
            Some(p) => (p.into(), true),
            None => (std::path::PathBuf::from(DEFAULT_FILE), false),
        };
        if !named && !path.exists() {
            return Vec::new();
        }
        match load(&path) {
            Ok(certs) => {
                if !certs.is_empty() {
                    let what = if certs.len() == 1 {
                        "authority"
                    } else {
                        "authorities"
                    };
                    eprintln!(
                        "memrd: trusting {} extra certificate {what} from {}",
                        certs.len(),
                        path.display()
                    );
                } else if named {
                    eprintln!(
                        "memrd: {} holds no certificates; using the built-in authorities only",
                        path.display()
                    );
                }
                certs
            }
            Err(e) => {
                eprintln!("memrd: {e}; using the built-in authorities only");
                Vec::new()
            }
        }
    })
}

/// TLS settings for a ureq agent: Mozilla's roots plus `extra`. With no extra roots this is ureq's own default.
pub fn ureq_tls_with(extra: &[CertificateDer<'static>]) -> ureq::tls::TlsConfig {
    let builder = ureq::tls::TlsConfig::builder();
    if extra.is_empty() {
        return builder.build();
    }
    let certs = webpki_root_certs::TLS_SERVER_ROOT_CERTS
        .iter()
        .chain(extra)
        .map(|c| ureq::tls::Certificate::from_der(c.as_ref()).to_owned());
    builder
        .root_certs(ureq::tls::RootCerts::from(certs))
        .build()
}

/// [`ureq_tls_with`] the extra authorities of this process: use it for every ureq agent that leaves the machine.
pub fn ureq_tls() -> ureq::tls::TlsConfig {
    ureq_tls_with(extra_roots())
}

/// A rustls client configuration with Mozilla's roots plus `extra` (for clients that take rustls directly, like the tunnel).
pub fn rustls_config_with(extra: &[CertificateDer<'static>]) -> Arc<rustls::ClientConfig> {
    let mut roots = rustls::RootCertStore {
        roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
    };
    roots.add_parsable_certificates(extra.iter().cloned());
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let config = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .expect("the aws-lc-rs provider supports the default TLS versions")
        .with_root_certificates(roots)
        .with_no_client_auth();
    Arc::new(config)
}

/// [`rustls_config_with`] the extra authorities of this process.
pub fn rustls_config() -> Arc<rustls::ClientConfig> {
    rustls_config_with(extra_roots())
}

#[cfg(test)]
mod tests;
