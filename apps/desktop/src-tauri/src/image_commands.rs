use note_core::ai::images::config::{self, ImageConfig};
use serde::Serialize;
use sqlx::SqlitePool;
use tauri::State;

#[derive(Serialize)]
pub struct ImageSettings {
    config: ImageConfig,
    has_key: bool,
}

static SETTINGS_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[tauri::command]
pub async fn get_image_settings(pool: State<'_, SqlitePool>) -> Result<ImageSettings, String> {
    let config = config::load(&pool).await.map_err(|e| e.to_string())?;
    let endpoint = config.endpoint.clone();
    let has_key =
        tokio::task::spawn_blocking(move || config::get_key(&endpoint).map(|key| key.is_some()))
            .await
            .map_err(|_| "image keychain task failed")?
            .map_err(|e| e.to_string())?;
    Ok(ImageSettings { config, has_key })
}

#[tauri::command]
pub async fn save_image_settings(
    mut config: ImageConfig,
    api_key: Option<String>,
    remove_key: bool,
    pool: State<'_, SqlitePool>,
) -> Result<ImageSettings, String> {
    let _lock = SETTINGS_LOCK.lock().await;
    config.endpoint = config::validate(&config)
        .map_err(|e| e.to_string())?
        .to_string();
    let previous = config::load(&pool).await.map_err(|e| e.to_string())?;
    let endpoint_changed = config.endpoint.trim() != previous.endpoint;
    let replacement = api_key.filter(|key| !key.trim().is_empty());
    let use_api_key = config.use_api_key;
    let enabled = config.enabled;
    let endpoint = config.endpoint.clone();
    let has_key = tokio::task::spawn_blocking(move || -> Result<bool, note_core::CoreError> {
        if enabled
            && use_api_key
            && replacement.is_none()
            && (remove_key || endpoint_changed || config::get_key(&endpoint)?.is_none())
        {
            return Err(note_core::CoreError::Ai(
                "provide an image API key for this endpoint, or disable image generation first"
                    .into(),
            ));
        }
        if let Some(key) = replacement {
            config::set_key(&endpoint, &key)?;
        } else if remove_key || endpoint_changed {
            config::clear_key()?;
        }
        Ok(config::get_key(&endpoint)?.is_some())
    })
    .await
    .map_err(|_| "image keychain task failed")?
    .map_err(|e| e.to_string())?;
    config::save(&pool, &config)
        .await
        .map_err(|e| e.to_string())?;
    Ok(ImageSettings {
        config: config::load(&pool).await.map_err(|e| e.to_string())?,
        has_key,
    })
}
