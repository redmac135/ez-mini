//! Where this device's sign-in is kept: Windows Credential Manager, or the keychain on macOS and
//! iOS. Linux has no store that is always there, so it gets a file only this user can read.

use std::path::{Path, PathBuf};

pub enum Vault {
    #[cfg_attr(
        not(any(windows, target_os = "macos", target_os = "ios")),
        allow(dead_code)
    )]
    /// The name the system keeps it under.
    System(String),
    File(PathBuf),
}

impl Vault {
    pub fn in_directory(directory: &Path) -> Self {
        Self::File(directory.join("sign-in.json"))
    }

    /// The system's own store, where `app` is the app's identifier, or the file where there is none.
    pub fn of_system(app: &str, directory: &Path) -> Self {
        if cfg!(any(windows, target_os = "macos", target_os = "ios")) {
            Self::System(app.into())
        } else {
            Self::in_directory(directory)
        }
    }

    pub fn read(&self) -> Option<String> {
        match self {
            Self::System(app) => keychain::read(app),
            Self::File(file) => std::fs::read_to_string(file).ok(),
        }
    }

    /// A sign-in that cannot be kept still works until the app closes.
    pub fn write(&self, text: &str) {
        match self {
            Self::System(app) => keychain::write(app, text),
            Self::File(file) => {
                if let Err(error) = write_private(file, text) {
                    eprintln!("Could not keep the sign-in: {error}");
                }
            }
        }
    }
}

fn write_private(file: &Path, text: &str) -> std::io::Result<()> {
    use std::io::Write;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(file)?.write_all(text.as_bytes())
}

#[cfg(any(windows, target_os = "macos", target_os = "ios"))]
mod keychain {
    use keyring::Entry;

    const USER: &str = "device";

    pub fn read(service: &str) -> Option<String> {
        Entry::new(service, USER).ok()?.get_password().ok()
    }

    pub fn write(service: &str, text: &str) {
        if let Err(error) = Entry::new(service, USER).and_then(|entry| entry.set_password(text)) {
            eprintln!("Could not keep the sign-in: {error}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn the_credential_manager_gives_back_what_it_was_given() {
        let service = "ca.ethanzhao.native.test";
        write(service, "{\"device\":\"one\"}");
        assert_eq!(read(service).as_deref(), Some("{\"device\":\"one\"}"));
        Entry::new(service, USER)
            .unwrap()
            .delete_credential()
            .unwrap();
        assert_eq!(read(service), None);
    }
}

#[cfg(not(any(windows, target_os = "macos", target_os = "ios")))]
mod keychain {
    pub fn read(_: &str) -> Option<String> {
        None
    }
    pub fn write(_: &str, _: &str) {}
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn the_file_is_readable_by_this_user_only() {
        let directory = std::env::temp_dir().join(format!("ez-vault-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        let vault = Vault::in_directory(&directory);
        assert_eq!(vault.read(), None);
        vault.write("secret");
        vault.write("new");
        assert_eq!(vault.read().as_deref(), Some("new"));
        let mode = std::fs::metadata(directory.join("sign-in.json"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
        std::fs::remove_dir_all(directory).unwrap();
    }
}
