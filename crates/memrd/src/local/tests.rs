use super::*;

#[test]
fn comparison_is_exact() {
    assert!(same(b"abc", b"abc"));
    assert!(!same(b"abc", b"abd"));
    assert!(!same(b"abc", b"abcd"));
    assert!(!same(b"", b"abc"));
    assert!(same(b"", b""));
}

#[test]
fn loopback_addresses() {
    for a in [
        "127.0.0.1:8787",
        "localhost:8787",
        "[::1]:8787",
        "127.5.5.5:1",
    ] {
        assert!(is_loopback(a), "{a}");
    }
    for a in [
        "0.0.0.0:8787",
        "[::]:8787",
        "192.168.1.5:8787",
        "example.com:80",
    ] {
        assert!(!is_loopback(a), "{a}");
    }
}

#[test]
fn host_names_are_read_without_ports() {
    assert_eq!(host_only("Localhost:8787"), "localhost");
    assert_eq!(host_only("[::1]:8787"), "[::1]");
    assert_eq!(host_only("127.0.0.1"), "127.0.0.1");
}

#[test]
fn tokens_are_64_hex_and_differ() {
    let (a, b) = (new_token().unwrap(), new_token().unwrap());
    assert_eq!(a.len(), 64);
    assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
    assert_ne!(a, b);
}
