use super::config::{self, ImageAdapter, ImageConfig};
use crate::CoreError;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::time::Duration;

const MAX_BODY: usize = 24 * 1024 * 1024;
const MAX_IMAGE: usize = 16 * 1024 * 1024;

pub struct GeneratedImage {
    pub base64: String,
    pub mime: &'static str,
}

pub fn request_body(config: &ImageConfig, prompt: &str) -> Value {
    let mut body = json!({ "model": config.model, "prompt": prompt, "n": 1 });
    if config.adapter == ImageAdapter::OpenaiCompatible {
        // Select the synchronous transport, not image dimensions or encoding.
        // Native GPT Image responses are base64 already; compatible APIs may
        // otherwise return expiring URLs, which this adapter does not fetch.
        body["response_format"] = "b64_json".into();
    }
    body
}

pub fn client() -> Result<reqwest::Client, CoreError> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(240))
        .build()
        .map_err(|_| CoreError::Ai("cannot initialize image HTTP client".into()))
}

pub async fn generate(
    client: &reqwest::Client,
    config: &ImageConfig,
    key: Option<&str>,
    prompt: &str,
) -> Result<GeneratedImage, CoreError> {
    config::validate(config)?;
    let mut request = client
        .post(&config.endpoint)
        .json(&request_body(config, prompt));
    if config.use_api_key {
        let key = key
            .filter(|key| !key.is_empty())
            .ok_or_else(|| CoreError::Ai("configure an image API key in Settings → AI".into()))?;
        request = request.bearer_auth(key);
    }
    // Never retry a paid request. Only bounded, sanitized structured error
    // details may reach the transcript, never an arbitrary provider body.
    let mut response = request.send().await.map_err(|_| CoreError::Ai("image request failed or timed out; it may have been billed; check the provider before retrying".into()))?;
    if !response.status().is_success() {
        let status = response.status().as_u16();
        let request_id = response.headers().get("x-request-id").and_then(|v| v.to_str().ok()).map(str::to_owned);
        const ERROR_LIMIT: usize = 16 * 1024;
        let mut bytes = Vec::new();
        while let Ok(Some(chunk)) = response.chunk().await {
            if chunk.len() > ERROR_LIMIT.saturating_sub(bytes.len()) { bytes.clear(); break; }
            bytes.extend_from_slice(&chunk);
        }
        return Err(super::provider_error::explain(status, &bytes, key, prompt, request_id.as_deref()));
    }
    if response
        .content_length()
        .is_some_and(|len| len > MAX_BODY as u64)
    {
        return Err(CoreError::Ai("image response exceeds 24 MiB".into()));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| {
        CoreError::Ai("image response was interrupted; do not retry automatically".into())
    })? {
        if bytes.len() + chunk.len() > MAX_BODY {
            return Err(CoreError::Ai("image response exceeds 24 MiB".into()));
        }
        bytes.extend_from_slice(&chunk);
    }
    let result: Value = serde_json::from_slice(&bytes)
        .map_err(|_| CoreError::Ai("image provider did not return supported JSON".into()))?;
    tokio::task::spawn_blocking(move || decode_response(&result))
        .await
        .map_err(|_| CoreError::Ai("image validation task failed".into()))?
}

pub fn decode_response(result: &Value) -> Result<GeneratedImage, CoreError> {
    let data = result["data"]
        .as_array()
        .filter(|data| data.len() == 1)
        .ok_or_else(|| CoreError::Ai("expected exactly one image per provider request".into()))?;
    let encoded = data[0]["b64_json"].as_str().filter(|value| value.len() <= MAX_BODY)
        .ok_or_else(|| CoreError::Ai("provider must return data[0].b64_json; URL-only and asynchronous job APIs require a different adapter".into()))?;
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|_| CoreError::Ai("provider returned invalid image base64".into()))?;
    if bytes.len() > MAX_IMAGE {
        return Err(CoreError::Ai("generated image exceeds 16 MiB".into()));
    }
    let mime = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "image/png"
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        "image/jpeg"
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else {
        return Err(CoreError::Ai(
            "provider returned an unsupported image; expected PNG, JPEG or WebP".into(),
        ));
    };
    let mut reader = image::ImageReader::new(std::io::Cursor::new(&bytes))
        .with_guessed_format()
        .map_err(|_| CoreError::Ai("generated image cannot be decoded".into()))?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(4096);
    limits.max_image_height = Some(4096);
    limits.max_alloc = Some(96 * 1024 * 1024);
    reader.limits(limits);
    reader
        .decode()
        .map_err(|_| CoreError::Ai("generated image is corrupt or exceeds decode limits".into()))?;
    Ok(GeneratedImage {
        base64: STANDARD.encode(bytes),
        mime,
    })
}
