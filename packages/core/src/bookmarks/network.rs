//! SSRF boundary. Every redirect and image request passes through the same
//! validation. DNS results are checked and pinned on the actual HTTP client;
//! validation followed by an independent DNS lookup would allow rebinding.

use std::{
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    time::Duration,
};

use reqwest::{header, redirect::Policy};
use url::{Host, Url};

use super::{failure, PreviewError};
use PreviewError::InvalidUrl;

pub(super) fn validate_url(input: &str) -> Result<Url, PreviewError> {
    if input.len() > 8192 {
        return Err(InvalidUrl("URL too long"));
    }
    let mut url = Url::parse(input).map_err(|_| InvalidUrl("invalid URL"))?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || !matches!(url.port_or_known_default(), Some(80 | 443))
    {
        return Err(InvalidUrl(
            "only public HTTP(S) URLs on standard ports are supported",
        ));
    }
    match url.host() {
        Some(Host::Ipv4(ip)) if public_v4(ip) => {}
        Some(Host::Ipv6(ip)) if public_v6(ip) => {}
        Some(Host::Domain(host))
            if host.contains('.')
                && !host.trim_end_matches('.').ends_with(".localhost")
                && !host.trim_end_matches('.').ends_with(".local") => {}
        _ => return Err(InvalidUrl("non-public host is not allowed")),
    }
    url.set_fragment(None);
    Ok(url)
}

fn public_v4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    !(matches!(a, 0 | 10 | 127 | 224..=255)
        || (a == 100 && (64..=127).contains(&b))
        || (a == 169 && b == 254)
        || (a == 172 && (16..=31).contains(&b))
        || (a == 192 && (b == 168 || b == 0 || (b == 88 && c == 99)))
        || (a == 198 && (b == 18 || b == 19 || (b == 51 && c == 100)))
        || (a == 203 && b == 0 && c == 113))
}

fn public_v6(ip: Ipv6Addr) -> bool {
    let s = ip.segments();
    // Conservative global-unicast allowlist, excluding special-purpose,
    // documentation and 6to4 ranges (which can encapsulate private IPv4).
    (s[0] & 0xe000) == 0x2000
        && !(s[0] == 0x2001 && (s[1] < 0x0200 || s[1] == 0x0db8))
        && s[0] != 0x2002
        && !(s[0] == 0x3fff && s[1] < 0x1000)
}

fn public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => public_v4(ip),
        IpAddr::V6(ip) => public_v6(ip),
    }
}

async fn client_for(url: &Url) -> Result<reqwest::Client, PreviewError> {
    let host = url.host_str().ok_or_else(|| failure("missing host"))?;
    let port = url
        .port_or_known_default()
        .ok_or_else(|| failure("missing port"))?;
    let addresses: Vec<SocketAddr> = match url.host() {
        Some(Host::Ipv4(ip)) => vec![SocketAddr::new(ip.into(), port)],
        Some(Host::Ipv6(ip)) => vec![SocketAddr::new(ip.into(), port)],
        _ => tokio::net::lookup_host((host, port))
            .await
            .map_err(|_| failure("DNS lookup failed"))?
            .collect(),
    };
    if addresses.is_empty() || addresses.iter().any(|addr| !public_ip(addr.ip())) {
        return Err(InvalidUrl("host resolves to a non-public address"));
    }
    reqwest::Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .resolve_to_addrs(host, &addresses)
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(8))
        .user_agent("Oort-Notes-LinkPreview/1.0")
        .build()
        .map_err(|_| failure("could not create HTTP client"))
}

pub(super) async fn fetch(
    mut url: Url,
    limit: usize,
    image: bool,
) -> Result<(Url, String, Vec<u8>), PreviewError> {
    for hop in 0..=4 {
        url = validate_url(url.as_str())?;
        let mut response = client_for(&url)
            .await?
            .get(url.clone())
            .header(
                header::ACCEPT,
                if image {
                    "image/png,image/jpeg,image/webp,image/gif,image/x-icon"
                } else {
                    "text/html,application/xhtml+xml"
                },
            )
            .send()
            .await
            .map_err(|_| failure("page request failed"))?;
        if response.status().is_redirection() {
            if hop == 4 {
                return Err(failure("too many redirects"));
            }
            let target = response
                .headers()
                .get(header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| failure("invalid redirect"))?;
            url = url
                .join(target)
                .map_err(|_| failure("invalid redirect URL"))?;
            continue;
        }
        let (mime, bytes) = read_body(&mut response, limit, image).await?;
        return Ok((url, mime, bytes));
    }
    Err(failure("too many redirects"))
}

async fn read_body(
    response: &mut reqwest::Response,
    limit: usize,
    image: bool,
) -> Result<(String, Vec<u8>), PreviewError> {
    if !response.status().is_success() {
        return Err(failure("origin rejected the request"));
    }
    let content_type = response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_owned();
    let mime = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if (!image && !matches!(mime.as_str(), "text/html" | "application/xhtml+xml"))
        || (image && !mime.starts_with("image/"))
    {
        return Err(failure("unsupported content type"));
    }
    if response
        .content_length()
        .is_some_and(|length| length > limit as u64)
    {
        return Err(failure("response too large"));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| failure("could not read response"))?
    {
        if chunk.len() > limit.saturating_sub(bytes.len()) {
            return Err(failure("response too large"));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok((content_type, bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    // Test the response boundary with a local origin without weakening the
    // production URL validator or its DNS policy.
    async fn response(raw: &'static [u8]) -> reqwest::Response {
        use tokio::{
            io::{AsyncReadExt, AsyncWriteExt},
            net::TcpListener,
        };
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = [0u8; 4096];
            socket.read(&mut request).await.unwrap();
            socket.write_all(raw).await.unwrap();
        });
        reqwest::Client::builder()
            .no_proxy()
            .build()
            .unwrap()
            .get(format!("http://{address}/"))
            .send()
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn enforces_declared_streamed_and_chunked_body_limits() {
        for raw in [
            b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 8\r\n\r\n12345678".as_slice(),
            b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nConnection: close\r\n\r\n12345678",
            b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nTransfer-Encoding: chunked\r\n\r\n4\r\n1234\r\n4\r\n5678\r\n0\r\n\r\n",
        ] {
            let mut response = response(raw).await;
            assert!(read_body(&mut response, 6, false).await.is_err());
        }
    }

    #[tokio::test]
    async fn checks_status_mime_and_accepts_bounded_html() {
        let mut bad_mime = response(
            b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}",
        )
        .await;
        assert!(read_body(&mut bad_mime, 10, false).await.is_err());
        let mut denied = response(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n").await;
        assert!(read_body(&mut denied, 10, false).await.is_err());
        let mut html = response(b"HTTP/1.1 200 OK\r\nContent-Type: Text/Html; charset=utf-8\r\nContent-Length: 2\r\n\r\nhi").await;
        let (mime, bytes) = read_body(&mut html, 10, false).await.unwrap();
        assert_eq!(mime, "Text/Html; charset=utf-8");
        assert_eq!(bytes, b"hi");
    }

    #[test]
    fn blocks_private_special_and_encoded_addresses() {
        for host in [
            "127.1",
            "2130706433",
            "0x7f000001",
            "10.0.0.1",
            "100.64.0.1",
            "172.16.0.1",
            "192.168.0.1",
            "169.254.169.254",
            "198.18.0.1",
            "224.0.0.1",
            "[::1]",
            "[::ffff:127.0.0.1]",
            "[fc00::1]",
            "[fe80::1]",
            "[2002:7f00:1::]",
            "[2001:db8::1]",
            "localhost",
            "device.local",
        ] {
            assert!(validate_url(&format!("http://{host}/")).is_err(), "{host}");
        }
    }

    #[test]
    fn validates_scheme_credentials_ports_and_length() {
        for url in [
            "file:///secret",
            "ftp://example.com/",
            "https://user:pass@example.com/",
            "https://example.com:3000/",
            "data:text/html,hi",
        ] {
            assert!(validate_url(url).is_err(), "{url}");
        }
        assert!(validate_url(&format!("https://example.com/{}", "x".repeat(8192))).is_err());
        assert_eq!(
            validate_url("https://example.com/a#fragment")
                .unwrap()
                .as_str(),
            "https://example.com/a"
        );
        assert!(validate_url("https://8.8.8.8/").is_ok());
        assert!(validate_url("https://[2606:4700:4700::1111]/").is_ok());
    }

    #[test]
    fn redirect_targets_must_be_revalidated() {
        let start = validate_url("https://example.com/").unwrap();
        for target in [
            "http://127.0.0.1/admin",
            "//169.254.169.254/latest/meta-data",
            "file:///secret",
        ] {
            assert!(validate_url(start.join(target).unwrap().as_str()).is_err());
        }
    }
}
