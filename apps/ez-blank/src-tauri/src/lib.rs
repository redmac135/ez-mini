//! Blank as an installed app. The page is the same one the website serves (`src/`); this side
//! does what a page cannot: keep the pages in a file, talk to the API, and own the window.

mod api;
#[cfg(desktop)]
mod sign_in;
#[cfg(target_os = "ios")]
#[path = "sign_in_ios.rs"]
mod sign_in;
mod store;
mod vault;
mod window;
mod wire;

use std::{borrow::Cow, path::PathBuf, sync::Mutex};
use store::Store;
use tauri::{
    ipc::{InvokeBody, Request, Response},
    Manager, State,
};
use vault::Vault;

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

/// The bytes of a call. Android can only hand them over as a list of numbers.
fn bytes<'a>(request: &'a Request<'_>) -> Result<Cow<'a, [u8]>, String> {
    match request.body() {
        InvokeBody::Raw(bytes) => Ok(Cow::Borrowed(bytes)),
        InvokeBody::Json(list) => serde_json::from_value(list.clone())
            .map(Cow::Owned)
            .map_err(|error| error.to_string()),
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

/// One request to the API (src/lib/native/fetch.ts).
#[tauri::command]
async fn api(request: Request<'_>, api: State<'_, api::Api>) -> Result<Response, String> {
    let message = bytes(&request)?;
    let (call, blobs) = wire::decode(&message)?;
    let body = blobs.first().map(|body| body.to_vec());
    let (head, body) = api.send(call, body).await?;
    Ok(Response::new(wire::encode(&head, &[body])?))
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
            let version = app.package_info().version.to_string();
            // Tests bring their own folder and API, and never touch the real sign-in. On iOS only a
            // test can start the app with an environment, and it installs the app anew instead.
            let test_api = std::env::var("BLANK_API_URL").ok();
            app.manage(if directory.custom {
                api::Api::new(Vault::in_directory(&directory.path), test_api, &version)
            } else {
                let base = test_api.filter(|_| cfg!(target_os = "ios"));
                api::Api::new(Vault::of_system(&directory.path), base, &version)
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
            api,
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
