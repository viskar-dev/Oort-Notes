//! Explicit user-initiated navigation in the system browser, never the webview.

fn website_url(raw: &str) -> Result<reqwest::Url, String> {
    if raw.len() > 8192 {
        return Err("Website URL is too long".into());
    }
    let url = reqwest::Url::parse(raw).map_err(|_| "Invalid website URL")?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("Only HTTP and HTTPS website links can be opened".into());
    }
    Ok(url)
}

#[tauri::command]
pub async fn open_external_url(url: String) -> Result<(), String> {
    let url = website_url(&url)?;
    tauri::async_runtime::spawn_blocking(move || {
        tauri_plugin_opener::open_url(url.as_str(), None::<&str>)
            .map_err(|_| "Could not open the default browser".to_owned())
    })
    .await
    .map_err(|_| "Could not open the default browser".to_owned())?
}

#[cfg(test)]
mod tests {
    use super::website_url;

    #[test]
    fn accepts_website_urls() {
        assert!(website_url("https://www.youtube.com/").is_ok());
        assert!(website_url("http://localhost:3000/page").is_ok());
    }

    #[test]
    fn rejects_unsafe_protocols_credentials_and_invalid_urls() {
        for url in [
            "javascript:alert(1)",
            "data:text/html,hi",
            "file:///secret",
            "ms-settings:privacy",
            "not a URL",
            "https://user:pass@example.com/",
        ] {
            assert!(website_url(url).is_err());
        }
        assert!(website_url(&format!("https://example.com/{}", "x".repeat(8192))).is_err());
    }
}
