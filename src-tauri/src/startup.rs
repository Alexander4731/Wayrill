use serde::{Deserialize, Serialize};
use std::io::{self, ErrorKind};
use winreg::{
    enums::{HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_SET_VALUE},
    RegKey,
};

pub(crate) const TRAY_ARG: &str = "--restore-window=tray";
const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const NAME: &str = "Wayrill";

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum LoginMode {
    Off,
    Window,
    Tray,
}

// The current user's Run value is the only copy of this preference. The service
// owns boot routing independently and can be offline while this is changed.
fn registration(mode: Option<LoginMode>) -> io::Result<LoginMode> {
    let hive = RegKey::predef(HKEY_CURRENT_USER);
    let exe = std::env::current_exe()?;
    let exe = exe
        .to_str()
        .ok_or_else(|| io::Error::other("Invalid Wayrill path."))?;
    let window = format!("\"{exe}\"");
    let tray = format!("{window} {TRAY_ARG}");
    let value = hive
        .open_subkey_with_flags(RUN, KEY_QUERY_VALUE)
        .and_then(|key| key.get_value::<String, _>(NAME));
    let current = match value {
        Ok(value) if value.eq_ignore_ascii_case(&window) => LoginMode::Window,
        Ok(value) if value.eq_ignore_ascii_case(&tray) => LoginMode::Tray,
        Ok(_) => {
            return Err(io::Error::other(
                "Another command already uses the Wayrill startup entry.",
            ))
        }
        Err(error) if error.kind() == ErrorKind::NotFound => LoginMode::Off,
        Err(error) => return Err(error),
    };
    let Some(next) = mode.filter(|m| *m != current) else {
        return Ok(current);
    };
    match next {
        LoginMode::Off => hive
            .open_subkey_with_flags(RUN, KEY_SET_VALUE)?
            .delete_value(NAME)?,
        LoginMode::Window | LoginMode::Tray => {
            let (key, _) = hive.create_subkey_with_flags(RUN, KEY_SET_VALUE)?;
            key.set_value(
                NAME,
                if next == LoginMode::Tray {
                    &tray
                } else {
                    &window
                },
            )?;
        }
    }
    Ok(next)
}

#[tauri::command]
pub(crate) fn desktop_startup(mode: Option<LoginMode>) -> Result<LoginMode, String> {
    registration(mode).map_err(|error| format!("Windows sign-in settings: {error}"))
}
