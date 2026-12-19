use note_core::{repo, Chapter, ChapterCanvas, Notebook, PagePreset, Topic, TopicPage, UiPreset};
use sqlx::SqlitePool;
use tauri::{Manager, State, WebviewWindow};

mod ai_bridge;
mod ai_commands;
mod ai_mcp;
mod chatgpt;
mod icons;
mod image_commands;
mod bookmarks;
mod canvas_layout;
mod external_links;

// Tauri's generate_handler! needs the command wrappers in this scope.
use ai_commands::{
    ai_cancel_turn, ai_chat, canvas_result, clear_api_key, get_ai_config, get_mcp_connection_info,
    has_api_key, list_tool_names, rotate_mcp_token, set_active_canvas, set_ai_config, set_api_key,
};
use icons::{icon_search, icon_set_data};
use image_commands::{get_image_settings, save_image_settings};
use chatgpt::{
    chatgpt_acknowledge_plan, chatgpt_begin_login, chatgpt_cancel_login, chatgpt_logout, chatgpt_models,
    chatgpt_open_login, chatgpt_open_usage, chatgpt_select_account, chatgpt_status,
    get_ai_provider, set_ai_provider,
};

type R<T> = Result<T, String>;

fn map(e: note_core::CoreError) -> String {
    e.to_string()
}

// =========================
// Notebooks
// =========================

#[tauri::command]
async fn create_notebook(
    name: String,
    label: Option<String>,
    description: Option<String>,
    icon: Option<String>,
    pool: State<'_, SqlitePool>,
) -> R<Notebook> {
    repo::create_notebook(
        &pool,
        &repo::new_id(),
        &name,
        label.as_deref(),
        description.as_deref(),
        icon.as_deref(),
    )
    .await
    .map_err(map)
}

#[tauri::command]
async fn list_notebooks(
    filter: Option<String>,
    sort: Option<String>,
    q: Option<String>,
    pool: State<'_, SqlitePool>,
) -> R<Vec<Notebook>> {
    repo::list_notebooks(
        &pool,
        filter.as_deref().unwrap_or("all"),
        sort.as_deref().unwrap_or("edited"),
        q.as_deref().filter(|s| !s.trim().is_empty()),
    )
    .await
    .map_err(map)
}

#[tauri::command]
async fn update_notebook_flags(
    id: String,
    name: Option<String>,
    is_favorite: Option<bool>,
    archived: Option<bool>,
    pool: State<'_, SqlitePool>,
) -> R<Notebook> {
    repo::update_notebook_flags(
        &pool,
        &id,
        name.as_deref(),
        is_favorite,
        archived,
    )
    .await
    .map_err(map)
}

#[tauri::command]
async fn load_notebook(id: String, pool: State<'_, SqlitePool>) -> R<Notebook> {
    repo::load_notebook(&pool, &id).await.map_err(map)
}

#[tauri::command]
async fn delete_notebook(id: String, pool: State<'_, SqlitePool>) -> R<()> {
    repo::soft_delete_notebook(&pool, &id).await.map_err(map)
}

#[tauri::command]
async fn export_notebook(id: String, pool: State<'_, SqlitePool>) -> R<String> {
    note_core::share::build_notebook_share(&pool, &id)
        .await
        .map_err(map)
}

#[tauri::command]
async fn import_notebook(
    archive: String,
    name: Option<String>,
    pool: State<'_, SqlitePool>,
) -> R<Notebook> {
    note_core::share::import_notebook(&pool, &archive, name.as_deref())
        .await
        .map_err(map)
}

#[tauri::command]
async fn write_oort_export(path: String, contents: String) -> R<()> {
    std::fs::write(&path, contents).map_err(|e| format!("Could not write {path}: {e}"))
}

#[tauri::command]
async fn export_share(
    kind: note_core::share::ShareKind,
    id: String,
    pool: State<'_, SqlitePool>,
) -> R<String> {
    note_core::share::build_share(&pool, kind, &id)
        .await
        .map_err(map)
}

#[tauri::command]
async fn import_share(
    archive: String,
    destination_id: Option<String>,
    name: Option<String>,
    pool: State<'_, SqlitePool>,
) -> R<note_core::share::ShareImportResult> {
    note_core::share::import_share(&pool, &archive, destination_id.as_deref(), name.as_deref())
        .await
        .map_err(map)
}

#[tauri::command]
async fn read_oort_import(path: String) -> R<String> {
    let metadata = std::fs::metadata(&path).map_err(|e| format!("Could not read {path}: {e}"))?;
    if metadata.len() > 64 * 1024 * 1024 {
        return Err("This .oort file is larger than 64 MB.".to_string());
    }
    std::fs::read_to_string(&path).map_err(|e| format!("Could not read {path}: {e}"))
}

// =========================
// Chapters
// =========================

#[tauri::command]
async fn create_chapter(
    notebook_id: String,
    name: String,
    canvas_type: String,
    page_preset_id: Option<String>,
    page_width: Option<i64>,
    page_height: Option<i64>,
    scroll_width: Option<i64>,
    background: Option<String>,
    ui_preset_id: Option<String>,
    pool: State<'_, SqlitePool>,
) -> R<Chapter> {
    repo::create_chapter(
        &pool,
        &repo::new_id(),
        &notebook_id,
        &name,
        &canvas_type,
        page_preset_id.as_deref(),
        page_width,
        page_height,
        scroll_width,
        background.as_deref(),
        ui_preset_id.as_deref(),
    )
    .await
    .map_err(map)
}

#[tauri::command]
async fn set_chapter_ui_preset(
    id: String,
    ui_preset_id: Option<String>,
    pool: State<'_, SqlitePool>,
) -> R<Chapter> {
    repo::set_chapter_ui_preset(&pool, &id, ui_preset_id.as_deref())
        .await
        .map_err(map)
}

#[tauri::command]
async fn update_chapter(id: String, name: String, pool: State<'_, SqlitePool>) -> R<Chapter> {
    let name = name.trim();
    if name.is_empty() {
        return Err(map(note_core::CoreError::Internal(
            "name is required".to_string(),
        )));
    }
    repo::update_chapter(&pool, &id, name).await.map_err(map)
}

#[tauri::command]
async fn list_chapters(notebook_id: String, pool: State<'_, SqlitePool>) -> R<Vec<Chapter>> {
    repo::list_chapters(&pool, &notebook_id).await.map_err(map)
}

#[tauri::command]
async fn load_chapter(id: String, pool: State<'_, SqlitePool>) -> R<Chapter> {
    repo::load_chapter(&pool, &id).await.map_err(map)
}

#[tauri::command]
async fn delete_chapter(id: String, pool: State<'_, SqlitePool>) -> R<()> {
    repo::soft_delete_chapter(&pool, &id).await.map_err(map)
}

// =========================
// Topics
// =========================

#[tauri::command]
async fn create_topic(
    chapter_id: String,
    name: String,
    id: Option<String>,
    layout: Option<repo::TopicLayout>,
    pool: State<'_, SqlitePool>,
) -> R<Topic> {
    repo::create_topic_with_layout(
        &pool, id.as_deref().unwrap_or(&repo::new_id()), &chapter_id, &name,
        layout.unwrap_or_default(),
    )
        .await
        .map_err(map)
}

#[tauri::command]
async fn list_topics(chapter_id: String, pool: State<'_, SqlitePool>) -> R<Vec<Topic>> {
    repo::list_topics(&pool, &chapter_id).await.map_err(map)
}

#[tauri::command]
async fn update_topic(
    id: String,
    name: Option<String>,
    position: Option<i32>,
    pool: State<'_, SqlitePool>,
) -> R<Topic> {
    repo::update_topic(&pool, &id, name.as_deref(), position)
        .await
        .map_err(map)
}

#[tauri::command]
async fn load_topic(id: String, pool: State<'_, SqlitePool>) -> R<Topic> {
    repo::load_topic(&pool, &id).await.map_err(map)
}

#[tauri::command]
async fn delete_topic(id: String, pool: State<'_, SqlitePool>) -> R<()> {
    repo::soft_delete_topic(&pool, &id).await.map_err(map)
}

// =========================
// Topic pages (multi-page topics)
// =========================

#[tauri::command]
async fn list_topic_pages(topic_id: String, pool: State<'_, SqlitePool>) -> R<Vec<TopicPage>> {
    repo::list_topic_pages(&pool, &topic_id).await.map_err(map)
}

#[tauri::command]
async fn create_topic_page(
    topic_id: String,
    name: String,
    id: Option<String>,
    pool: State<'_, SqlitePool>,
) -> R<TopicPage> {
    repo::create_topic_page(&pool, id.as_deref().unwrap_or(&repo::new_id()), &topic_id, &name)
        .await
        .map_err(map)
}

#[tauri::command]
async fn update_topic_page(
    id: String,
    name: Option<String>,
    position: Option<i32>,
    pool: State<'_, SqlitePool>,
) -> R<TopicPage> {
    repo::update_topic_page(&pool, &id, name.as_deref(), position)
        .await
        .map_err(map)
}

#[tauri::command]
async fn delete_topic_page(id: String, pool: State<'_, SqlitePool>) -> R<()> {
    repo::delete_topic_page(&pool, &id).await.map_err(map)
}

// =========================
// Chapter canvas
// =========================

#[tauri::command]
async fn load_chapter_canvas(chapter_id: String, pool: State<'_, SqlitePool>) -> R<ChapterCanvas> {
    repo::load_chapter_canvas(&pool, &chapter_id).await.map_err(map)
}

#[tauri::command]
async fn save_chapter_canvas(
    chapter_id: String,
    snapshot: serde_json::Value,
    tldraw_version: Option<String>,
    pool: State<'_, SqlitePool>,
) -> R<()> {
    repo::save_chapter_canvas(&pool, &chapter_id, &snapshot, tldraw_version.as_deref())
        .await
        .map_err(map)
}

// =========================
// Page presets
// =========================

#[tauri::command]
async fn list_page_presets(pool: State<'_, SqlitePool>) -> R<Vec<PagePreset>> {
    repo::list_page_presets(&pool).await.map_err(map)
}

// =========================
// UI presets
// =========================

#[tauri::command]
async fn list_ui_presets(pool: State<'_, SqlitePool>) -> R<Vec<UiPreset>> {
    repo::list_ui_presets(&pool).await.map_err(map)
}

#[tauri::command]
async fn create_ui_preset(
    name: String,
    config: serde_json::Value,
    pool: State<'_, SqlitePool>,
) -> R<UiPreset> {
    repo::create_ui_preset(&pool, &repo::new_id(), &name, &config)
        .await
        .map_err(map)
}

#[tauri::command]
async fn load_ui_preset(id: String, pool: State<'_, SqlitePool>) -> R<UiPreset> {
    repo::load_ui_preset(&pool, &id).await.map_err(map)
}

#[tauri::command]
async fn update_ui_preset(
    id: String,
    name: Option<String>,
    config: Option<serde_json::Value>,
    pool: State<'_, SqlitePool>,
) -> R<UiPreset> {
    repo::update_ui_preset(&pool, &id, name.as_deref(), config.as_ref())
        .await
        .map_err(map)
}

#[tauri::command]
async fn delete_ui_preset(id: String, pool: State<'_, SqlitePool>) -> R<()> {
    repo::delete_ui_preset(&pool, &id).await.map_err(map)
}

// =========================
// Google Drive backup (desktop shell)
// =========================
//
// The desktop flow talks to Google directly: consent screen in the system
// browser, redirect to a loopback listener, PKCE proof, refresh token in the
// OS keychain. All heavy lifting (token exchange, Drive uploads, archives)
// lives in note-core; only the loopback plumbing is here.

use note_core::backup;
use note_core::google::{self, DriveClient, GoogleConfig, Pkce};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// The tab the system browser lands on after the loopback redirect. `ok` is
/// only true once the authorization code was exchanged AND the refresh token
/// was stored — the tab must never claim success for a connection the app
/// does not actually have.
fn browser_tab_html(ok: bool, detail: Option<&str>) -> String {
    let (heading, body) = if ok {
        (
            "You're connected",
            "You can close this tab and return to the app.",
        )
    } else {
        (
            "Connection failed",
            "Google Drive didn't connect. Close this tab, return to the app and try again.",
        )
    };
    let detail = detail
        .unwrap_or("")
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;");
    format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"referrer\" content=\"no-referrer\"><title>Oort Notes</title></head>\
         <body style=\"font-family: sans-serif; text-align: center; padding-top: 4rem\">\
         <h2>{heading}</h2><p>{body}</p><p style=\"max-width: 42rem; margin: 1rem auto\">{detail}</p>\
         <script>history.replaceState(null, '', '/');</script>\
         </body></html>"
    )
}

/// Writes one complete HTTP response to the loopback client and closes it.
async fn write_browser_response(stream: &mut tokio::net::TcpStream, status: &str, body: &str) {
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        body.len(),
        body
    );
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;
}

/// Percent-decoding for the redirect query parameters.
fn urldecode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(b.len());
    let mut i = 0usize;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(std::str::from_utf8(&b[i + 1..i + 3]).unwrap_or(""), 16)
            {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(if b[i] == b'+' { b' ' } else { b[i] });
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Serves the loopback redirect and returns the `code` once the right `state`
/// comes back, together with the still-open browser connection. The caller
/// answers that connection only after the code exchange and token storage
/// succeed (or writes the failure page when they don't).
async fn wait_for_code(
    listener: tokio::net::TcpListener,
    expected_state: &str,
) -> Result<(String, tokio::net::TcpStream), String> {
    let deadline = std::time::Duration::from_secs(300);
    let mut buf = [0u8; 8192];
    loop {
        let (mut stream, _) = tokio::time::timeout(deadline, listener.accept())
            .await
            .map_err(|_| "timed out waiting for the browser redirect".to_string())?
            .map_err(|e| e.to_string())?;
        let read = tokio::time::timeout(std::time::Duration::from_secs(5), stream.read(&mut buf))
            .await;
        // browsers sometimes open speculative connections that never send a
        // request — ignore them instead of aborting the whole flow
        let read = match read {
            Ok(Ok(n)) if n > 0 => n,
            _ => continue,
        };
        let text = String::from_utf8_lossy(&buf[..read]);
        let target = text.split_whitespace().nth(1).unwrap_or("").to_string();

        if target.contains("favicon") {
            write_browser_response(&mut stream, "404 Not Found", "").await;
            continue;
        }

        let query = target.split('?').nth(1).unwrap_or("");
        let mut code = None;
        let mut state = None;
        let mut denied = None;
        for pair in query.split('&') {
            let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
            match key {
                "code" => code = Some(urldecode(value)),
                "state" => state = Some(urldecode(value)),
                "error" => denied = Some(urldecode(value)),
                _ => {}
            }
        }

        // consent denied / provider error: stop waiting instead of hanging
        // the app until the listener times out
        if state.as_deref() == Some(expected_state) && denied.is_some() {
            let message = "Google authorization was denied or cancelled. Start Connect again and grant access to Google Drive.";
            write_browser_response(
                &mut stream,
                "400 Bad Request",
                &browser_tab_html(false, Some(message)),
            ).await;
            return Err(message.to_string());
        }

        if let (Some(c), Some(s)) = (code, state) {
            if s == expected_state {
                return Ok((c, stream));
            }
        }
        // stray request (prefetch, wrong state) — answer it and keep listening
        let message = "This callback does not match the active sign-in. Return to Oort Notes and start Connect again.";
        write_browser_response(
            &mut stream,
            "400 Bad Request",
            &browser_tab_html(false, Some(message)),
        ).await;
    }
}

#[derive(serde::Serialize)]
struct GoogleStatusView {
    connected: bool,
    email: Option<String>,
    configured: bool,
}

#[tauri::command]
async fn google_status(pool: State<'_, SqlitePool>) -> R<GoogleStatusView> {
    let config = GoogleConfig::load(&pool).await.map_err(map)?;
    let account = repo::load_google_account(&pool).await.map_err(map)?;
    // keychain reads can be slow (Secret Service over dbus); keep them off
    // the async threads, and treat keychain errors as "not connected"
    let token = tokio::task::spawn_blocking(backup::keyring_store::load_refresh_token)
        .await
        .map_err(|e| e.to_string())
        .ok()
        .and_then(|r| r.ok())
        .flatten();
    Ok(GoogleStatusView {
        connected: account.is_some() && token.as_ref().is_some_and(|t| !t.is_empty()),
        email: account.and_then(|a| a.email),
        configured: config.is_some(),
    })
}

#[derive(serde::Serialize)]
struct GoogleConfigView {
    client_id: Option<String>,
    has_secret: bool,
}

#[tauri::command]
async fn google_get_config(pool: State<'_, SqlitePool>) -> R<GoogleConfigView> {
    let config = GoogleConfig::load(&pool).await.map_err(map)?;
    Ok(GoogleConfigView {
        client_id: config.as_ref().map(|c| c.client_id.clone()),
        has_secret: config
            .map(|c| c.client_secret.is_some_and(|s| !s.trim().is_empty()))
            .unwrap_or(false),
    })
}

#[tauri::command]
async fn google_set_config(
    client_id: Option<String>,
    client_secret: Option<String>,
    pool: State<'_, SqlitePool>,
) -> R<()> {
    GoogleConfig::save(&pool, client_id.as_deref(), client_secret.as_deref())
        .await
        .map_err(map)
}

/// Loads the stored auth for desktop: credentials from the database, the
/// refresh token from the OS keychain.
async fn desktop_auth(pool: &SqlitePool) -> Result<backup::BackupAuth, String> {
    let Some(config) = GoogleConfig::load(pool).await.map_err(map)? else {
        return Err("google client id is not configured — set it in Settings → Backup".to_string());
    };
    let token = tokio::task::spawn_blocking(backup::keyring_store::load_refresh_token)
        .await
        .map_err(|e| e.to_string())?
        .map_err(map)?
        .filter(|t| !t.is_empty());
    let refresh_token =
        token.ok_or_else(|| "google drive is not connected".to_string())?;
    Ok(backup::BackupAuth {
        config,
        refresh_token,
    })
}

#[tauri::command]
async fn google_connect(pool: State<'_, SqlitePool>) -> R<GoogleStatusView> {
    let config = GoogleConfig::load(&pool)
        .await
        .map_err(map)?
        .ok_or_else(|| "google client id is not configured — set it in Settings → Backup".to_string())?;
    config.configured().map_err(map)?;

    // 1. loopback listener picks a free port; that URL is the redirect_uri
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let redirect_uri = format!("http://127.0.0.1:{port}");

    // 2. consent screen in the user's system browser
    let pkce = Pkce::generate();
    let state_param = google::oauth::random_state();
    let url = google::build_auth_url(&config, &redirect_uri, &state_param, &pkce).map_err(map)?;
    tauri_plugin_opener::open_url(&url, None::<&str>)
        .map_err(|e| format!("could not open the browser: {e}"))?;

    // 3. wait for the redirect with the authorization code (the browser
    // connection stays open so we can answer with the real outcome)
    let (code, mut browser) = wait_for_code(listener, &state_param).await?;

    // Bound every Google call: a stalled network must surface as an error,
    // not leave the app stuck on "Connecting…" forever.
    let http = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(45))
        .build()
        .map_err(|e| e.to_string())?;

    // 4. exchange the code + persist the token. Everything must succeed before
    // the browser tab is told the connection worked.
    let result = async {
        let tokens = google::exchange_code(&http, &config, &redirect_uri, &code, &pkce.verifier)
            .await
            .map_err(|error| format!("Google token exchange failed: {error}"))?;
        let refresh_token = tokens
            .refresh_token
            .filter(|token| !token.trim().is_empty())
            .ok_or_else(|| "Google did not return a refresh token. Start Connect again and approve offline Drive access.".to_string())?;
        let email = google::fetch_userinfo_email(&http, &config, &tokens.access_token).await;

        // refresh token → OS keychain; identity → database (no secret there)
        let token_for_keyring = refresh_token.clone();
        tokio::task::spawn_blocking(move || {
            backup::keyring_store::store_refresh_token(&token_for_keyring)?;
            let saved = backup::keyring_store::load_refresh_token()?;
            if saved.as_deref() != Some(token_for_keyring.as_str()) {
                return Err(note_core::CoreError::Internal(
                    "OS credential storage verification failed".into(),
                ));
            }
            Ok(())
        })
        .await
        .map_err(|_| "Could not finish saving the Google token to the OS credential store.".to_string())?
        .map_err(|error| format!("Could not save the Google token to the OS credential store: {error}"))?;
        repo::save_google_account(&pool, email.as_deref(), None, google::SCOPES)
            .await
            .map_err(|error| format!("Could not save the connected Google account to the local database: {error}"))?;

        Ok::<_, String>((email, refresh_token))
    }
    .await;

    match result {
        Ok((email, refresh_token)) => {
            write_browser_response(&mut browser, "200 OK", &browser_tab_html(true, None)).await;

            // first backup in the background: the connect command returns as
            // soon as the account is stored, so the app flips to Connected
            // immediately instead of waiting on the upload (a large workspace
            // used to keep the command — and the UI — pending for minutes)
            let pool2 = pool.inner().clone();
            let client = DriveClient::new(config, refresh_token);
            tauri::async_runtime::spawn(async move {
                if let Err(e) = backup::run_backup(&pool2, &client).await {
                    tracing::warn!("first backup after connect failed: {e}");
                }
            });

            Ok(GoogleStatusView {
                connected: true,
                email,
                configured: true,
            })
        }
        Err(e) => {
            tracing::warn!("google connect failed: {e}");
            write_browser_response(
                &mut browser,
                "500 Internal Server Error",
                &browser_tab_html(false, Some(&e)),
            )
            .await;
            Err(e)
        }
    }
}

#[tauri::command]
async fn google_disconnect(pool: State<'_, SqlitePool>) -> R<()> {
    // revoke is best-effort: a dead network must not strand the local state
    if let Some(config) = GoogleConfig::load(&pool).await.map_err(map)? {
        if let Ok(Some(token)) = tokio::task::spawn_blocking(backup::keyring_store::load_refresh_token)
            .await
            .map_err(|e| e.to_string())?
        {
            let http = reqwest::Client::new();
            let _ = google::revoke_token(&http, &config, &token).await;
        }
    }
    tokio::task::spawn_blocking(backup::keyring_store::delete_refresh_token)
        .await
        .map_err(|e| e.to_string())?
        .map_err(map)?;
    repo::clear_google_account(&pool).await.map_err(map)?;
    Ok(())
}

#[tauri::command]
async fn get_backup_settings(pool: State<'_, SqlitePool>) -> R<note_core::BackupSettings> {
    repo::load_backup_settings(&pool).await.map_err(map)
}

#[tauri::command]
async fn update_backup_settings(
    settings: note_core::BackupSettings,
    pool: State<'_, SqlitePool>,
) -> R<note_core::BackupSettings> {
    repo::save_backup_settings(&pool, &settings)
        .await
        .map_err(map)
}

#[tauri::command]
async fn run_backup_now(pool: State<'_, SqlitePool>) -> R<Option<backup::BackupRun>> {
    let auth = desktop_auth(&pool).await?;
    let client = DriveClient::new(auth.config, auth.refresh_token);
    backup::run_backup(&pool, &client).await.map_err(map)
}

/// Local-only backup state — never blocked by an unreachable Drive.
#[tauri::command]
async fn backup_status(pool: State<'_, SqlitePool>) -> R<backup::BackupStatus> {
    backup::status(&pool).await.map_err(map)
}

/// What sits in the app data folder, for the import offer on a fresh install.
#[tauri::command]
async fn drive_backup_info(pool: State<'_, SqlitePool>) -> R<backup::DriveBackupInfo> {
    let auth = desktop_auth(&pool).await?;
    let client = DriveClient::new(auth.config, auth.refresh_token);
    backup::drive_backup_info(&client).await.map_err(map)
}

#[tauri::command]
async fn import_backup(pool: State<'_, SqlitePool>) -> R<backup::RestoreResult> {
    let auth = desktop_auth(&pool).await?;
    let client = DriveClient::new(auth.config, auth.refresh_token);
    backup::import_backup(&pool, &client).await.map_err(map)
}

// =========================
// App
// =========================

#[tauri::command]
async fn ping() -> R<String> {
    note_core::ping().await.map_err(map)
}

// =========================
// Native window caption panel (tauri-plugin-decoration)
// =========================

// adds activate_decoration / restore_decoration / set_traffic_lights_inset
use tauri_plugin_decoration::WebviewWindowExt;

async fn restore_and_show(
    window: &WebviewWindow,
    activation_error: impl std::fmt::Display,
) -> Result<&'static str, String> {
    let restore_error = window.restore_decoration().await.err();
    let show_error = window.show().err();

    match (restore_error, show_error) {
        (None, None) => Ok("native"),
        (Some(restore), None) => Err(format!(
            "custom decoration failed ({activation_error}); native restoration failed ({restore}), but the window was revealed"
        )),
        (None, Some(show)) => Err(format!(
            "custom decoration failed ({activation_error}); native fallback could not be revealed ({show})"
        )),
        (Some(restore), Some(show)) => Err(format!(
            "custom decoration failed ({activation_error}); native restoration failed ({restore}); revealing the fallback also failed ({show})"
        )),
    }
}

/// Called by the frontend after mount: swaps the native frame for the
/// embedded caption panel and reveals the (initially hidden) window. Falls
/// back to the plain native titlebar only after backoff retries — at cold
/// boot the one-shot activation sometimes loses an internal race, and the
/// same call succeeds right after (that used to leave the default header
/// in place until the user refreshed the page).
#[tauri::command]
async fn activate_and_show(window: WebviewWindow) -> Result<&'static str, String> {
    let mut last_error = String::from("activation failed");
    for attempt in 0..5u32 {
        match window.activate_decoration().await {
            Ok(()) => {
                if let Err(error) = set_traffic_lights_inset(&window).await {
                    last_error = error;
                } else if let Err(error) = window.show() {
                    last_error = error.to_string();
                } else {
                    return Ok("custom");
                }
            }
            Err(error) => last_error = error.to_string(),
        }
        if attempt < 4 {
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        }
    }
    restore_and_show(&window, last_error).await
}

/// One activation step's macOS traffic-light positioning; a no-op platform
/// elsewhere (kept as cfg'd helpers so the retry loop stays cfg-free).
#[cfg(target_os = "macos")]
async fn set_traffic_lights_inset(window: &WebviewWindow) -> Result<(), String> {
    window
        .set_traffic_lights_inset(16.0, 20.0)
        .await
        .map_err(|error| format!("traffic lights: {error}"))
}

#[cfg(not(target_os = "macos"))]
async fn set_traffic_lights_inset(_window: &WebviewWindow) -> Result<(), String> {
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // development convenience: picks up the repo-root .env (searches cwd and
    // upward). Existing environment variables always win.
    dotenvy::dotenv().ok();

    tauri::Builder::default()
        .manage(std::sync::Arc::new(chatgpt::ChatgptState::default()))
        // window chrome: must register before any webview is created
        .plugin(tauri_plugin_decoration::init())
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // auto-update is a desktop-only concern
            #[cfg(desktop)]
            app.handle()
                .plugin(tauri_plugin_updater::Builder::new().build())?;

            let db_dir = app
                .path()
                .app_data_dir()
                .expect("app data dir unavailable");
            std::fs::create_dir_all(&db_dir).expect("create app data dir");

            let database_url = format!("sqlite://{}", db_dir.join("oort.db").display());
            let pool = tauri::async_runtime::block_on(async {
                note_core::init_pool(&database_url)
                    .await
                    .expect("failed to init database")
            });
            app.manage(pool.clone());

            // scheduled backups: the refresh token lives in the OS keychain
            let scheduler_pool = pool.clone();
            tauri::async_runtime::spawn(async move {
                let store = backup::keyring_store::KeyringTokenStore::new(scheduler_pool.clone());
                backup::scheduler_loop(scheduler_pool, std::sync::Arc::new(store)).await;
            });

            // AI: the canvas bridge + the local MCP server both live here.
            let bridge = std::sync::Arc::new(ai_bridge::DesktopBridge::new(
                app.handle().clone(),
            ));
            app.manage(bridge.clone());
            let shared = std::sync::Arc::new(ai_mcp::ArcMcpShared {
                pool: pool.clone(),
                bridge,
            });
            tauri::async_runtime::spawn(ai_mcp::run(app.handle().clone(), shared));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            activate_and_show,
            ping,
            create_notebook,
            list_notebooks,
            update_notebook_flags,
            load_notebook,
            delete_notebook,
            export_notebook,
            import_notebook,
            export_share,
            import_share,
            write_oort_export,
            read_oort_import,
            create_chapter,
            list_chapters,
            load_chapter,
            delete_chapter,
            set_chapter_ui_preset,
            update_chapter,
            create_topic,
            list_topics,
            load_topic,
            update_topic,
            delete_topic,
            list_topic_pages,
            create_topic_page,
            update_topic_page,
            delete_topic_page,
            load_chapter_canvas,
            save_chapter_canvas,
            list_page_presets,
            list_ui_presets,
            create_ui_preset,
            load_ui_preset,
            update_ui_preset,
            delete_ui_preset,
            google_status,
            google_get_config,
            google_set_config,
            google_connect,
            google_disconnect,
            get_backup_settings,
            update_backup_settings,
            run_backup_now,
            backup_status,
            drive_backup_info,
            import_backup,
            set_active_canvas,
            get_ai_config,
            get_image_settings,
            save_image_settings,
            get_ai_provider,
            set_ai_provider,
            chatgpt_status,
            chatgpt_begin_login,
            chatgpt_cancel_login,
            chatgpt_open_login,
            chatgpt_select_account,
            chatgpt_logout,
            chatgpt_models,
            chatgpt_acknowledge_plan,
            chatgpt_open_usage,
            set_ai_config,
            set_api_key,
            has_api_key,
            clear_api_key,
            list_tool_names,
            get_mcp_connection_info,
            rotate_mcp_token,
            ai_chat,
            ai_cancel_turn,
            canvas_result,
            icon_search,
            icon_set_data,
            bookmarks::bookmark_unfurl,
            canvas_layout::resize_topic_pages,
            external_links::open_external_url,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
