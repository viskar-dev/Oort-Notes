use crate::{repo, CoreError};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

const SETTING: &str = "ai_image_generation";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ImageAdapter {
    #[default]
    Openai,
    OpenaiCompatible,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct ImageConfig {
    pub enabled: bool,
    pub allow_mcp: bool,
    pub adapter: ImageAdapter,
    pub endpoint: String,
    pub model: String,
    pub use_api_key: bool,
}

impl Default for ImageConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            allow_mcp: false,
            adapter: ImageAdapter::Openai,
            endpoint: "https://api.openai.com/v1/images/generations".into(),
            model: "gpt-image-2.6-flare".into(),
            use_api_key: true,
        }
    }
}

pub fn validate(config: &ImageConfig) -> Result<url::Url, CoreError> {
    if config.endpoint.len() > 8192 {
        return Err(CoreError::Ai("image endpoint URL is too long".into()));
    }
    let url = url::Url::parse(config.endpoint.trim())
        .map_err(|_| CoreError::Ai("image endpoint must be a full HTTP(S) request URL".into()))?;
    let local = matches!(
        url.host_str(),
        Some("localhost" | "127.0.0.1" | "[::1]" | "::1")
    );
    if (url.scheme() != "https" && !(url.scheme() == "http" && local))
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(CoreError::Ai("use HTTPS (HTTP only on loopback), without credentials, query or fragment in the image URL".into()));
    }
    if config.model.trim().is_empty() || config.model.len() > 200 {
        return Err(CoreError::Ai("image model must contain 1–200 bytes".into()));
    }
    if url.host_str() == Some("api.openai.com") && config.adapter != ImageAdapter::Openai {
        return Err(CoreError::Ai("Choose OpenAI Images for api.openai.com; GPT Image models do not accept response_format.".into()));
    }
    Ok(url)
}

pub async fn load(pool: &SqlitePool) -> Result<ImageConfig, CoreError> {
    match repo::get_setting(pool, SETTING).await? {
        Some(value) => {
            // Retired presentation settings must not override provider defaults,
            // including for existing installations that haven't opened Settings.
            let mut value: serde_json::Value = serde_json::from_str(&value)?;
            if let Some(object) = value.as_object_mut() {
                object.remove("size");
                object.remove("output_format");
            }
            Ok(serde_json::from_value(value)?)
        }
        None => Ok(ImageConfig::default()),
    }
}

pub async fn save(pool: &SqlitePool, config: &ImageConfig) -> Result<(), CoreError> {
    let mut config = config.clone();
    config.endpoint = validate(&config)?.to_string();
    config.model = config.model.trim().into();
    repo::set_setting(pool, SETTING, &serde_json::to_string(&config)?).await
}

#[cfg(feature = "keyring-store")]
fn key_entry() -> Result<keyring::Entry, CoreError> {
    keyring::Entry::new("com.oort.desktop", "ai-image-api-key")
        .map_err(|_| CoreError::Keyring("cannot access image provider keychain entry".into()))
}

pub fn get_key(endpoint: &str) -> Result<Option<String>, CoreError> {
    #[cfg(feature = "keyring-store")]
    {
        match key_entry()?.get_password() {
            Ok(value) => {
                let value: serde_json::Value = serde_json::from_str(&value).map_err(|_| {
                    CoreError::Keyring("invalid image provider credential; store it again".into())
                })?;
                if value["endpoint"].as_str() != Some(endpoint) {
                    return Ok(None);
                }
                Ok(value["key"].as_str().map(String::from))
            }
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(CoreError::Keyring("cannot read image provider key".into())),
        }
    }
    #[cfg(not(feature = "keyring-store"))]
    {
        let _ = endpoint;
        Ok(None)
    }
}

pub fn set_key(endpoint: &str, key: &str) -> Result<(), CoreError> {
    if key.trim().is_empty() || key.len() > 4096 {
        return Err(CoreError::Ai(
            "image API key must contain 1–4096 bytes".into(),
        ));
    }
    #[cfg(feature = "keyring-store")]
    {
        key_entry()?
            .set_password(&serde_json::json!({"endpoint":endpoint,"key":key.trim()}).to_string())
            .map_err(|_| CoreError::Keyring("cannot store image provider key".into()))
    }
    #[cfg(not(feature = "keyring-store"))]
    {
        let _ = endpoint;
        Err(CoreError::Ai(
            "image key storage requires keyring-store".into(),
        ))
    }
}

pub fn clear_key() -> Result<(), CoreError> {
    #[cfg(feature = "keyring-store")]
    {
        match key_entry()?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(CoreError::Keyring(
                "cannot remove image provider key".into(),
            )),
        }
    }
    #[cfg(not(feature = "keyring-store"))]
    {
        Ok(())
    }
}
