//! Per-process timezone override. System timezone and UTC remain unchanged.
// The two exports can have different addresses. Each wrapper must forward
// through its own slot even when both exports use the same implementation.
macro_rules! pair {
    ($slot:ident, $kernel:ident, $base:ident, ($($arg:ident: $ty:ty),*) -> $ret:ty, $body:ident) => {
        static $slot: HookPair = hook_pair();
        unsafe extern "system" fn $kernel($($arg: $ty),*) -> $ret {
            // SAFETY: The wrapper passes the original ABI arguments and the
            // first export's call-through, published before it became reachable.
            unsafe { $body($($arg),*, $slot[0].load(Ordering::Acquire)) }
        }
        unsafe extern "system" fn $base($($arg: $ty),*) -> $ret {
            // SAFETY: The same ABI is used for the separate KernelBase slot.
            unsafe { $body($($arg),*, $slot[1].load(Ordering::Acquire)) }
        }
    };
}

mod conversion;
mod policy;
mod registry;
mod startup;
#[path = "../../win_size.rs"]
mod win_size;
mod zone;
use policy::Policy;
use std::{
    ffi::c_void,
    mem, ptr,
    sync::{
        atomic::{AtomicBool, AtomicPtr, Ordering},
        Mutex, OnceLock, RwLock, TryLockError,
    },
};
use windows_sys::Win32::{
    Foundation::*,
    System::{
        Diagnostics::ToolHelp::*,
        LibraryLoader::*,
        Memory::*,
        SystemInformation::GetSystemTime,
        SystemServices::{TIME_ZONE_ID_DAYLIGHT, TIME_ZONE_ID_STANDARD, TIME_ZONE_ID_UNKNOWN},
        Threading::*,
        Time::*,
    },
};

#[link(name = "detours", kind = "static")]
unsafe extern "system" {
    fn DetourTransactionBegin() -> i32;
    fn DetourTransactionAbort() -> i32;
    fn DetourTransactionCommit() -> i32;
    fn DetourAttachEx(
        target: *mut *mut c_void,
        replacement: *mut c_void,
        trampoline: *mut *mut c_void,
        real_target: *mut *mut c_void,
        real_detour: *mut *mut c_void,
    ) -> i32;
    fn DetourUpdateThread(thread: HANDLE) -> i32;
}
// Microsoft Detours allocates transaction entries with MSVC operator new while
// previously enrolled threads are suspended. Use a private heap so these calls
// cannot wait on the browser's CRT/process heap.
#[link(
    name = "wayrill-detours-allocator",
    kind = "static",
    modifiers = "+whole-archive"
)]
extern "C" {}
static DETOURS_HEAP: OnceLock<usize> = OnceLock::new();
#[no_mangle]
extern "C" fn wayrill_detours_alloc(size: usize) -> *mut c_void {
    // SAFETY: HeapCreate takes scalar defaults and returns a process-local serialized heap retained
    // for the lifetime of this DLL.
    let heap = *DETOURS_HEAP.get_or_init(|| unsafe { HeapCreate(0, 0, 0) as usize });
    if heap == 0 {
        return ptr::null_mut();
    }
    // SAFETY: The non-null private heap stays live. Allocation uses its default synchronization.
    unsafe { HeapAlloc(heap as HANDLE, 0, size) }
}
#[no_mangle]
extern "C" fn wayrill_detours_free(value: *mut c_void) {
    if let Some(heap) = DETOURS_HEAP.get() {
        if !value.is_null() {
            // SAFETY: The paired native allocator returns each non-null allocation to its original
            // private heap exactly once.
            unsafe {
                HeapFree(*heap as HANDLE, 0, value);
            }
        }
    }
}
#[derive(Clone, Copy)]
struct State {
    zone: Option<DYNAMIC_TIME_ZONE_INFORMATION>,
    revision: u64,
}
static STATE: RwLock<State> = RwLock::new(State {
    zone: None,
    revision: 0,
});
static INSTALL: Mutex<bool> = Mutex::new(false);
static REFRESH_NAME: AtomicBool = AtomicBool::new(false);
type Dynamic = unsafe extern "system" fn(*mut DYNAMIC_TIME_ZONE_INFORMATION) -> u32;
type Zone = unsafe extern "system" fn(*mut TIME_ZONE_INFORMATION) -> u32;
type HookPair = [AtomicPtr<c_void>; 2];
const fn hook_pair() -> HookPair {
    [const { AtomicPtr::new(ptr::null_mut()) }; 2]
}
pair!(DYNAMIC, dynamic_kernel, dynamic_base, (out: *mut DYNAMIC_TIME_ZONE_INFORMATION) -> u32, dynamic);
pair!(ZONE, zone_kernel, zone_base, (out: *mut TIME_ZONE_INFORMATION) -> u32, zone);
pair!(LOCAL, local_kernel, local_base, (out: *mut SYSTEMTIME) -> (), local_time);
type Local = unsafe extern "system" fn(*mut SYSTEMTIME);
unsafe fn local_time(out: *mut SYSTEMTIME, original: *mut c_void) {
    if let Some(value) = selected() {
        if !out.is_null() {
            // SAFETY: The caller supplies a writable SYSTEMTIME and it is distinct from the local
            // UTC and zone values.
            unsafe {
                let mut utc = SYSTEMTIME::default();
                GetSystemTime(&mut utc);
                SystemTimeToTzSpecificLocalTimeEx(&value, &utc, out);
            }
        }
    } else {
        // SAFETY: The published GetLocalTime slot matches Local and receives the original output
        // pointer.
        unsafe {
            mem::transmute::<*mut c_void, Local>(original)(out);
        }
    }
}

fn selected() -> Option<DYNAMIC_TIME_ZONE_INFORMATION> {
    STATE.read().unwrap_or_else(|e| e.into_inner()).zone
}
// Observe one instant for both the year-specific rules and the DST flag.
fn current_zone(value: &DYNAMIC_TIME_ZONE_INFORMATION) -> Option<(TIME_ZONE_INFORMATION, u32)> {
    let mut utc = SYSTEMTIME::default();
    let mut local = SYSTEMTIME::default();
    let mut year = TIME_ZONE_INFORMATION::default();
    let mut u = FILETIME::default();
    let mut l = FILETIME::default();
    // SAFETY: All input and output structures are distinct and live for the
    // calls. Only use converted values after the preceding call succeeded.
    unsafe {
        GetSystemTime(&mut utc);
        if SystemTimeToTzSpecificLocalTimeEx(value, &utc, &mut local) == 0
            || GetTimeZoneInformationForYear(local.wYear, value, &mut year) == 0
        {
            return None;
        }
        if year.DaylightDate.wMonth == 0 {
            return Some((year, TIME_ZONE_ID_UNKNOWN));
        }
        if SystemTimeToFileTime(&utc, &mut u) == 0 || SystemTimeToFileTime(&local, &mut l) == 0 {
            return None;
        }
    }
    let ticks = |v: FILETIME| ((v.dwHighDateTime as i64) << 32) | v.dwLowDateTime as i64;
    let bias = (ticks(u) - ticks(l)) / 600_000_000;
    let state = if bias == year.Bias as i64 + year.DaylightBias as i64 {
        TIME_ZONE_ID_DAYLIGHT
    } else {
        TIME_ZONE_ID_STANDARD
    };
    Some((year, state))
}

fn classify(value: DYNAMIC_TIME_ZONE_INFORMATION) -> u32 {
    current_zone(&value).map_or(TIME_ZONE_ID_INVALID, |(_, state)| state)
}

fn invalid_parameter() {
    // SAFETY: SetLastError updates only the current thread's scalar error code.
    unsafe { SetLastError(ERROR_INVALID_PARAMETER) };
}
unsafe fn dynamic(out: *mut DYNAMIC_TIME_ZONE_INFORMATION, original: *mut c_void) -> u32 {
    if let Some(value) = selected() {
        if out.is_null() {
            invalid_parameter();
            return TIME_ZONE_ID_INVALID;
        }
        // SAFETY: The native caller provided writable space for one dynamic zone and the null case
        // returned above.
        unsafe {
            out.write(value);
        }
        classify(value)
    } else {
        // SAFETY: The slot contains the matching dynamic-zone function and receives the original
        // arguments.
        unsafe { mem::transmute::<*mut c_void, Dynamic>(original)(out) }
    }
}
unsafe fn zone(out: *mut TIME_ZONE_INFORMATION, original: *mut c_void) -> u32 {
    if let Some(value) = selected() {
        if out.is_null() {
            invalid_parameter();
            return TIME_ZONE_ID_INVALID;
        }
        let Some((mut result, state)) = current_zone(&value) else {
            return TIME_ZONE_ID_INVALID;
        };
        // Chromium uses an empty name to re-detect ICU on WM_TIMECHANGE.
        // Other runtimes need real names for zone/abbreviation lookup.
        if REFRESH_NAME.load(Ordering::Relaxed) {
            result.StandardName = [0; 32];
        }
        result.DaylightName = value.DaylightName;
        // SAFETY: The non-null native output holds one TIME_ZONE_INFORMATION.
        unsafe { out.write(result) };
        state
    } else {
        // SAFETY: The published legacy zone slot matches Zone and receives the original output
        // pointer.
        unsafe { mem::transmute::<*mut c_void, Zone>(original)(out) }
    }
}

fn resolve(id: &[u16; 128]) -> Result<DYNAMIC_TIME_ZONE_INFORMATION, u32> {
    let end = id
        .iter()
        .position(|v| *v == 0)
        .ok_or(ERROR_INVALID_PARAMETER)?;
    let id = String::from_utf16(&id[..end]).map_err(|_| ERROR_INVALID_PARAMETER)?;
    zone::resolve(&id)
}
fn legacy_information(value: DYNAMIC_TIME_ZONE_INFORMATION) -> TIME_ZONE_INFORMATION {
    TIME_ZONE_INFORMATION {
        Bias: value.Bias,
        StandardName: value.StandardName,
        StandardDate: value.StandardDate,
        StandardBias: value.StandardBias,
        DaylightName: value.DaylightName,
        DaylightDate: value.DaylightDate,
        DaylightBias: value.DaylightBias,
    }
}
struct Attachment {
    target: *mut c_void,
    replacement: *mut c_void,
    original: &'static AtomicPtr<c_void>,
}
impl Attachment {
    /// # Safety
    /// The current thread owns an open Detours transaction and this attachment
    /// stays in place until that transaction ends.
    unsafe fn queue(&mut self) -> Result<(), u32> {
        let mut trampoline = ptr::null_mut();
        // The pinned x86 and x64 Detours trampolines begin with executable code.
        // SAFETY: The caller owns the open transaction and keeps this attachment stationary. The
        // target and replacement share the same ABI and trampoline is writable.
        let code = unsafe {
            DetourAttachEx(
                &raw mut self.target,
                self.replacement,
                &mut trampoline,
                ptr::null_mut(),
                ptr::null_mut(),
            )
        };
        if code != 0 {
            return Err(code as u32);
        }
        if trampoline.is_null() {
            return Err(ERROR_INVALID_ADDRESS);
        }
        // Commit makes the callback reachable. Publish its call-through first.
        self.original.store(trampoline, Ordering::Release);
        Ok(())
    }
}
fn prepare_pair(
    slots: &'static HookPair,
    module: &str,
    name: &std::ffi::CStr,
    first: *mut c_void,
    second: *mut c_void,
) -> Result<Vec<Attachment>, u32> {
    // SAFETY: The names are terminated and the system modules supplying these borrowed exports
    // remain loaded throughout use.
    let address = |module: &str| unsafe {
        let handle = GetModuleHandleW(wide(module).as_ptr());
        if handle.is_null() {
            return ptr::null_mut();
        }
        GetProcAddress(handle, name.as_ptr().cast()).map_or(ptr::null_mut(), |v| v as *mut c_void)
    };
    let target = address(module);
    if target.is_null() {
        return Err(ERROR_PROC_NOT_FOUND);
    }
    let mut result = vec![Attachment {
        target,
        replacement: first,
        original: &slots[0],
    }];
    let base = address("kernelbase.dll");
    if !base.is_null() && target != base {
        result.push(Attachment {
            target: base,
            replacement: second,
            original: &slots[1],
        });
    }
    Ok(result)
}
fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(Some(0)).collect()
}
struct Handle(HANDLE);
impl Drop for Handle {
    fn drop(&mut self) {
        // SAFETY: Only successful snapshot and thread handles are adopted. Each owner closes once.
        unsafe {
            CloseHandle(self.0);
        }
    }
}
fn install(at_startup: bool) -> Result<(), u32> {
    let mut attachments = prepare_pair(
        &DYNAMIC,
        "kernel32.dll",
        c"GetDynamicTimeZoneInformation",
        dynamic_kernel as *mut c_void,
        dynamic_base as *mut c_void,
    )?;
    attachments.extend(prepare_pair(
        &ZONE,
        "kernel32.dll",
        c"GetTimeZoneInformation",
        zone_kernel as *mut c_void,
        zone_base as *mut c_void,
    )?);
    attachments.extend(prepare_pair(
        &LOCAL,
        "kernel32.dll",
        c"GetLocalTime",
        local_kernel as *mut c_void,
        local_base as *mut c_void,
    )?);
    attachments.extend(conversion::prepare()?);
    attachments.extend(registry::prepare()?);
    // SAFETY: Module names are terminated. The process owns the loaded image
    // and the query uses its export only as a presence check.
    let chromium = unsafe {
        let image = GetModuleHandleW(ptr::null());
        GetProcAddress(image, c"IsSandboxedProcess".as_ptr().cast()).is_some()
            || !GetModuleHandleW(wide("libcef.dll").as_ptr()).is_null()
            || !GetModuleHandleW(wide("Qt6WebEngineCore.dll").as_ptr()).is_null()
            || !GetModuleHandleW(wide("Qt5WebEngineCore.dll").as_ptr()).is_null()
    };
    REFRESH_NAME.store(!at_startup && chromium, Ordering::Relaxed);
    let mut threads = Vec::new();
    // At process startup the loader serializes DLL initialization. Enrolling
    // other threads here could suspend one that is waiting for the loader.
    if !at_startup {
        // SAFETY: The snapshot owns each enumeration call. The sized thread
        // record is writable and any opened thread handles move into threads.
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
            if snapshot == INVALID_HANDLE_VALUE {
                return Err(GetLastError());
            }
            let snapshot = Handle(snapshot);
            let mut item = THREADENTRY32 {
                dwSize: crate::win_size::of::<THREADENTRY32>(),
                ..Default::default()
            };
            if Thread32First(snapshot.0, &mut item) == 0 {
                return Err(GetLastError());
            }
            loop {
                if item.th32OwnerProcessID == GetCurrentProcessId()
                    && item.th32ThreadID != GetCurrentThreadId()
                {
                    let thread = OpenThread(
                        THREAD_SUSPEND_RESUME
                            | THREAD_GET_CONTEXT
                            | THREAD_SET_CONTEXT
                            | THREAD_QUERY_INFORMATION,
                        0,
                        item.th32ThreadID,
                    );
                    if !thread.is_null() {
                        threads.push(Handle(thread));
                    } else if GetLastError() != ERROR_INVALID_PARAMETER {
                        return Err(GetLastError());
                    }
                }
                if Thread32Next(snapshot.0, &mut item) == 0 {
                    let error = GetLastError();
                    if error != ERROR_NO_MORE_FILES {
                        return Err(error);
                    }
                    break;
                }
            }
        }
    }
    // Initialize the private allocator before suspending any browser thread.
    let warmup = wayrill_detours_alloc(1);
    if warmup.is_null() {
        return Err(ERROR_NOT_ENOUGH_MEMORY);
    }
    wayrill_detours_free(warmup);
    // SAFETY: This thread begins and finishes the transaction. The complete
    // attachment vector is never resized while queued and the thread handles
    // remain open through commit or abort.
    unsafe {
        let code = DetourTransactionBegin();
        if code != 0 {
            return Err(code as u32);
        }
        let mut transaction = || -> Result<(), u32> {
            let check = |code: i32| if code == 0 { Ok(()) } else { Err(code as u32) };
            for hook in &mut attachments {
                hook.queue()?;
            }
            for thread in &threads {
                check(DetourUpdateThread(thread.0))?;
            }
            Ok(())
        };
        if let Err(error) = transaction() {
            DetourTransactionAbort();
            return Err(error);
        }
        let code = DetourTransactionCommit();
        if code != 0 {
            return Err(code as u32);
        }
        Ok(())
    }
}
/// # Safety
/// Called by the bridge with a live, initialized Policy argument. Its allocation
/// remains valid until this exported thread entry returns.
#[no_mangle]
pub unsafe extern "system" fn WayrillTimezoneApply(input: *mut c_void) -> u32 {
    if input.is_null() {
        return ERROR_INVALID_PARAMETER;
    }
    // SAFETY: The exported entry contract supplies an aligned Policy allocation valid for the whole
    // call.
    let policy = unsafe { &*input.cast::<Policy>() };
    if policy.version != 1 || policy.enabled > 1 || policy.zone[127] != 0 {
        return ERROR_INVALID_PARAMETER;
    }
    // A timed-out remote call may still be installing the hook. Retrying must
    // not leave another browser thread waiting behind it on each alarm tick.
    let mut installed = match INSTALL.try_lock() {
        Ok(guard) => guard,
        Err(TryLockError::Poisoned(error)) => error.into_inner(),
        Err(TryLockError::WouldBlock) => return ERROR_BUSY,
    };
    let current = *STATE.read().unwrap_or_else(|e| e.into_inner());
    if policy.revision < current.revision {
        return ERROR_REVISION_MISMATCH;
    }
    if policy.revision == current.revision && (policy.enabled == 1) == current.zone.is_some() {
        return ERROR_SUCCESS;
    }
    let next = if policy.enabled == 1 {
        match resolve(&policy.zone) {
            Ok(value) => Some(value),
            Err(error) => return error,
        }
    } else {
        None
    };
    if !*installed && next.is_some() {
        let mut module = ptr::null_mut();
        // SAFETY: FROM_ADDRESS treats this function address as a module location. The output slot
        // is writable and PIN keeps the image resident.
        if unsafe {
            GetModuleHandleExW(
                GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_PIN,
                WayrillTimezoneApply as *const u16,
                &mut module,
            )
        } == 0
        {
            // SAFETY: Read this thread’s last error immediately after the failed module lookup.
            return unsafe { GetLastError() };
        }
        if let Err(error) = install(false) {
            return error;
        }
        *installed = true;
    }
    *STATE.write().unwrap_or_else(|e| e.into_inner()) = State {
        zone: next,
        revision: policy.revision,
    };
    ERROR_SUCCESS
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn publishes_the_callable_trampoline_before_commit() {
        unsafe extern "system" {
            fn DetourDetach(target: *mut *mut c_void, replacement: *mut c_void) -> i32;
        }
        static ORIGINAL: AtomicPtr<c_void> = AtomicPtr::new(ptr::null_mut());
        #[inline(never)]
        extern "system" fn fixture(input: u32) -> u32 {
            std::hint::black_box(input).wrapping_add(1)
        }
        extern "system" fn replacement(input: u32) -> u32 {
            let original = ORIGINAL.load(Ordering::Acquire);
            // SAFETY: The test publishes the fixture’s exact system signature before replacement
            // can be called.
            let original =
                unsafe { mem::transmute::<*mut c_void, extern "system" fn(u32) -> u32>(original) };
            original(input).wrapping_add(10)
        }
        let mut hook = Attachment {
            target: fixture as *mut c_void,
            replacement: replacement as *mut c_void,
            original: &ORIGINAL,
        };
        let call = std::hint::black_box(fixture as extern "system" fn(u32) -> u32);
        // SAFETY: Only this test calls the fixture. The hook stays in place through
        // both transactions and its replacement uses the same ABI.
        unsafe {
            assert_eq!(DetourTransactionBegin(), 0);
            if let Err(error) = hook.queue() {
                DetourTransactionAbort();
                panic!("Could not attach test detour: {error}");
            }
            let published = ORIGINAL.load(Ordering::Acquire);
            assert_eq!(DetourTransactionCommit(), 0);
            let committed = hook.target;
            let result = call(7);
            assert_eq!(DetourTransactionBegin(), 0);
            let error = DetourDetach(&raw mut hook.target, hook.replacement);
            if error != 0 {
                DetourTransactionAbort();
                panic!("Could not detach test detour: {error}");
            }
            assert_eq!(DetourTransactionCommit(), 0);
            assert_eq!(published, committed);
            assert_eq!(result, 18);
            assert_eq!(call(7), 8);
        }
    }
}
