//! Frames on the tunnel: one WebSocket that the daemon opens *outbound* to the relay
//! (`wss://relay.memr.io/v1/tunnel`). The home network opens no inbound port.
//!
//! ```text
//! daemon                                   relay
//!   | -- Hello {proto, install, license} -->  |   relay checks the license signature and entitlement
//!   | <-------------- Challenge {nonce} ----  |
//!   | -- Proof {sig over nonce} ------------> |   proves it holds the install's private key
//!   | <------------------------- Ready ----  |   (may carry a renewed license)
//!   | <-- Request {id, body: JSON-RPC} -----  |   from Claude, after the relay authenticated the person
//!   | -- Response {id, body: JSON-RPC} ----->  |
//! ```
//! Bodies are MCP JSON-RPC messages, passed through untouched. The daemon answers them with
//! the same tool code the local interface uses.

use serde::{Deserialize, Serialize};

pub const PROTO_VERSION: u32 = 1;
/// Same bound the hosted MCP endpoint applies to a request body.
pub const MAX_FRAME_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum ClientFrame {
    Hello {
        proto: u32,
        install: String,
        license: String,
    },
    Proof {
        sig: String,
    },
    Response {
        id: u64,
        body: serde_json::Value,
    },
    Pong {
        n: u64,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum ServerFrame {
    Challenge {
        nonce: String,
    },
    Ready {
        license: Option<String>,
    },
    Request {
        id: u64,
        body: serde_json::Value,
    },
    Ping {
        n: u64,
    },
    /// The relay is closing this tunnel and says why (`license_expired`, `superseded`, `no_tunnel_entitlement`...).
    Bye {
        reason: String,
    },
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
