//! Journey as an iPhone app. The page is the same one the website serves (`src/`), and keeps its
//! entries and photos itself; packages/native does the rest.
#![cfg(target_os = "ios")]

#[tauri::mobile_entry_point]
pub fn run() {
    ez_native::ios::run(tauri::generate_context!());
}
