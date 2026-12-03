use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

use crate::{repo, CoreError};

const SETTING: &str = "ai_provider";

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AiProvider {
    #[default]
    Api,
    #[serde(
        alias = "codex",
        alias = "chatgpt_proxy",
        alias = "legacy_chatgpt_proxy"
    )]
    Chatgpt,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ProviderConfig {
    pub provider: AiProvider,
    #[serde(alias = "proxy_model")]
    pub chatgpt_model: Option<String>,
}

impl Default for ProviderConfig {
    fn default() -> Self {
        Self {
            provider: AiProvider::Api,
            chatgpt_model: None,
        }
    }
}

pub async fn load(pool: &SqlitePool) -> Result<ProviderConfig, CoreError> {
    match repo::get_setting(pool, SETTING).await? {
        Some(value) => Ok(serde_json::from_str(&value)?),
        None => Ok(ProviderConfig::default()),
    }
}

pub async fn save(pool: &SqlitePool, config: &ProviderConfig) -> Result<ProviderConfig, CoreError> {
    let mut config = config.clone();
    config.chatgpt_model = config
        .chatgpt_model
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    repo::set_setting(pool, SETTING, &serde_json::to_string(&config)?).await?;
    Ok(config)
}
