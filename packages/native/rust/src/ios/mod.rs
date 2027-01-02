//! The iPhone side. An app with nothing of its own to do in Rust is `run` and its settings.

pub mod gesture;
#[cfg(feature = "location")]
pub mod location;
pub mod sign_in;
pub mod theme;
pub mod window;

use crate::{
    api::{self, Api},
    vault::Vault,
};
use tauri::{Context, Manager, Wry};

/// Another API to talk to. Only a test can start an app on an iPhone with an environment.
pub fn test_api() -> Option<String> {
    std::env::var("EZ_API_URL").ok()
}

/// The whole app around a page that keeps its own data in the web view.
pub fn run(context: Context<Wry>) {
    tauri::Builder::default()
        .setup(|app| {
            let package = app.package_info();
            let agent = format!("{}/{}", package.name, package.version);
            let vault =
                Vault::of_system(&app.config().identifier, &app.path().app_local_data_dir()?);
            app.manage(Api::new(vault, test_api(), &agent));
            window::open(app, theme::saved(app.handle()))?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            api::api,
            gesture::as_gesture,
            #[cfg(feature = "location")]
            location::locate,
            sign_in::sign_in_listen,
            sign_in::sign_in_open,
            sign_in::sign_in_stop,
            theme::set_theme
        ])
        .run(context)
        .expect("the app starts");
}
