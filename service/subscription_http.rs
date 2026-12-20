// Subscription downloads run in the service's restricted LocalService helper.
pub use crate::http_source_url::validate_http_source as validate_url;
use std::{
    collections::BTreeMap,
    time::{Duration, Instant},
};
use windows_sys::Win32::Networking::WinHttp::*;

const MAX: usize = 32 * 1024 * 1024;
pub fn validate_headers(headers: &BTreeMap<String, String>, agent: &str) -> Result<(), String> {
    if headers.len() > 32 || agent.len() > 512 || agent.contains(['\r', '\n', '\0']) {
        return Err("Invalid subscription request headers.".into());
    }
    let mut size = 0;
    for (name, value) in headers {
        size += name.len() + value.len();
        if name.is_empty()
            || !name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&c))
            || value.contains(['\r', '\n', '\0'])
            || [
                "host",
                "content-length",
                "connection",
                "transfer-encoding",
                "proxy-authorization",
            ]
            .contains(&name.to_ascii_lowercase().as_str())
        {
            return Err("Invalid subscription request headers.".into());
        }
    }
    if size > 8192 {
        return Err("Subscription request headers are too large.".into());
    }
    Ok(())
}
fn download_error(error: std::io::Error) -> String {
    let code = error.raw_os_error().unwrap_or(0) as u32;
    match code {
        ERROR_WINHTTP_TIMEOUT => "Subscription request timed out.".into(),
        ERROR_WINHTTP_NAME_NOT_RESOLVED => "Cannot resolve the subscription server.".into(),
        ERROR_WINHTTP_CANNOT_CONNECT => "Cannot connect to the subscription server.".into(),
        ERROR_WINHTTP_SECURE_FAILURE => "Subscription TLS certificate validation failed.".into(),
        ERROR_WINHTTP_INVALID_SERVER_RESPONSE => {
            "The subscription server returned an invalid HTTP response.".into()
        }
        _ => format!("Subscription download failed (Windows error {code})."),
    }
}
#[derive(serde::Serialize, serde::Deserialize)]
#[cfg_attr(test, derive(Debug))]
pub struct Fetched {
    pub text: Option<String>,
    pub etag: Option<String>,
}

fn response_etag(response: &crate::winhttp::Response<'_>) -> Option<String> {
    let tag = response.header(WINHTTP_QUERY_ETAG, &mut [0; 256])?;
    let opaque = tag.strip_prefix('"')?.strip_suffix('"')?;
    opaque
        .bytes()
        .all(|b| b == b'!' || (0x23..=0x7e).contains(&b))
        .then_some(tag)
}

pub fn fetch_with_policy(
    text: &str,
    allow_http: bool,
    agent: &str,
    headers: &BTreeMap<String, String>,
    proxy_port: Option<u16>,
    pool: bool,
) -> Result<Fetched, String> {
    let url = validate_url(text, allow_http)?;
    validate_headers(headers, agent)?;
    use crate::winhttp::{Session, Subscription};
    let proxy = proxy_port.map(|p| format!("127.0.0.1:{p}"));
    let agent = if agent.is_empty() {
        concat!("Wayrill/", env!("CARGO_PKG_VERSION"))
    } else {
        agent
    };
    let session = Session::open(agent, proxy.as_deref()).map_err(download_error)?;
    let policy = if pool {
        Subscription::Pool
    } else {
        Subscription::Regular
    };
    let header_text = headers
        .iter()
        .map(|(k, v)| format!("{k}: {v}\r\n"))
        .collect::<String>();
    let mut response = session
        .get(&url, &header_text, Some(policy))
        .map_err(download_error)?;
    let status = response.status;
    if pool && status == 304 && headers.contains_key("If-None-Match") {
        return Ok(Fetched {
            text: None,
            etag: headers.get("If-None-Match").cloned(),
        });
    }
    if !(200..300).contains(&status) {
        let hint = if (300..400).contains(&status) {
            " Redirects are not followed; use the final subscription URL."
        } else {
            ""
        };
        return Err(format!("Subscription server returned HTTP {status}.{hint}"));
    }
    let deadline = Instant::now() + Duration::from_secs(45);
    let mut bytes = Vec::new();
    let mut chunk = [0u8; 16384];
    loop {
        if Instant::now() > deadline {
            return Err("Subscription download timed out.".into());
        }
        let read = response.read(&mut chunk).map_err(download_error)?;
        if read == 0 {
            break;
        }
        let limit = if pool {
            wayrill_protocol::MAX_CONFIG
        } else {
            MAX
        };
        if bytes.len() + read > limit {
            return Err("Subscription exceeds 32 MiB.".into());
        }
        bytes.extend_from_slice(&chunk[..read]);
    }
    Ok(Fetched {
        etag: pool.then(|| response_etag(&response)).flatten(),
        text: Some(String::from_utf8(bytes).map_err(|_| "Subscription is not UTF-8 text.")?),
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn urls_are_explicit_and_errors_do_not_echo_secrets() {
        for bad in [
            "file:///C:/private",
            "https://user:secret@example.net/",
            "https://example.net/#private",
            "http://example.net/",
        ] {
            assert!(validate_url(bad, false).is_err());
        }
        assert!(validate_url("http://127.0.0.1:8767/list", true).is_ok());
        assert!(validate_url("https://example.net/sub?token=private", false).is_ok());
    }
    #[test]
    fn rejects_header_injection() {
        assert!(validate_headers(
            &BTreeMap::from([("Authorization".into(), "Bearer test\r\nHost: bad".into())]),
            "Wayrill"
        )
        .is_err());
        assert!(
            validate_headers(&BTreeMap::from([("Host".into(), "bad".into())]), "Wayrill").is_err()
        );
    }
}

#[cfg(test)]
mod http_integration {
    use super::*;
    use std::{
        io::{Read, Write},
        net::{TcpListener, TcpStream},
        thread,
    };
    pub(super) fn accept(listener: &TcpListener) -> TcpStream {
        listener.set_nonblocking(true).unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            match listener.accept() {
                Ok((socket, _)) => {
                    socket.set_nonblocking(false).unwrap();
                    return socket;
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    assert!(Instant::now() < deadline, "Test client never connected");
                    thread::sleep(Duration::from_millis(10));
                }
                Err(error) => panic!("Test listener failed: {error}"),
            }
        }
    }
    pub(super) fn read_request(socket: &mut TcpStream) -> String {
        socket
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let mut request = Vec::new();
        while !request.ends_with(b"\r\n\r\n") {
            let mut chunk = [0u8; 4096];
            let count = socket.read(&mut chunk).unwrap();
            assert!(count > 0, "Request ended before its headers");
            request.extend_from_slice(&chunk[..count]);
            assert!(request.len() <= 16384, "Test request headers are too large");
        }
        String::from_utf8(request).unwrap()
    }
    #[test]
    fn downloads_utf8_and_sends_explicit_headers() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let worker = thread::spawn(move || {
            let mut socket = accept(&listener);
            let request = read_request(&mut socket);
            assert!(request.contains("Authorization: Bearer test-only"));
            let body = "fictional-subscription-跳";
            write!(
                socket,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            )
            .unwrap();
        });
        let reply = fetch_with_policy(
            &format!("http://127.0.0.1:{port}/subscription"),
            true,
            "Wayrill QA",
            &BTreeMap::from([("Authorization".into(), "Bearer test-only".into())]),
            None,
            false,
        )
        .unwrap();
        worker.join().unwrap();
        assert_eq!(reply.text.as_deref(), Some("fictional-subscription-跳"));
    }
    #[test]
    fn decompresses_http_responses_before_decoding_subscription_text() {
        // Gzip of the UTF-8 JSON asserted below, including non-ASCII text.
        let body = b"\x1f\x8b\x08\x00\x00\x00\x00\x00\x00\x0a\x8b\xae\x56\x2a\x4a\xcd\x4d\x2c\xca\x2e\x56\xb2\x52\x0a\xc9\xcf\xae\xcc\x57\x78\x36\x77\xe3\x93\x5d\x6b\x94\x6a\x63\x01\xdb\x3a\x8b\xbc\x1c\x00\x00\x00";
        for proxy in [false, true] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            let worker = thread::spawn(move || {
                let mut socket = accept(&listener);
                let request = read_request(&mut socket);
                write!(socket, "HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len()).unwrap();
                socket.write_all(body).unwrap();
                request
            });
            let url = if proxy {
                "http://subscription.example/subscription".into()
            } else {
                format!("http://127.0.0.1:{port}/subscription")
            };
            let result = fetch_with_policy(
                &url,
                true,
                "",
                &if proxy {
                    BTreeMap::from([("Accept-Encoding".into(), "gzip".into())])
                } else {
                    BTreeMap::new()
                },
                proxy.then_some(port),
                false,
            );
            let request = worker.join().unwrap().to_ascii_lowercase();
            assert_eq!(
                result.unwrap().text.as_deref(),
                Some(r#"[{"remarks":"Tokyo 東京"}]"#)
            );
            assert!(request.contains("accept-encoding: gzip\r\n"), "{request}");
            assert!(
                request.starts_with(if proxy {
                    "get http://subscription.example/subscription "
                } else {
                    "get /subscription "
                }),
                "{request}"
            );
        }
    }
    #[test]
    fn downloads_from_ipv6_loopback_without_stripping_host_brackets() {
        let listener = TcpListener::bind("[::1]:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let worker = thread::spawn(move || {
            let mut socket = accept(&listener);
            assert!(read_request(&mut socket).starts_with("GET /subscription "));
            socket
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n[]")
                .unwrap();
        });
        let result = fetch_with_policy(
            &format!("http://[::1]:{port}/subscription"),
            true,
            "",
            &BTreeMap::new(),
            None,
            false,
        );
        worker.join().unwrap();
        assert_eq!(result.unwrap().text.as_deref(), Some("[]"));
    }
}

#[cfg(test)]
mod failure_integration {
    use super::*;
    use std::{io::Write, net::TcpListener, thread};
    #[test]
    fn provider_failures_only_suggest_redirect_changes_for_redirect_statuses() {
        for status in [302, 401, 403, 429, 503] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            let worker = thread::spawn(move || {
                let mut socket = super::http_integration::accept(&listener);
                socket
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                super::http_integration::read_request(&mut socket);
                write!(socket, "HTTP/1.1 {status} Failure\r\nContent-Length: 0\r\nLocation: http://127.0.0.1:{port}/private\r\nConnection: close\r\n\r\n").unwrap();
            });
            let error = fetch_with_policy(
                &format!("http://127.0.0.1:{port}/sub?token=private"),
                true,
                "",
                &BTreeMap::new(),
                None,
                false,
            )
            .unwrap_err();
            worker.join().unwrap();
            assert!(error.contains(&format!("HTTP {status}")), "{error}");
            assert_eq!(error.contains("Redirects"), status == 302);
            assert!(!error.contains("private"));
        }
    }
    #[test]
    fn invalid_http_response_is_not_misdiagnosed_as_a_certificate_failure() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let worker = thread::spawn(move || {
            let mut socket = super::http_integration::accept(&listener);
            socket
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            super::http_integration::read_request(&mut socket);
            socket.write_all(b"Not an HTTP response\r\n\r\n").unwrap();
        });
        let error = fetch_with_policy(
            &format!("http://127.0.0.1:{port}/sub?token=private"),
            true,
            "",
            &BTreeMap::new(),
            None,
            false,
        )
        .unwrap_err();
        worker.join().unwrap();
        assert_eq!(
            error,
            "The subscription server returned an invalid HTTP response."
        );
    }
}
