use std::{
    io,
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::Path,
};
use windows_sys::Win32::{
    Foundation::{ERROR_CANCELLED, HWND, WAIT_OBJECT_0},
    System::{
        SystemInformation::GetSystemDirectoryW,
        Threading::{GetExitCodeProcess, WaitForSingleObject, INFINITE},
    },
    UI::Shell::{
        ShellExecuteExW, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS,
        SHELLEXECUTEINFOW,
    },
};

pub fn launch(hwnd: HWND, path: &Path, arguments: &str, show: i32) -> Result<OwnedHandle, String> {
    let executable: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let parameters: Vec<u16> = arguments.encode_utf16().chain(Some(0)).collect();
    const CAPACITY: u32 = 260;
    let mut working_directory = [0u16; CAPACITY as usize];
    // SAFETY: The directory buffer holds CAPACITY UTF-16 units.
    let length = unsafe { GetSystemDirectoryW(working_directory.as_mut_ptr(), CAPACITY) };
    if length == 0 || length as usize >= working_directory.len() {
        return Err("Could not locate the Windows system directory.".into());
    }
    let mut info = SHELLEXECUTEINFOW {
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI,
        hwnd,
        lpVerb: windows::core::w!("runas").as_ptr(),
        lpFile: executable.as_ptr(),
        lpParameters: parameters.as_ptr(),
        lpDirectory: working_directory.as_ptr(),
        nShow: show,
        ..Default::default()
    };
    info.cbSize = crate::win_size::of_val(&info);
    // SAFETY: cbSize matches info and SEE_MASK_NOASYNC keeps the shell’s use of the
    // terminated strings within their lifetimes.
    if unsafe { ShellExecuteExW(&mut info) } == 0 {
        let error = io::Error::last_os_error();
        return Err(if error.raw_os_error() == Some(ERROR_CANCELLED as i32) {
            "Administrator approval was cancelled.".into()
        } else {
            format!("Windows could not start the elevated process. {error}")
        });
    }
    if info.hProcess.is_null() {
        return Err("Windows did not return an elevated process handle.".into());
    }
    // SAFETY: SEE_MASK_NOCLOSEPROCESS transfers the non-null process handle to this owner.
    Ok(unsafe { OwnedHandle::from_raw_handle(info.hProcess) })
}

pub fn wait_for_exit(process: OwnedHandle) -> io::Result<u32> {
    let process = process.as_raw_handle();
    let mut code = 0;
    // SAFETY: The OwnedHandle lives through the wait and code is a writable DWORD.
    if unsafe {
        WaitForSingleObject(process, INFINITE) != WAIT_OBJECT_0
            || GetExitCodeProcess(process, &mut code) == 0
    } {
        return Err(io::Error::last_os_error());
    }
    Ok(code)
}
