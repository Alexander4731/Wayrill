use crate::{
    resources::{validate_url, MAX},
    winhttp::Session,
};
use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
use wayrill_protocol::{ApiError, Result};
use windows_sys::Win32::Networking::WinHttp::WINHTTP_QUERY_LOCATION;
fn failure(text: &str) -> ApiError {
    ApiError::new("RESOURCE_DOWNLOAD", text)
}
fn redirect(current: &url::Url, text: &str) -> Result<url::Url> {
    let next = current
        .join(text)
        .map_err(|_| failure("Invalid resource redirect."))?;
    validate_url(next.as_str())
}
pub fn fetch(text: &str, stop: &AtomicBool, proxy_port: Option<u16>) -> Result<Vec<u8>> {
    let mut url = validate_url(text)?;
    let deadline = Instant::now() + Duration::from_secs(180);
    let proxy = proxy_port.map(|port| format!("http=127.0.0.1:{port};https=127.0.0.1:{port}"));
    let session = Session::open(
        concat!("Wayrill/", env!("CARGO_PKG_VERSION")),
        proxy.as_deref(),
    )
    .map_err(|_| failure("Windows could not open the resource connection."))?;
    for count in 0..=5 {
        if stop.load(Ordering::SeqCst) || Instant::now() > deadline {
            return Err(failure("Resource download canceled or timed out."));
        }
        let mut response = session
            .get(
                &url,
                "Cache-Control: no-cache\r\nPragma: no-cache\r\n",
                None,
            )
            .map_err(|_| {
                failure("Resource download failed. Check connectivity and certificate validity.")
            })?;
        let status = response.status;
        if [301, 302, 303, 307, 308].contains(&status) {
            if count == 5 {
                return Err(failure("Too many resource redirects."));
            }
            let location = response
                .header(WINHTTP_QUERY_LOCATION, &mut vec![0; 8193])
                .ok_or_else(|| failure("Missing or invalid resource redirect."))?;
            url = redirect(&url, location.trim_end_matches('\0'))?;
            continue;
        }
        if status != 200 {
            return Err(failure(&format!("Resource server returned HTTP {status}.")));
        }
        let mut bytes = Vec::new();
        let mut chunk = [0u8; 65536];
        loop {
            if stop.load(Ordering::SeqCst) || Instant::now() > deadline {
                return Err(failure("Resource download canceled or timed out."));
            }
            let read = response
                .read(&mut chunk)
                .map_err(|_| failure("Resource download was interrupted."))?;
            if read == 0 {
                break;
            }
            if bytes.len() + read > MAX {
                return Err(failure("Resource file exceeds 128 MiB."));
            }
            bytes.extend_from_slice(&chunk[..read]);
        }
        return Ok(bytes);
    }
    Err(failure("Too many resource redirects."))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn follows_only_https_without_credentials() {
        let origin = validate_url("https://example.net/a").unwrap();
        assert_eq!(
            redirect(&origin, "../b").unwrap().as_str(),
            "https://example.net/b"
        );
        for bad in [
            "http://example.net/",
            "file:///secret",
            "https://user:password@example.net/",
            "https://example.net/#secret",
        ] {
            assert!(redirect(&origin, bad).is_err());
        }
    }
}
