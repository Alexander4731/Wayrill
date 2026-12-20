//! Alias changes use the same NCI entry point as the packaged Wintun API, but
//! without Wintun's fallback that renames a foreign namesake. Ownership is
//! verified by adapters.rs before calling this module.
use super::{guid_luid, invalid};
use crate::native;
use std::ptr;
use wayrill_protocol::{ApiError, Result};
use windows_sys::{
    core::GUID,
    Win32::{Foundation::*, NetworkManagement::IpHelper::*, System::LibraryLoader::*},
};

pub(super) fn ensure_name_available(name: &str, owned: Option<&str>) -> Result<()> {
    let luid = match super::alias_luid(name) {
        Ok(luid) => luid,
        Err(ERROR_FILE_NOT_FOUND | ERROR_NOT_FOUND | ERROR_INVALID_PARAMETER) => return Ok(()),
        Err(code) => return Err(super::interface_error("Check TUN name availability", code)),
    };
    if owned
        .and_then(|id| guid_luid(id).ok())
        .is_some_and(|ours| super::luid_id(ours) == super::luid_id(luid))
    {
        return Ok(());
    }
    Err(invalid(format!("An adapter named '{name}' already exists. Choose a different adapter name; Wayrill will not rename or use it.")))
}
struct Nci(HMODULE);
impl Drop for Nci {
    fn drop(&mut self) {
        // SAFETY: Nci owns the loader reference until the last use of the rename export.
        unsafe {
            FreeLibrary(self.0);
        }
    }
}
pub(super) fn rename_adapter(id: &str, name: &str) -> Result<()> {
    ensure_name_available(name, Some(id))?;
    let luid = guid_luid(id)?;
    if super::alias(&luid)? == name {
        return Ok(());
    }
    let mut guid = GUID::default();
    // SAFETY: The owned adapter LUID is initialized and the GUID output is writable.
    let code = unsafe { ConvertInterfaceLuidToGuid(&luid, &mut guid) };
    if code != 0 {
        return Err(ApiError::io(
            "Read owned TUN GUID",
            std::io::Error::from_raw_os_error(code as i32),
        ));
    }
    // SAFETY: The terminated library name resolves only in System32. The optional file handle is
    // null.
    let module = unsafe {
        LoadLibraryExW(
            native::wide("nci.dll").as_ptr(),
            ptr::null_mut(),
            LOAD_LIBRARY_SEARCH_SYSTEM32,
        )
    };
    if module.is_null() {
        return Err(native::os_error("Load Windows adapter naming API"));
    }
    let module = Nci(module);
    // SAFETY: The System32 NciSetConnectionName export takes a GUID and a UTF-16 name using the
    // system calling convention. Nci keeps the module loaded.
    let rename: unsafe extern "system" fn(*const GUID, *const u16) -> u32 = unsafe {
        std::mem::transmute(
            GetProcAddress(module.0, c"NciSetConnectionName".as_ptr().cast())
                .ok_or_else(|| invalid("Windows adapter naming API is unavailable."))?,
        )
    };
    // SAFETY: The verified GUID and terminated name are live while invoking the loaded export.
    let code = unsafe { rename(&guid, native::wide(name).as_ptr()) };
    if code != 0 {
        return Err(ApiError::io(
            "Rename owned TUN",
            std::io::Error::from_raw_os_error(code as i32),
        ));
    }
    if super::alias(&luid)? != name {
        return Err(invalid("The owned adapter name did not update."));
    }
    Ok(())
}
