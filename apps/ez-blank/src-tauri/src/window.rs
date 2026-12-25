//! Blank's one window. It opens at once, where it was left and in the colour of the saved theme,
//! so nothing flashes or jumps while the web view starts behind it.

use crate::Pages;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{App, AppHandle, Manager, Theme, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

#[cfg(desktop)]
mod desktop;
#[cfg(desktop)]
pub use desktop::{come_forward, on_event};

pub const LABEL: &str = "main";
/// App-wide settings sit beside the accounts' own, under a name no account can have.
const SCOPE: &str = "app";
#[derive(Default)]
pub struct Closing(AtomicBool);

fn read<T: serde::de::DeserializeOwned>(app: &AppHandle, key: &str) -> Option<T> {
    let value = app
        .state::<Pages>()
        .with(|store| Ok(store.setting(SCOPE, key)))
        .ok()??;
    serde_json::from_value(value).ok()
}

fn write(app: &AppHandle, key: &str, value: &impl Serialize) {
    let Ok(value) = serde_json::to_value(value) else {
        return;
    };
    let _ = app
        .state::<Pages>()
        .with(|store| store.put_setting(SCOPE, key, value));
}

pub fn open(app: &App) -> tauri::Result<()> {
    let theme: Theme = read(app.handle(), "theme").unwrap_or(Theme::Light);
    let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::default())
        .use_https_scheme(true)
        .initialization_script(format!("window.__BLANK_THEME__ = '{theme}';"));
    #[cfg(desktop)]
    let window = desktop::place(app, window, theme);
    window.build()?;
    Ok(())
}

/// The page has saved everything.
#[tauri::command]
pub fn close(window: WebviewWindow) {
    if window.state::<Closing>().0.load(Ordering::SeqCst) {
        let _ = window.destroy();
    }
}

/// The page changed its theme: the title bar follows, and the next start opens in it.
#[tauri::command]
pub fn set_theme(window: WebviewWindow, theme: Theme) {
    write(window.app_handle(), "theme", &theme);
    #[cfg(desktop)]
    {
        let _ = window.set_theme(Some(theme));
        let _ = window.set_background_color(Some(desktop::background(theme)));
    }
}
