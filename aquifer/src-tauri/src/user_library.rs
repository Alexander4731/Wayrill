//! User-scoped DPAPI storage. Portable JSON is written only by an explicit export.
use crate::remote::{RemoteError, Result};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
};
use windows_sys::Win32::UI::Controls::Dialogs::{
    CommDlgExtendedError, GetSaveFileNameW, OFN_DONTADDTORECENT, OFN_EXPLORER, OFN_NOCHANGEDIR,
    OFN_OVERWRITEPROMPT, OFN_PATHMUSTEXIST, OPENFILENAMEW,
};

const MAX_LIBRARY: usize = 8 * 1024 * 1024;
const MAX_EXPORT: usize = 16 * 1024 * 1024;
static STORE: Mutex<()> = Mutex::new(());
static NEXT_FILE: AtomicU64 = AtomicU64::new(0);

fn error(message: &str) -> RemoteError {
    RemoteError::new("USER_LIBRARY", message)
}
fn path() -> Result<PathBuf> {
    crate::app_data::path("user-sets.dpapi")
        .ok_or_else(|| error("Windows did not provide a local user folder."))
}
fn valid_library(text: &str) -> Result<()> {
    if text.len() > MAX_LIBRARY {
        return Err(error("The user library exceeds 8 MiB."));
    }
    let value: serde_json::Value =
        serde_json::from_str(text).map_err(|_| error("The user library is not valid JSON."))?;
    if value["format"] != "wayrill-user-sets"
        || value["version"] != 1
        || value["sets"].as_array().is_none_or(|sets| sets.len() > 512)
    {
        return Err(error("The user library format is invalid."));
    }
    Ok(())
}
fn crypt(input: &[u8], protect: bool) -> Result<Vec<u8>> {
    crate::vault::dpapi::crypt(input, protect).map_err(|_| error(if protect {
        "Windows could not protect the user library. The previous file was kept."
    } else {
        "Windows could not unlock the user library with this Windows account; the existing file was kept."
    }))
}
fn atomic_write(path: &Path, bytes: &[u8]) -> Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| error("The destination folder is invalid."))?;
    let temporary = parent.join(format!(
        ".wayrill-{}-{}.tmp",
        std::process::id(),
        NEXT_FILE.fetch_add(1, Ordering::Relaxed)
    ));
    let mut created = false;
    let result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)?;
        created = true;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        crate::file_move::Publish::Replace.commit(&temporary, path)
    })();
    if result.is_err() && created {
        let _ = fs::remove_file(&temporary);
    }
    result.map_err(|_| error("Cannot save this file. The previous file was kept."))
}
fn load_from(path: &Path) -> Result<Option<String>> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(error("Cannot read the saved user library.")),
    };
    let mut bytes = Vec::new();
    file.take((MAX_LIBRARY + 65537) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| error("Cannot read the saved user library."))?;
    if bytes.len() > MAX_LIBRARY + 65536 {
        return Err(error("The saved user library is too large."));
    }
    let plaintext = crypt(&bytes, false)?;
    let text =
        String::from_utf8(plaintext).map_err(|_| error("The saved user library is not UTF-8."))?;
    valid_library(&text)?;
    Ok(Some(text))
}
fn save_to(path: &Path, text: String) -> Result<()> {
    valid_library(&text)?;
    let mut plaintext = text.into_bytes();
    let encrypted = crypt(&plaintext, true);
    crate::vault::dpapi::clear(&mut plaintext);
    let encrypted = encrypted?;
    fs::create_dir_all(
        path.parent()
            .ok_or_else(|| error("The library folder is invalid."))?,
    )
    .map_err(|_| error("Cannot create the user library folder."))?;
    atomic_write(path, &encrypted)
}
pub fn load() -> Result<Option<String>> {
    let _guard = STORE
        .lock()
        .map_err(|_| error("The user library is busy. Restart the app."))?;
    load_from(
        &crate::app_data::readable("user-sets.dpapi")
            .ok_or_else(|| error("Windows did not provide a local user folder."))?,
    )
}
pub fn save(text: String) -> Result<()> {
    let _guard = STORE
        .lock()
        .map_err(|_| error("The user library is busy. Restart the app."))?;
    let location = path()?;
    // A corrupt/inaccessible library must never be replaced by an empty new one.
    load_from(&location)?;
    save_to(&location, text)
}
pub fn export(filename: &str, text: &str, owner: usize) -> Result<bool> {
    if text.len() > MAX_EXPORT
        || !filename.ends_with(".json")
        || filename.len() > 128
        || !filename
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err(error("The JSON export is invalid or exceeds 16 MiB."));
    }
    let _: serde_json::Value =
        serde_json::from_str(text).map_err(|_| error("Cannot export invalid JSON."))?;
    let mut output = crate::win_size::path_buffer();
    let initial: Vec<u16> = filename.encode_utf16().collect();
    output[..initial.len()].copy_from_slice(&initial);
    let filter: Vec<u16> = "JSON files (*.json)\0*.json\0\0".encode_utf16().collect();
    let extension: Vec<u16> = "json\0".encode_utf16().collect();
    let mut dialog = OPENFILENAMEW {
        lStructSize: crate::win_size::of::<OPENFILENAMEW>(),
        hwndOwner: owner as _,
        lpstrFile: output.as_mut_ptr(),
        nMaxFile: crate::win_size::PATH_CAPACITY,
        lpstrFilter: filter.as_ptr(),
        lpstrDefExt: extension.as_ptr(),
        Flags: OFN_EXPLORER
            | OFN_OVERWRITEPROMPT
            | OFN_PATHMUSTEXIST
            | OFN_NOCHANGEDIR
            | OFN_DONTADDTORECENT,
        ..Default::default()
    };
    // SAFETY: The size and writable filename capacity match the dialog and buffer. All terminated
    // strings and the double-NUL filter live through the modal call.
    if unsafe { GetSaveFileNameW(&mut dialog) } == 0 {
        // SAFETY: This reads the calling thread’s error immediately after the failed dialog call.
        if unsafe { CommDlgExtendedError() } != 0 {
            return Err(error("The Save dialog could not be opened."));
        }
        return Ok(false);
    }
    let end = output
        .iter()
        .position(|v| *v == 0)
        .ok_or_else(|| error("The selected filename is invalid."))?;
    atomic_write(
        &PathBuf::from(String::from_utf16_lossy(&output[..end])),
        text.as_bytes(),
    )?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    const LIBRARY: &str =
        r#"{"format":"wayrill-user-sets","version":1,"sets":[{"secret":"fictional credential"}]}"#;
    #[test]
    fn dpapi_round_trip_and_corruption_fail_closed() {
        let encrypted = crypt(LIBRARY.as_bytes(), true).unwrap();
        assert!(!encrypted.windows(10).any(|part| part == b"fictional "));
        assert_eq!(crypt(&encrypted, false).unwrap(), LIBRARY.as_bytes());
        let mut damaged = encrypted;
        let last = damaged.len() - 1;
        damaged[last] ^= 1;
        assert!(crypt(&damaged, false).is_err());
    }
    #[test]
    fn saves_atomically_and_rejects_malformed_data_without_replacing_file() {
        let folder = std::env::temp_dir().join(format!("wayrill-users-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        let path = folder.join("Пользователи.dpapi");
        assert!(load_from(&path).unwrap().is_none());
        save_to(&path, LIBRARY.into()).unwrap();
        let before = fs::read(&path).unwrap();
        assert!(save_to(&path, "{}".into()).is_err());
        assert_eq!(fs::read(&path).unwrap(), before);
        let empty = r#"{"format":"wayrill-user-sets","version":1,"sets":[]}"#;
        save_to(&path, empty.into()).unwrap();
        assert_eq!(load_from(&path).unwrap().unwrap(), empty);
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);
        fs::remove_file(path).unwrap();
        fs::remove_dir(folder).unwrap();
    }
}
