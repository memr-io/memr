//! A local TLS server whose certificate comes from a made-up authority stands in for a network that re-signs TLS.

use super::*;
use rcgen::{BasicConstraints, CertificateParams, CertifiedIssuer, IsCa, KeyPair};
use rustls_pki_types::PrivateKeyDer;
use std::io::{Read, Write};
use std::net::TcpListener;

struct Interceptor {
    ca_pem: String,
    ca: CertificateDer<'static>,
    port: u16,
}

/// Starts a TLS server for `localhost` on a certificate signed by a fresh authority. It answers every connection with
/// `200 ok` and lives until the test process ends.
fn interceptor() -> Interceptor {
    let mut ca_params = CertificateParams::new(Vec::<String>::new()).unwrap();
    ca_params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    let ca = CertifiedIssuer::self_signed(ca_params, KeyPair::generate().unwrap()).unwrap();
    let leaf_key = KeyPair::generate().unwrap();
    let leaf = CertificateParams::new(vec!["localhost".to_string()])
        .unwrap()
        .signed_by(&leaf_key, &ca)
        .unwrap();
    let server = rustls::ServerConfig::builder_with_provider(Arc::new(
        rustls::crypto::aws_lc_rs::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .unwrap()
    .with_no_client_auth()
    .with_single_cert(
        vec![leaf.der().clone(), ca.der().clone()],
        PrivateKeyDer::try_from(leaf_key.serialize_der()).unwrap(),
    )
    .unwrap();
    let server = Arc::new(server);
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for tcp in listener.incoming().flatten() {
            let server = server.clone();
            std::thread::spawn(move || {
                let conn = rustls::ServerConnection::new(server).unwrap();
                let mut tls = rustls::StreamOwned::new(conn, tcp);
                let mut buf = [0u8; 4096];
                if tls.read(&mut buf).unwrap_or(0) > 0 {
                    let _ = tls.write_all(
                        b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok",
                    );
                    let _ = tls.flush();
                }
            });
        }
    });
    Interceptor {
        ca_pem: ca.pem(),
        ca: ca.der().clone(),
        port,
    }
}

fn get(tls: ureq::tls::TlsConfig, port: u16) -> Result<String, ureq::Error> {
    let agent: ureq::Agent = ureq::Agent::config_builder().tls_config(tls).build().into();
    agent
        .get(&format!("https://localhost:{port}/"))
        .call()?
        .body_mut()
        .read_to_string()
}

#[test]
fn ureq_refuses_an_unknown_authority_by_default() {
    let s = interceptor();
    let err = get(ureq_tls_with(&[]), s.port).unwrap_err();
    assert!(
        err.to_string().to_lowercase().contains("certificate"),
        "{err}"
    );
}

#[test]
fn ureq_trusts_the_extra_authority() {
    let s = interceptor();
    assert_eq!(
        get(ureq_tls_with(std::slice::from_ref(&s.ca)), s.port).unwrap(),
        "ok"
    );
}

#[test]
fn ureq_still_trusts_the_built_in_authorities_alongside_the_extra_one() {
    // with extra roots the list is replaced by our own: it must still hold Mozilla's
    let s = interceptor();
    let tls = ureq_tls_with(std::slice::from_ref(&s.ca));
    let ureq::tls::RootCerts::Specific(certs) = tls.root_certs() else {
        panic!("expected specific roots")
    };
    assert_eq!(
        certs.len(),
        webpki_root_certs::TLS_SERVER_ROOT_CERTS.len() + 1
    );
}

fn rustls_handshake(config: Arc<rustls::ClientConfig>, port: u16) -> Result<(), rustls::Error> {
    let name = rustls_pki_types::ServerName::try_from("localhost").unwrap();
    let mut conn = rustls::ClientConnection::new(config, name)?;
    let mut tcp = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
    while conn.is_handshaking() {
        if let Err(e) = conn.complete_io(&mut tcp) {
            return Err(e
                .into_inner()
                .and_then(|i| i.downcast::<rustls::Error>().ok())
                .map(|b| *b)
                .unwrap_or(rustls::Error::General("handshake failed".into())));
        }
    }
    Ok(())
}

#[test]
fn rustls_config_refuses_then_trusts_the_extra_authority() {
    let s = interceptor();
    assert!(matches!(
        rustls_handshake(rustls_config_with(&[]), s.port),
        Err(rustls::Error::InvalidCertificate(_))
    ));
    rustls_handshake(rustls_config_with(std::slice::from_ref(&s.ca)), s.port).unwrap();
}

fn temp_file(name: &str, content: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("memr-tls-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join(name);
    std::fs::write(&path, content).unwrap();
    path
}

#[test]
fn load_reads_certificates_and_skips_keys() {
    let s = interceptor();
    let key = KeyPair::generate().unwrap().serialize_pem();
    let path = temp_file("bundle.pem", &format!("{key}\n{}\n{}", s.ca_pem, s.ca_pem));
    let certs = load(&path).unwrap();
    assert_eq!(certs.len(), 2);
    assert_eq!(certs[0], s.ca);
}

#[test]
fn load_of_an_empty_file_is_no_certificates() {
    assert!(load(&temp_file("empty.pem", "")).unwrap().is_empty());
    // compose mounts /dev/null when no file is named
    assert!(load(Path::new("/dev/null")).unwrap().is_empty());
}

#[test]
fn load_reports_a_missing_or_broken_file() {
    assert!(
        load(Path::new("/nonexistent/extra-ca.pem"))
            .unwrap_err()
            .contains("cannot read")
    );
    let broken = temp_file(
        "broken.pem",
        "-----BEGIN CERTIFICATE-----\nnot base64!\n-----END CERTIFICATE-----\n",
    );
    assert!(load(&broken).is_err());
    // a DER export has no PEM sections at all: that must be reported, not read as "no extra authorities"
    let s = interceptor();
    let der = std::env::temp_dir().join(format!("memr-tls-{}/ca.cer", std::process::id()));
    std::fs::write(&der, s.ca.as_ref()).unwrap();
    assert!(load(&der).unwrap_err().contains("no PEM certificate"));
}
