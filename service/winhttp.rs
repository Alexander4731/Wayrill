//! Synchronous, single-hop GETs. Callers own URL validation, redirects and body limits.
use std::{ffi::c_void, io, ptr};
use windows_sys::Win32::Networking::WinHttp::*;

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

struct Handle(*mut c_void);

impl Handle {
    fn checked(raw: *mut c_void) -> io::Result<Self> {
        if raw.is_null() {
            Err(io::Error::last_os_error())
        } else {
            Ok(Self(raw))
        }
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        // SAFETY: Each successful WinHTTP open is adopted once and closed after its children.
        unsafe { WinHttpCloseHandle(self.0) };
    }
}

pub enum Subscription {
    Regular,
    Pool,
}

pub struct Session {
    handle: Handle,
}

pub struct Response<'a> {
    // Drop in dependency order. The session can be reused across manual redirects.
    request: Handle,
    _connection: Handle,
    _session: &'a Session,
    pub status: u32,
}

impl Session {
    pub fn open(agent: &str, proxy: Option<&str>) -> io::Result<Self> {
        let proxy = proxy.map(wide);
        let access = if proxy.is_some() {
            WINHTTP_ACCESS_TYPE_NAMED_PROXY
        } else {
            WINHTTP_ACCESS_TYPE_NO_PROXY
        };
        // SAFETY: The agent and optional proxy are terminated. Flags select synchronous I/O.
        let session = Handle::checked(unsafe {
            WinHttpOpen(
                wide(agent).as_ptr(),
                access,
                proxy.as_ref().map_or(ptr::null(), |p| p.as_ptr()),
                ptr::null(),
                0,
            )
        })?;
        // SAFETY: session owns the live session handle and all timeouts are scalar milliseconds.
        if unsafe { WinHttpSetTimeouts(session.0, 10000, 10000, 10000, 10000) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Self { handle: session })
    }

    /// Plain file requests disable Windows authentication. Subscription
    /// requests opt into gzip and apply their own authentication policy.
    pub fn get(
        &self,
        url: &url::Url,
        headers: &str,
        subscription: Option<Subscription>,
    ) -> io::Result<Response<'_>> {
        let host = url.host_str().ok_or(io::ErrorKind::InvalidInput)?;
        let port = url
            .port_or_known_default()
            .ok_or(io::ErrorKind::InvalidInput)?;
        // SAFETY: The session outlives this connection and the host is terminated.
        let connection = Handle::checked(unsafe {
            WinHttpConnect(self.handle.0, wide(host).as_ptr(), port, 0)
        })?;
        let path = &url[url::Position::BeforePath..url::Position::AfterQuery];
        let flags = if url.scheme() == "https" {
            WINHTTP_FLAG_SECURE
        } else {
            0
        };
        // SAFETY: The connection stays open through request drop. Verb and path are
        // terminated and the optional version, referrer and accept list are null.
        let request = Handle::checked(unsafe {
            WinHttpOpenRequest(
                connection.0,
                wide("GET").as_ptr(),
                wide(path).as_ptr(),
                ptr::null(),
                ptr::null(),
                ptr::null(),
                flags,
            )
        })?;

        // Never let WinHTTP forward credentials to a redirect destination.
        let option = |id, value: u32| -> io::Result<()> {
            // SAFETY: Only the DWORD options below use this closure. WinHTTP copies
            // one live u32 synchronously, before sending the request.
            if unsafe {
                WinHttpSetOption(
                    request.0,
                    id,
                    (&value as *const u32).cast(),
                    crate::win_size::of_val(&value),
                )
            } == 0
            {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        };
        option(
            WINHTTP_OPTION_REDIRECT_POLICY,
            WINHTTP_OPTION_REDIRECT_POLICY_NEVER,
        )?;
        match subscription {
            None => option(
                WINHTTP_OPTION_DISABLE_FEATURE,
                WINHTTP_DISABLE_AUTHENTICATION,
            )?,
            Some(kind) => {
                option(
                    WINHTTP_OPTION_DECOMPRESSION,
                    WINHTTP_DECOMPRESSION_FLAG_GZIP,
                )?;
                if matches!(kind, Subscription::Pool) {
                    option(
                        WINHTTP_OPTION_AUTOLOGON_POLICY,
                        WINHTTP_AUTOLOGON_SECURITY_LEVEL_HIGH,
                    )?;
                }
            }
        }

        let headers = wide(headers);
        let len = u32::try_from(headers.len() - 1).map_err(|_| io::ErrorKind::InvalidInput)?;
        // SAFETY: The header count excludes the terminator. No body is supplied.
        // Both calls are synchronous and use the same live request in order.
        unsafe {
            if WinHttpSendRequest(request.0, headers.as_ptr(), len, ptr::null(), 0, 0, 0) == 0
                || WinHttpReceiveResponse(request.0, ptr::null_mut()) == 0
            {
                return Err(io::Error::last_os_error());
            }
        }
        let mut status = 0u32;
        let mut size = crate::win_size::of_val(&status);
        // SAFETY: The numeric status query writes one DWORD to the matching output.
        if unsafe {
            WinHttpQueryHeaders(
                request.0,
                WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                ptr::null(),
                (&mut status as *mut u32).cast(),
                &mut size,
                ptr::null_mut(),
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(Response {
            request,
            _connection: connection,
            _session: self,
            status,
        })
    }
}

impl Response<'_> {
    pub fn header(&self, header: u32, buffer: &mut [u16]) -> Option<String> {
        let mut size = u32::try_from(std::mem::size_of_val(buffer)).ok()?;
        if !matches!(header, WINHTTP_QUERY_ETAG | WINHTTP_QUERY_LOCATION) || buffer.is_empty() {
            return None;
        }
        // SAFETY: The checked buffer has size writable bytes and header requests UTF-16.
        if unsafe {
            WinHttpQueryHeaders(
                self.request.0,
                header,
                ptr::null(),
                buffer.as_mut_ptr().cast(),
                &mut size,
                ptr::null_mut(),
            )
        } == 0
            || !size.is_multiple_of(2)
        {
            return None;
        }
        String::from_utf16(buffer.get(..size as usize / 2)?).ok()
    }

    pub fn read(&mut self, chunk: &mut [u8]) -> io::Result<usize> {
        let len = u32::try_from(chunk.len()).map_err(|_| io::ErrorKind::InvalidInput)?;
        let mut read = 0;
        // SAFETY: Synchronous request. The mutable borrow covers len bytes until the
        // read completes and read is a separate writable DWORD.
        if unsafe { WinHttpReadData(self.request.0, chunk.as_mut_ptr().cast(), len, &mut read) }
            == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(read as usize)
    }
}
