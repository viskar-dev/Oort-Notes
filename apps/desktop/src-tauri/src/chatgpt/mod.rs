mod callback;
mod store;

use note_core::{
    ai::{
        chatgpt::{
            oauth::{self, Attempt, Credentials},
            responses::{self, Model, ResponsesClient, TokenSource},
        },
        dispatch::DispatchCtx,
        llm::{AgentEvent, HistoryMessage},
        provider::{self, ProviderConfig},
    },
    CoreError,
};
use serde::Serialize;
use sqlx::SqlitePool;
use std::{
    collections::HashMap,
    future::Future,
    path::PathBuf,
    pin::Pin,
    sync::{atomic::AtomicBool, Arc},
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager, State};
use tokio::sync::{Mutex, Notify};

type R<T> = Result<T, String>;

struct PendingLogin {
    id: String,
    url: String,
    expires_at: i64,
    cancel: Arc<Notify>,
}

#[derive(Default)]
pub struct ChatgptState {
    operations: Mutex<()>,
    inference: Mutex<()>,
    pending: Mutex<Option<PendingLogin>>,
    last_error: Mutex<Option<String>>,
    models: Mutex<HashMap<String, (Instant, Vec<Model>)>>,
}

#[derive(Clone, Serialize)]
pub struct LoginView {
    id: String,
    url: String,
    expires_at: i64,
}

#[derive(Serialize)]
pub struct AccountView {
    id: String,
    label: String,
    email: Option<String>,
    connected: bool,
    plan_enabled: bool,
}

#[derive(Serialize)]
pub struct Status {
    accounts: Vec<AccountView>,
    active_id: Option<String>,
    login: Option<LoginView>,
    error: Option<String>,
    notice_pending: bool,
}

fn directory(app: &tauri::AppHandle) -> R<PathBuf> {
    app.path()
        .app_data_dir()
        .map_err(|_| "The application data directory is unavailable".into())
}

#[tauri::command]
pub async fn get_ai_provider(pool: State<'_, SqlitePool>) -> R<ProviderConfig> {
    provider::load(&pool).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn set_ai_provider(
    config: ProviderConfig,
    pool: State<'_, SqlitePool>,
) -> R<ProviderConfig> {
    provider::save(&pool, &config)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn chatgpt_status(
    app: tauri::AppHandle,
    pool: State<'_, SqlitePool>,
    state: State<'_, Arc<ChatgptState>>,
) -> R<Status> {
    let _operation = state.operations.lock().await;
    let _lock = store::StoreLock::acquire(&directory(&app)?)?;
    let vault = store::load(&pool).await?;
    let active = vault
        .accounts
        .iter()
        .find(|account| Some(&account.client_id) == vault.active.as_ref());
    let notice_pending = active.is_some_and(|account| {
        !account.notice_shown
            && account
                .credentials
                .as_ref()
                .is_some_and(Credentials::plan_enabled)
    });
    let accounts = vault
        .accounts
        .iter()
        .map(|account| AccountView {
            id: account.client_id.clone(),
            label: format!(
                "{} · {}",
                account.email.as_deref().unwrap_or("ChatGPT account"),
                account
                    .client_id
                    .chars()
                    .rev()
                    .take(8)
                    .collect::<String>()
                    .chars()
                    .rev()
                    .collect::<String>()
            ),
            email: account.email.clone(),
            connected: account.credentials.as_ref().is_some_and(|c| {
                !c.plan_enabled() || c.expires_at > oauth::now() || c.refresh_token.is_some()
            }),
            plan_enabled: account
                .credentials
                .as_ref()
                .is_some_and(Credentials::plan_enabled),
        })
        .collect();
    let login = state
        .pending
        .lock()
        .await
        .as_ref()
        .map(|pending| LoginView {
            id: pending.id.clone(),
            url: pending.url.clone(),
            expires_at: pending.expires_at,
        });
    Ok(Status {
        accounts,
        active_id: vault.active,
        login,
        error: state.last_error.lock().await.clone(),
        notice_pending,
    })
}

#[tauri::command]
pub async fn chatgpt_begin_login(
    account_id: Option<String>,
    enable_plan: bool,
    new_account: bool,
    app: tauri::AppHandle,
    pool: State<'_, SqlitePool>,
    state: State<'_, Arc<ChatgptState>>,
) -> R<LoginView> {
    let _idle = state
        .inference
        .try_lock()
        .map_err(|_| "Stop the active ChatGPT turn before changing accounts")?;
    let _operation = state.operations.lock().await;
    let _lock = store::StoreLock::acquire(&directory(&app)?)?;
    let vault = store::load(&pool).await?;
    let mut pending = state.pending.lock().await;
    if pending.is_some() {
        return Err("Finish or cancel the current ChatGPT sign-in first".into());
    }
    let account = account_id
        .as_ref()
        .map(|id| {
            vault
                .accounts
                .iter()
                .find(|a| &a.client_id == id)
                .ok_or("ChatGPT account was not found")
        })
        .transpose()?;
    if account.is_none() && vault.accounts.len() >= 32 {
        return Err("Too many saved ChatGPT registrations".into());
    }
    let client_id = account.map(|a| a.client_id.clone()).or_else(|| {
        if new_account {
            None
        } else {
            vault.unfinished_client.clone()
        }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|_| "Could not open the ChatGPT callback listener")?;
    let port = listener
        .local_addr()
        .map_err(|_| "Could not identify the ChatGPT callback port")?
        .port();
    let attempt = Attempt::new(
        format!("http://127.0.0.1:{port}/auth/callback"),
        client_id,
        account.map(|a| a.subject.clone()),
    );
    let url = attempt
        .authorization_url(
            &vault.host_id,
            account.and_then(|a| a.email.as_deref()),
            enable_plan,
        )
        .map_err(|e| e.to_string())?;
    let view = LoginView {
        id: note_core::repo::new_id(),
        url,
        expires_at: oauth::now() + 600,
    };
    let cancel = Arc::new(Notify::new());
    *pending = Some(PendingLogin {
        id: view.id.clone(),
        url: view.url.clone(),
        expires_at: view.expires_at,
        cancel: cancel.clone(),
    });
    *state.last_error.lock().await = None;
    let task_id = view.id.clone();
    let pool = pool.inner().clone();
    let state = state.inner().clone();
    tauri::async_runtime::spawn(async move {
        let result = finish_login(listener, attempt, cancel, &task_id, &app, &pool, &state).await;
        let mut pending = state.pending.lock().await;
        if pending.as_ref().is_some_and(|p| p.id == task_id) {
            *pending = None;
            *state.last_error.lock().await = result.err();
        }
        let _ = app.emit("ai:chatgpt-auth-changed", ());
    });
    Ok(view)
}

async fn finish_login(
    listener: tokio::net::TcpListener,
    attempt: Attempt,
    cancel: Arc<Notify>,
    id: &str,
    app: &tauri::AppHandle,
    pool: &SqlitePool,
    state: &ChatgptState,
) -> R<()> {
    let (code, client_id, mut browser) = callback::wait(listener, &attempt, cancel).await?;
    let result = async {
        if !state
            .pending
            .lock()
            .await
            .as_ref()
            .is_some_and(|pending| pending.id == id)
        {
            return Err("ChatGPT sign-in was cancelled".into());
        }
        if attempt.client_id.is_none() {
            let _operation = state.operations.lock().await;
            let _lock = store::StoreLock::acquire(&directory(app)?)?;
            let mut vault = store::load(pool).await?;
            vault.unfinished_client = Some(client_id.clone());
            store::save(pool, &vault).await?;
        }
        let http = oauth::http_client().map_err(|e| e.to_string())?;
        let reply = oauth::exchange(&http, &attempt, &client_id, &code)
            .await
            .map_err(|e| e.to_string())?;
        let id_token = reply
            .id_token
            .as_deref()
            .ok_or("ChatGPT did not return an identity token")?;
        let identity = oauth::identity(
            &http,
            id_token,
            &client_id,
            Some(&attempt.nonce),
            attempt.expected_subject.as_deref(),
        )
        .await
        .map_err(|e| e.to_string())?;
        let credentials = Credentials::from_reply(reply, None).map_err(|e| e.to_string())?;
        let _operation = state.operations.lock().await;
        let _lock = store::StoreLock::acquire(&directory(app)?)?;
        let pending = state.pending.lock().await;
        if !pending.as_ref().is_some_and(|pending| pending.id == id) {
            return Err("ChatGPT sign-in was cancelled; the saved account was not replaced".into());
        }
        let mut vault = store::load(pool).await?;
        if let Some(account) = vault.accounts.iter_mut().find(|a| a.client_id == client_id) {
            if account.subject != identity.sub {
                return Err("ChatGPT returned a different identity for this saved account".into());
            }
            account.email = identity.email;
            account.credentials = Some(credentials);
            account.pending_refresh = None;
        } else {
            if vault.accounts.len() >= 32 {
                return Err("Too many saved ChatGPT account registrations".into());
            }
            vault.accounts.push(store::Account {
                client_id: client_id.clone(),
                subject: identity.sub,
                email: identity.email,
                credentials: Some(credentials),
                pending_refresh: None,
                notice_shown: false,
            });
        }
        vault.active = Some(client_id.clone());
        if vault.unfinished_client.as_ref() == Some(&client_id) {
            vault.unfinished_client = None;
        }
        store::save(pool, &vault).await?;
        state.models.lock().await.remove(&client_id);
        Ok(())
    }
    .await;
    callback::respond(&mut browser, result.is_ok()).await;
    result
}

#[tauri::command]
pub async fn chatgpt_cancel_login(id: String, state: State<'_, Arc<ChatgptState>>) -> R<()> {
    let mut pending = state.pending.lock().await;
    if pending.as_ref().is_some_and(|pending| pending.id == id) {
        if let Some(pending) = pending.take() {
            pending.cancel.notify_one();
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn chatgpt_open_login(id: String, state: State<'_, Arc<ChatgptState>>) -> R<()> {
    let pending = state.pending.lock().await;
    let pending = pending
        .as_ref()
        .filter(|p| p.id == id && p.expires_at > oauth::now())
        .ok_or("This sign-in link expired; start a fresh attempt")?;
    tauri_plugin_opener::open_url(&pending.url, None::<&str>)
        .map_err(|_| "Could not open the system browser".into())
}

#[tauri::command]
pub async fn chatgpt_select_account(
    id: String,
    app: tauri::AppHandle,
    pool: State<'_, SqlitePool>,
    state: State<'_, Arc<ChatgptState>>,
) -> R<()> {
    let _idle = state
        .inference
        .try_lock()
        .map_err(|_| "Stop the active ChatGPT turn before switching accounts")?;
    let _operation = state.operations.lock().await;
    if state.pending.lock().await.is_some() {
        return Err("Finish or cancel sign-in before switching accounts".into());
    }
    let _lock = store::StoreLock::acquire(&directory(&app)?)?;
    let mut vault = store::load(&pool).await?;
    if !vault.accounts.iter().any(|a| a.client_id == id) {
        return Err("ChatGPT account was not found".into());
    }
    vault.active = Some(id);
    store::save(&pool, &vault).await
}

#[tauri::command]
pub async fn chatgpt_logout(
    id: String,
    app: tauri::AppHandle,
    pool: State<'_, SqlitePool>,
    state: State<'_, Arc<ChatgptState>>,
) -> R<Option<String>> {
    let _idle = state
        .inference
        .try_lock()
        .map_err(|_| "Stop the active ChatGPT turn before signing out")?;
    let _operation = state.operations.lock().await;
    if state.pending.lock().await.is_some() {
        return Err("Cancel the current sign-in before signing out".into());
    }
    let _lock = store::StoreLock::acquire(&directory(&app)?)?;
    let mut vault = store::load(&pool).await?;
    let account = vault
        .accounts
        .iter_mut()
        .find(|a| a.client_id == id)
        .ok_or("ChatGPT account was not found")?;
    let warning = if let Some(refresh) = account
        .pending_refresh
        .as_ref()
        .and_then(|reply| reply.refresh_token.as_deref())
        .or_else(|| {
            account
                .credentials
                .as_ref()
                .and_then(|c| c.refresh_token.as_deref())
        }) {
        let confirmed = match oauth::http_client() {
            Ok(http) => oauth::revoke(&http, &id, refresh).await.is_ok(),
            Err(_) => false,
        };
        if confirmed {
            None
        } else {
            Some("Local sign-out completed, but remote revocation was not confirmed. Disconnect Oort Notes in ChatGPT settings.".into())
        }
    } else {
        None
    };
    account.credentials = None;
    account.pending_refresh = None;
    store::save(&pool, &vault).await?;
    state.models.lock().await.remove(&id);
    Ok(warning)
}

#[tauri::command]
pub async fn chatgpt_acknowledge_plan(
    app: tauri::AppHandle,
    pool: State<'_, SqlitePool>,
    state: State<'_, Arc<ChatgptState>>,
) -> R<()> {
    let _operation = state.operations.lock().await;
    let _lock = store::StoreLock::acquire(&directory(&app)?)?;
    let mut vault = store::load(&pool).await?;
    if let Some(account) = vault
        .accounts
        .iter_mut()
        .find(|a| Some(&a.client_id) == vault.active.as_ref())
    {
        account.notice_shown = true;
    }
    store::save(&pool, &vault).await
}

#[tauri::command]
pub async fn chatgpt_open_usage() -> R<()> {
    tauri_plugin_opener::open_url("https://chatgpt.com/settings/usage", None::<&str>)
        .map_err(|_| "Could not open ChatGPT usage settings".into())
}

#[derive(Clone)]
struct SessionSource {
    account_id: String,
    state: Arc<ChatgptState>,
    pool: SqlitePool,
    directory: PathBuf,
}

impl TokenSource for SessionSource {
    fn access_token(&self) -> Pin<Box<dyn Future<Output = Result<String, CoreError>> + Send + '_>> {
        Box::pin(async move { self.token().await.map_err(CoreError::Ai) })
    }
}

impl SessionSource {
    async fn token(&self) -> R<String> {
        let _operation = self.state.operations.lock().await;
        let _lock = store::StoreLock::acquire(&self.directory)?;
        let mut vault = store::load(&self.pool).await?;
        let index = vault
            .accounts
            .iter()
            .position(|a| a.client_id == self.account_id)
            .ok_or("The selected ChatGPT account is no longer saved")?;
        let account = vault.accounts[index].clone();
        let credentials = account
            .credentials
            .as_ref()
            .ok_or("Sign in to this ChatGPT account again")?;
        if !credentials.plan_enabled() {
            return Err("ChatGPT plan use was not granted. Enable plan use in AI settings or select your API-key provider.".into());
        }
        if account.pending_refresh.is_none()
            && (credentials.expires_at > oauth::now() + 60
                || (credentials
                    .earliest_refresh_at
                    .is_some_and(|earliest| earliest > oauth::now())
                    && credentials.expires_at > oauth::now() + 5))
        {
            return Ok(credentials.access_token.clone());
        }
        let http = oauth::http_client().map_err(|e| e.to_string())?;
        let reply = if let Some(reply) = account.pending_refresh.clone() {
            reply
        } else {
            let refresh = credentials
                .refresh_token
                .as_deref()
                .ok_or("This ChatGPT session cannot renew itself; sign in again")?;
            let reply = match oauth::refresh(&http, &account.client_id, refresh).await {
                Ok(reply) => reply,
                Err(error) => {
                    if error.terminal_refresh() {
                        vault.accounts[index].credentials = None;
                        store::save(&self.pool, &vault).await?;
                    }
                    return Err(error.to_string());
                }
            };
            vault.accounts[index].pending_refresh = Some(reply.clone());
            store::save(&self.pool, &vault).await?;
            reply
        };
        if let Some(id_token) = reply.id_token.as_deref() {
            oauth::identity(
                &http,
                id_token,
                &account.client_id,
                None,
                Some(&account.subject),
            )
            .await
            .map_err(|e| e.to_string())?;
        }
        let replacement = Credentials::from_reply(reply, account.credentials.as_ref())
            .map_err(|e| e.to_string())?;
        let token = replacement.access_token.clone();
        let plan_enabled = replacement.plan_enabled();
        vault.accounts[index].credentials = Some(replacement);
        vault.accounts[index].pending_refresh = None;
        store::save(&self.pool, &vault).await?;
        if !plan_enabled {
            return Err(
                "ChatGPT plan-use permission is no longer granted; enable it again in AI settings"
                    .into(),
            );
        }
        Ok(token)
    }
}

async fn source(
    app: &tauri::AppHandle,
    pool: &SqlitePool,
    state: Arc<ChatgptState>,
) -> R<SessionSource> {
    let _operation = state.operations.lock().await;
    let directory = directory(app)?;
    let _lock = store::StoreLock::acquire(&directory)?;
    let vault = store::load(pool).await?;
    let account_id = vault
        .active
        .ok_or("Sign in with ChatGPT under Settings → AI first")?;
    Ok(SessionSource {
        account_id,
        state: state.clone(),
        pool: pool.clone(),
        directory,
    })
}

async fn available_models(source: &SessionSource, force: bool) -> R<Vec<Model>> {
    if !force {
        if let Some((at, models)) = source.state.models.lock().await.get(&source.account_id) {
            if at.elapsed() < Duration::from_secs(300) {
                return Ok(models.clone());
            }
        }
    }
    let models = ResponsesClient::new(source.clone())
        .map_err(|e| e.to_string())?
        .models()
        .await
        .map_err(|e| e.to_string())?;
    source
        .state
        .models
        .lock()
        .await
        .insert(source.account_id.clone(), (Instant::now(), models.clone()));
    Ok(models)
}

#[tauri::command]
pub async fn chatgpt_models(
    app: tauri::AppHandle,
    pool: State<'_, SqlitePool>,
    state: State<'_, Arc<ChatgptState>>,
) -> R<Vec<Model>> {
    let source = source(&app, &pool, state.inner().clone()).await?;
    available_models(&source, true).await
}

pub async fn chat(
    state: Arc<ChatgptState>,
    config: &ProviderConfig,
    app: &tauri::AppHandle,
    ctx: &DispatchCtx<'_>,
    history: &[HistoryMessage],
    user_message: &str,
    context: Option<&str>,
    cancel: &AtomicBool,
) -> R<Vec<AgentEvent>> {
    let _inference = state
        .inference
        .try_lock()
        .map_err(|_| "Another ChatGPT turn is already running")?;
    if state.pending.lock().await.is_some() {
        return Err("Finish or cancel ChatGPT sign-in before starting a turn".into());
    }
    let source = source(app, ctx.pool, state.clone()).await?;
    let models = available_models(&source, false).await?;
    let model = match config.chatgpt_model.as_deref() {
        Some(id) if models.iter().any(|model| model.id == id) => id.to_string(),
        Some(_) => return Err("This model is not available to the selected ChatGPT account. Choose one from the refreshed list in AI settings.".into()),
        None => models.first().map(|model| model.id.clone()).ok_or("No models are currently available to this ChatGPT account")?,
    };
    let client = ResponsesClient::new(source).map_err(|e| e.to_string())?;
    responses::run_agent(
        &client,
        &model,
        ctx,
        history,
        user_message,
        context,
        cancel,
        |event| {
            let _ = app.emit("ai:turn-event", event);
        },
        |delta| {
            let _ = app.emit("ai:text-delta", delta);
        },
    )
    .await
    .map_err(|e| e.to_string())
}
