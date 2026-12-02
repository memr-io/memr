//! What `memrd` (the self-hosted daemon) and the memr.io relay both need to agree on:
//! the signed license, and the frames that cross the tunnel. The relay depends on this
//! crate too, so the two sides cannot drift apart.

pub mod activation;
pub mod license;
pub mod tunnel;
