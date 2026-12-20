//! Current-user DPAPI. The only bytes that escape are owned by Rust.
use std::{io, ptr};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    },
};

pub(crate) fn clear(bytes: &mut [u8]) {
    for byte in bytes {
        // SAFETY: Each byte is exclusively borrowed. A volatile store keeps the wipe
        // observable even when the allocation is about to be freed.
        unsafe { ptr::write_volatile(byte, 0) };
    }
}

pub(crate) fn crypt(bytes: &[u8], encrypt: bool) -> io::Result<Vec<u8>> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes
            .len()
            .try_into()
            .map_err(|_| io::ErrorKind::InvalidInput)?,
        pbData: bytes.as_ptr().cast_mut(),
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    // SAFETY: Both APIs read the input synchronously despite the mutable pointer in
    // DATA_BLOB. The length matches the slice and no optional pointers are retained.
    let ok = unsafe {
        if encrypt {
            CryptProtectData(
                &input,
                ptr::null(),
                ptr::null(),
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                ptr::null_mut(),
                ptr::null(),
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        }
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    let copied = if output.cbData == 0 {
        Vec::new()
    } else {
        // SAFETY: On success DPAPI transfers a unique allocation of cbData initialized
        // bytes. Only borrow it when nonempty and end the borrow before LocalFree.
        let data = unsafe { std::slice::from_raw_parts_mut(output.pbData, output.cbData as usize) };
        let copy = data.to_vec();
        if !encrypt {
            clear(data);
        }
        copy
    };
    // SAFETY: This is the original DPAPI pointer (or null), released exactly once.
    unsafe { LocalFree(output.pbData.cast()) };
    Ok(copied)
}
