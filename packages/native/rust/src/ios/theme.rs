//! The theme the page was last in, in a file of its own so the window can open in it. The page
//! keeps the setting itself.

use super::window;
use std::{fs, path::PathBuf};
use tauri::{AppHandle, Manager, Theme, WebviewWindow};

fn file(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_local_data_dir().ok()?.join("theme"))
}

pub fn saved(app: &AppHandle) -> Option<Theme> {
    match fs::read_to_string(file(app)?).ok()?.as_str() {
        "dark" => Some(Theme::Dark),
        "light" => Some(Theme::Light),
        _ => None,
    }
}

/// The page changed its theme: the phone's own parts follow, and the next start opens in it.
#[tauri::command]
pub fn set_theme(window: WebviewWindow, theme: Theme) {
    if let Some(file) = file(window.app_handle()) {
        let _ = file.parent().map(fs::create_dir_all);
        // Without it the next start only looks wrong for a moment.
        let _ = fs::write(file, theme.to_string());
    }
    let _ = window::dress(&window, theme);
}
