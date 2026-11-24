//! Server-side bookmark unfurling, shared by HTTP and Tauri transports.
//!
//! Images are bounded raster data URLs, persisted with the canvas snapshot:
//! no third-party hotlinks, expiring URLs, or machine-specific filesystem paths.

mod images;
mod metadata;
mod network;

use std::{
    collections::HashMap,
    sync::OnceLock,
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use tokio::sync::{Mutex, Semaphore};

const CACHE_CAPACITY: usize = 16;
const CACHE_TTL: Duration = Duration::from_secs(60 * 60);
const DEADLINE: Duration = Duration::from_secs(20);
const HTML_LIMIT: usize = 2 * 1024 * 1024;
const IMAGE_LIMIT: usize = 4 * 1024 * 1024;
const FAVICON_LIMIT: usize = 256 * 1024;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct BookmarkMetadata {
    pub title: String,
    pub description: String,
    pub image: String,
    pub favicon: String,
}

/// Transport-neutral errors. Messages never include the original URL, DNS
/// answers, response body, or reqwest error (which may contain private URLs).
#[derive(Debug, thiserror::Error)]
pub enum PreviewError {
    #[error("bookmark preview: {0}")]
    InvalidUrl(&'static str),
    #[error("bookmark preview: {0}")]
    Fetch(&'static str),
    #[error("bookmark preview: request timed out")]
    Timeout,
}

struct Entry {
    created: Instant,
    value: BookmarkMetadata,
}

fn cache() -> &'static Mutex<HashMap<String, Entry>> {
    static CACHE: OnceLock<Mutex<HashMap<String, Entry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn permits() -> &'static Semaphore {
    static PERMITS: Semaphore = Semaphore::const_new(4);
    &PERMITS
}

pub(super) fn failure(message: &'static str) -> PreviewError {
    PreviewError::Fetch(message)
}

/// Fetch only public HTTP(S) pages. The deadline includes queueing, DNS,
/// redirects, the HTML body and both images. Failed requests aren't cached.
pub async fn unfurl(url: &str) -> Result<BookmarkMetadata, PreviewError> {
    let url = network::validate_url(url)?;
    tokio::time::timeout(DEADLINE, async {
        let key = url.as_str().to_owned();
        if let Some(entry) = cache().lock().await.get(&key) {
            if entry.created.elapsed() < CACHE_TTL {
                return Ok(entry.value.clone());
            }
        }
        let _permit = permits()
            .acquire()
            .await
            .map_err(|_| failure("service unavailable"))?;
        let (final_url, content_type, bytes) = network::fetch(url, HTML_LIMIT, false).await?;
        // HTML parsing is CPU work, too. Only owned metadata crosses back to
        // the async runtime; scraper's document/tree types are not Send.
        let parsed = tokio::task::spawn_blocking(move || {
            metadata::parse(&metadata::decode_html(&bytes, &content_type), &final_url)
        })
        .await
        .map_err(|_| failure("could not parse page metadata"))?;
        let (image, favicon) = tokio::join!(
            raster_data_url(parsed.image.as_deref(), IMAGE_LIMIT, 600),
            raster_data_url(parsed.favicon.as_deref(), FAVICON_LIMIT, 64),
        );
        let value = BookmarkMetadata {
            title: parsed.title,
            description: parsed.description,
            image,
            favicon,
        };
        let mut cache = cache().lock().await;
        cache.retain(|_, entry| entry.created.elapsed() < CACHE_TTL);
        if cache.len() >= CACHE_CAPACITY {
            if let Some(oldest) = cache
                .iter()
                .min_by_key(|(_, e)| e.created)
                .map(|(k, _)| k.clone())
            {
                cache.remove(&oldest);
            }
        }
        cache.insert(
            key,
            Entry {
                created: Instant::now(),
                value: value.clone(),
            },
        );
        Ok(value)
    })
    .await
    .map_err(|_| PreviewError::Timeout)?
}

async fn raster_data_url(url: Option<&str>, limit: usize, size: u32) -> String {
    let Some(url) = url else { return String::new() };
    let Ok(url) = network::validate_url(url) else {
        return String::new();
    };
    let Ok((_, _, bytes)) = network::fetch(url, limit, true).await else {
        return String::new();
    };
    // Decode/resize off the async runtime; only re-encoded, bounded PNGs are
    // stored. Malformed images and decompression bombs fail closed.
    // At most one large raster decode at a time. Raising the per-image budget
    // must not multiply it by every concurrently fetched page and favicon.
    static DECODES: Semaphore = Semaphore::const_new(1);
    let Ok(permit) = DECODES.acquire().await else {
        return String::new();
    };
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        images::encode_preview(&bytes, size)
    })
    .await
    .ok()
    .flatten()
    .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn unsafe_urls_fail_without_network_access() {
        for url in [
            "file:///etc/passwd",
            "http://127.0.0.1/",
            "http://[::1]/",
            "http://169.254.169.254/",
        ] {
            assert!(unfurl(url).await.is_err(), "{url}");
        }
    }

    /// Opt-in live smoke test; deterministic tests never depend on the internet.
    #[tokio::test]
    #[ignore = "requires public internet"]
    async fn live_preview() {
        let result = unfurl("https://github.com/tldraw/tldraw")
            .await
            .expect("unfurl");
        assert!(!result.title.is_empty());
        assert!(
            result.image.starts_with("data:image/"),
            "missing preview image"
        );
        assert!(result.favicon.starts_with("data:image/"), "missing favicon");
    }

    #[tokio::test]
    #[ignore = "requires public internet"]
    async fn live_social_homepages() {
        for (url, title) in [
            ("https://www.youtube.com/", "YouTube"),
            ("https://www.instagram.com/", "Instagram"),
        ] {
            let result = unfurl(url).await.expect("unfurl social homepage");
            assert_eq!(result.title, title, "{url}");
            assert!(!result.description.is_empty(), "missing description: {url}");
            assert!(
                result.image.starts_with("data:image/png;base64,"),
                "missing image: {url}"
            );
            assert!(
                result.favicon.starts_with("data:image/"),
                "missing favicon: {url}"
            );
        }
    }
}
