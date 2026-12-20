use std::{ffi::OsStr, os::windows::ffi::OsStrExt, ptr};
use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};

pub(crate) const RELEASES: &str = "https://github.com/eliotcougar/Wayrill/releases";

#[tauri::command]
pub fn open_release_page(tag: Option<String>) -> Result<(), String> {
    let page = match tag {
        None => RELEASES.to_owned(),
        Some(tag) => {
            let version = tag.strip_prefix('v').unwrap_or(&tag);
            if tag.len() > 256
                || !version.starts_with(|c: char| c.is_ascii_digit())
                || !version
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b".-+".contains(&c))
            {
                return Err("Invalid Wayrill release tag.".into());
            }
            format!("{RELEASES}/tag/{tag}")
        }
    };
    open(page.as_ref(), "the GitHub release page")
}

// Only called with app-owned directories or validated release URLs. Pass the
// target directly to the shell, without Explorer's command-line parsing.
pub(crate) fn open(target: &OsStr, description: &str) -> Result<(), String> {
    let target: Vec<u16> = target.encode_wide().chain(Some(0)).collect();
    // SAFETY: The open verb and target are terminated and live through the call. The remaining
    // optional pointers are null.
    let result = unsafe {
        ShellExecuteW(
            ptr::null_mut(),
            windows::core::w!("open").as_ptr(),
            target.as_ptr(),
            ptr::null(),
            ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    if result as isize <= 32 {
        return Err(format!(
            "Windows could not open {description} (shell error {}).",
            result as isize
        ));
    }
    Ok(())
}
