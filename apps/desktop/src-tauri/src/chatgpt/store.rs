use base64::{engine::general_purpose::STANDARD, Engine};
use note_core::{
    ai::chatgpt::{
        oauth::{Credentials, TokenReply},
        vault::{new_key, seal, unseal},
    },
    repo,
};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::{
    fs::{File, OpenOptions},
    path::Path,
};

const SETTING: &str = "chatgpt_encrypted_vault_v1";

#[derive(Clone, Serialize, Deserialize)]
pub struct Account {
    pub client_id: String,
    pub subject: String,
    pub email: Option<String>,
    pub credentials: Option<Credentials>,
    #[serde(default)]
    pub pending_refresh: Option<TokenReply>,
    #[serde(default)]
    pub notice_shown: bool,
}

#[derive(Serialize, Deserialize)]
pub struct Vault {
    pub host_id: String,
    pub active: Option<String>,
    pub accounts: Vec<Account>,
    #[serde(default)]
    pub unfinished_client: Option<String>,
}

pub struct StoreLock(File);

impl StoreLock {
    pub fn acquire(directory: &Path) -> Result<Self, String> {
        let file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(directory.join("chatgpt-session.lock"))
            .map_err(|_| "Could not open the ChatGPT session lock")?;
        fs2::FileExt::try_lock_exclusive(&file).map_err(|_| {
            "Another Oort instance is updating ChatGPT credentials. Try again shortly."
        })?;
        Ok(Self(file))
    }
}

impl Drop for StoreLock {
    fn drop(&mut self) {
        let _ = fs2::FileExt::unlock(&self.0);
    }
}

async fn encryption_key(create: bool) -> Result<Vec<u8>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let entry = keyring::Entry::new("com.oort.desktop", "chatgpt-vault-encryption-v1")
            .map_err(|_| "Could not open ChatGPT key storage")?;
        let key =
            match entry.get_password() {
                Ok(encoded) => STANDARD
                    .decode(encoded)
                    .map_err(|_| "The ChatGPT vault key is invalid")?,
                Err(keyring::Error::NoEntry) if create => {
                    let key = new_key();
                    entry.set_password(&STANDARD.encode(&key)).map_err(|_| {
                        "Could not protect the ChatGPT vault key in the OS keychain"
                    })?;
                    key
                }
                Err(_) => return Err(
                    "ChatGPT's OS keychain key is unavailable; credentials were not overwritten"
                        .to_string(),
                ),
            };
        if key.len() != 32 {
            return Err("The ChatGPT vault key has an invalid size".into());
        }
        Ok(key)
    })
    .await
    .map_err(|_| "ChatGPT key storage task failed".to_string())?
}

pub async fn load(pool: &SqlitePool) -> Result<Vault, String> {
    match repo::get_setting(pool, SETTING)
        .await
        .map_err(|e| e.to_string())?
    {
        Some(encoded) => {
            let key = encryption_key(false).await?;
            serde_json::from_slice(&unseal(&key, &encoded)?)
                .map_err(|_| "The protected ChatGPT account records are invalid".into())
        }
        None => {
            let vault = Vault {
                host_id: format!("urn:uuid:{}", uuid::Uuid::new_v4()),
                active: None,
                accounts: Vec::new(),
                unfinished_client: None,
            };
            save(pool, &vault).await?;
            Ok(vault)
        }
    }
}

pub async fn save(pool: &SqlitePool, vault: &Vault) -> Result<(), String> {
    let key = encryption_key(true).await?;
    let data = serde_json::to_vec(vault).map_err(|_| "Could not encode ChatGPT account records")?;
    let encoded = seal(&key, &data)?;
    repo::set_setting(pool, SETTING, &encoded).await.map_err(|_| "Could not persist protected ChatGPT credentials. Sign in again if the session cannot be renewed.".into())
}
