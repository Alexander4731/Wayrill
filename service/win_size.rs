//! Fixed-size Windows ABI values. Variable-size buffers check their actual
//! lengths at the call site.

/// UTF-16 code units including the terminating NUL.
pub(crate) const PATH_CAPACITY: u32 = 32768;

pub(crate) fn path_buffer() -> Vec<u16> {
    vec![0; PATH_CAPACITY as usize]
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "The compile-time assertion covers every concrete type, including static initializers."
)]
pub(crate) const fn of<T>() -> u32 {
    const {
        let size = std::mem::size_of::<T>();
        assert!(size as u64 <= u32::MAX as u64);
        size as u32
    }
}

pub(crate) const fn of_val<T>(_: &T) -> u32 {
    of::<T>()
}
