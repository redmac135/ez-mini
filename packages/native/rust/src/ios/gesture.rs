//! A browser opens the system's photo menu only for a tap, and iOS does not take a finger that
//! slid or stayed down for one. What the app itself runs in its page counts as a tap, so the page
//! asks to be called from here (packages/native/src/page.ts).

use tauri::WebviewWindow;

#[tauri::command]
pub fn as_gesture(window: WebviewWindow) -> Result<(), String> {
    window
        .eval("window.dispatchEvent(new Event('ez:gesture'))")
        .map_err(|error| error.to_string())
}
