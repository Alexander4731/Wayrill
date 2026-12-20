//! Publish a staged file without falling back to a copy across volumes.
use std::{io, os::windows::ffi::OsStrExt, path::Path};
use windows_sys::Win32::Storage::FileSystem::{
    MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
};

pub enum Publish {
    CreateOnly,
    Replace,
}

impl Publish {
    pub fn commit(self, staged: &Path, destination: &Path) -> io::Result<()> {
        fn path(value: &Path) -> io::Result<Vec<u16>> {
            let mut units = value.as_os_str().encode_wide().collect::<Vec<_>>();
            if units.contains(&0) {
                return Err(io::ErrorKind::InvalidInput.into());
            }
            units.push(0);
            Ok(units)
        }
        let staged = path(staged)?;
        let destination = path(destination)?;
        let flags = match self {
            Self::CreateOnly => MOVEFILE_WRITE_THROUGH,
            Self::Replace => MOVEFILE_WRITE_THROUGH | MOVEFILE_REPLACE_EXISTING,
        };
        // SAFETY: Both terminated UTF-16 paths remain live for the synchronous move.
        if unsafe { MoveFileExW(staged.as_ptr(), destination.as_ptr(), flags) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
}
