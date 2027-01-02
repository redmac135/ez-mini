//! What every installed ez mini app does outside its page: it talks to the API and keeps the
//! sign-in, and on an iPhone it does what a browser would have done. The page's half is
//! packages/native/src.

pub mod api;
#[cfg(target_os = "ios")]
pub mod ios;
pub mod vault;
pub mod wire;

use std::borrow::Cow;
use tauri::{
    ipc::{InvokeBody, Request},
    window::Color,
    Theme,
};

/// The bytes of a call. Android can only hand them over as a list of numbers.
pub fn bytes<'a>(request: &'a Request<'_>) -> Result<Cow<'a, [u8]>, String> {
    match request.body() {
        InvokeBody::Raw(bytes) => Ok(Cow::Borrowed(bytes)),
        InvokeBody::Json(list) => serde_json::from_value(list.clone())
            .map(Cow::Owned)
            .map_err(|error| error.to_string()),
    }
}

/// `--color-bg` of each theme (packages/design/colors.css).
pub fn background(theme: Theme) -> Color {
    match theme {
        Theme::Dark => Color(0x12, 0x13, 0x14, 255),
        _ => Color(255, 255, 255, 255),
    }
}
