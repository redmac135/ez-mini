//! Blank as an installed app. The page is the same one the website serves (`src/`); this side
//! does what a page cannot: keep the pages in a file, talk to the API, and own the window.

#[cfg(desktop)]
mod sign_in;
mod store;
mod window;

#[cfg(target_os = "ios")]
use ez_native::ios::sign_in;
use ez_native::{
    api::{self, Api},
    bytes,
    vault::Vault,
    wire,
};
use std::{path::PathBuf, sync::Mutex};
use store::Store;
use tauri::{
    ipc::{Request, Response},
    Manager, State,
};

/// The store, opened when it is first needed. An open that failed is tried again by the next call.
pub struct Pages {
    path: PathBuf,
    store: Mutex<Option<Store>>,
}

impl Pages {
    fn with<T>(&self, work: impl FnOnce(&mut Store) -> Result<T, String>) -> Result<T, String> {
        // A panic mid-way rolled its transaction back, so the store is still good.
        let mut store = self
            .store
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if store.is_none() {
            *store = Some(Store::open(&self.path)?);
        }
        work(store.as_mut().expect("opened above"))
    }
}

pub struct DataDirectory {
    path: PathBuf,
    /// Set by `BLANK_DATA_DIR`, which tests use to start from nothing.
    custom: bool,
}

impl DataDirectory {
    fn find(app: &tauri::App) -> tauri::Result<Self> {
        Ok(match std::env::var_os("BLANK_DATA_DIR") {
            Some(path) => Self {
                path: path.into(),
                custom: true,
            },
            None => Self {
                path: app.path().app_local_data_dir()?,
                custom: false,
            },
        })
    }

    /// Where the web view keeps its own files, when not in its usual place.
    fn web_view(&self) -> Option<PathBuf> {
        self.custom.then(|| self.path.join("web-view"))
    }
}

/// One operation of the page store (src/lib/native/store.ts).
#[tauri::command(async)]
fn store(request: Request<'_>, pages: State<'_, Pages>) -> Result<Response, String> {
    let message = bytes(&request)?;
    let (operation, blobs) = wire::decode(&message)?;
    let (answer, blobs) = pages.with(|store| store.run(operation, &blobs))?;
    Ok(Response::new(wire::encode(&answer, &blobs)?))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // First, so a second start hands over before it does anything else.
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            window::come_forward(app)
        }))
        .on_window_event(window::on_event);
    builder
        .setup(|app| {
            let directory = DataDirectory::find(app)?;
            app.manage(Pages {
                path: directory.path.join("blank.db"),
                store: Mutex::new(None),
            });
            let agent = format!("Blank/{}", app.package_info().version);
            // Tests bring their own folder and API, and never touch the real sign-in. On iOS they
            // install the app anew instead.
            app.manage(if directory.custom {
                let test_api = std::env::var("BLANK_API_URL").ok();
                Api::new(Vault::in_directory(&directory.path), test_api, &agent)
            } else {
                #[cfg(target_os = "ios")]
                let base = ez_native::ios::test_api();
                #[cfg(not(target_os = "ios"))]
                let base = None;
                let vault = Vault::of_system(&app.config().identifier, &directory.path);
                Api::new(vault, base, &agent)
            });
            app.manage(directory);
            app.manage(window::Closing::default());
            #[cfg(desktop)]
            app.manage(sign_in::SignIn::default());
            window::open(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            store,
            api::api,
            #[cfg(any(desktop, target_os = "ios"))]
            sign_in::sign_in_listen,
            #[cfg(any(desktop, target_os = "ios"))]
            sign_in::sign_in_open,
            #[cfg(any(desktop, target_os = "ios"))]
            sign_in::sign_in_stop,
            window::close,
            window::set_theme
        ])
        .run(tauri::generate_context!())
        .expect("error while running Blank");
}
