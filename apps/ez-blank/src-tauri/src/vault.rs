//! Where this device's sign-in is kept: Windows Credential Manager or the macOS keychain. Linux
//! has no store that is always there, so it gets a file only this user can read. Development
//! builds use the file too, so they never touch the sign-in of an installed Blank.

use std::path::PathBuf;

pub struct Vault {
    file: PathBuf,
}

const KEYCHAIN: bool = cfg!(all(
    any(windows, target_os = "macos"),
    not(debug_assertions)
));

impl Vault {
    pub fn new(data_directory: PathBuf) -> Self {
        Self {
            file: data_directory.join("sign-in.json"),
        }
    }

    pub fn read(&self) -> Option<String> {
        if KEYCHAIN {
            return keychain::read(SERVICE);
        }
        std::fs::read_to_string(&self.file).ok()
    }

    /// A sign-in that cannot be kept still works until Blank closes.
    pub fn write(&self, text: &str) {
        if KEYCHAIN {
            keychain::write(SERVICE, text);
        } else if let Err(error) = write_private(&self.file, text) {
            eprintln!("Could not keep the sign-in: {error}");
        }
    }
}

const SERVICE: &str = "ca.ethanzhao.blank";

fn write_private(file: &PathBuf, text: &str) -> std::io::Result<()> {
    use std::io::Write;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(file)?.write_all(text.as_bytes())
}

#[cfg(any(windows, target_os = "macos"))]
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
        let service = "ca.ethanzhao.blank.test";
        write(service, "{\"device\":\"one\"}");
        assert_eq!(read(service).as_deref(), Some("{\"device\":\"one\"}"));
        Entry::new(service, USER)
            .unwrap()
            .delete_credential()
            .unwrap();
        assert_eq!(read(service), None);
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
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
        let directory = std::env::temp_dir().join(format!("blank-vault-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        let vault = Vault::new(directory.clone());
        assert_eq!(vault.read(), None);
        vault.write("secret");
        vault.write("new");
        assert_eq!(vault.read().as_deref(), Some("new"));
        let mode = std::fs::metadata(&vault.file).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
        std::fs::remove_dir_all(directory).unwrap();
    }
}
