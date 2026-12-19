use base64::{engine::general_purpose::STANDARD, Engine};
use jsonwebtoken::{encode, Algorithm, EncodingKey, Header};
use note_core::{
    ai::{
        bridge::CallOrigin,
        chatgpt::{
            oauth::{self, Attempt, Callback, Credentials, TokenReply},
            responses::{self, ResponsesClient, SseDecoder, TokenSource},
            vault,
        },
        dispatch::DispatchCtx,
        llm::HistoryMessage,
        provider::{self, AiProvider, ProviderConfig},
    },
    init_memory_pool, CoreError,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    future::Future,
    pin::Pin,
    sync::{atomic::AtomicBool, Arc},
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

#[path = "../../../apps/desktop/src-tauri/src/chatgpt/callback.rs"]
mod desktop_callback;

fn attempt(client: Option<&str>) -> Attempt {
    Attempt::new(
        "http://127.0.0.1:54321/auth/callback".into(),
        client.map(String::from),
        None,
    )
}

#[test]
fn dynamic_registration_has_fresh_pkce_state_nonce_and_no_secret_or_token_hint() {
    let first = attempt(None);
    let second = attempt(None);
    assert_ne!(first.state, second.state);
    assert_ne!(first.nonce, second.nonce);
    assert_ne!(first.verifier, second.verifier);
    let url = url::Url::parse(
        &first
            .authorization_url("urn:uuid:test-host", None, false)
            .unwrap(),
    )
    .unwrap();
    let fields: HashMap<_, _> = url.query_pairs().into_owned().collect();
    assert_eq!(fields["client_id"], "dynamic_agent_client");
    assert_eq!(fields["agent_name_hint"], "Oort Notes");
    assert_eq!(fields["ext_agent_host_id"], "urn:uuid:test-host");
    assert_eq!(fields["resource"], oauth::RESOURCE);
    assert_eq!(fields["code_challenge_method"], "S256");
    assert_ne!(fields["code_challenge"], first.verifier);
    assert!(fields["scope"].contains(oauth::PLAN_SCOPE));
    assert!(!fields.contains_key("client_secret"));
    assert!(!fields.contains_key("id_token_hint"));
    assert!(!fields.contains_key("prompt"));
    let returning = attempt(Some("oaiapp_saved"));
    let url = url::Url::parse(
        &returning
            .authorization_url("urn:uuid:test-host", Some("test@example.invalid"), true)
            .unwrap(),
    )
    .unwrap();
    let fields: HashMap<_, _> = url.query_pairs().into_owned().collect();
    assert_eq!(fields["client_id"], "oaiapp_saved");
    assert!(!fields.contains_key("agent_name_hint"));
    assert_eq!(fields["prompt"], "consent");
}

#[test]
fn callback_binds_state_registration_and_path_without_accepting_duplicates() {
    let fresh = attempt(None);
    let target = format!(
        "/auth/callback?state={}&code=test-code&client_id=oaiapp_issued",
        fresh.state
    );
    assert!(
        matches!(oauth::parse_callback(&target, &fresh).unwrap(), Callback::Authorized { client_id, .. } if client_id == "oaiapp_issued")
    );
    for target in [
        "/auth/callback?state=wrong&code=test-code&client_id=oaiapp_bad".to_string(),
        format!(
            "/auth/callback?state={}&state={}&code=test",
            fresh.state, fresh.state
        ),
        format!(
            "/auth/callback?state={}&code=test&client_id=dynamic_agent_client",
            fresh.state
        ),
        format!(
            "/wrong?state={}&code=test&client_id=oaiapp_issued",
            fresh.state
        ),
        format!(
            "//evil.invalid/auth/callback?state={}&code=test&client_id=oaiapp_issued",
            fresh.state
        ),
    ] {
        assert!(oauth::parse_callback(&target, &fresh).is_err());
    }
    assert!(matches!(
        oauth::parse_callback(
            &format!("/auth/callback?state={}&error=access_denied", fresh.state),
            &fresh
        )
        .unwrap(),
        Callback::Denied
    ));
    let returning = attempt(Some("oaiapp_saved"));
    assert!(oauth::parse_callback(
        &format!(
            "/auth/callback?state={}&code=test&client_id=oaiapp_different",
            returning.state
        ),
        &returning
    )
    .is_err());
    assert!(
        matches!(oauth::parse_callback(&format!("/auth/callback?state={}&code=test", returning.state), &returning).unwrap(), Callback::Authorized { client_id, .. } if client_id == "oaiapp_saved")
    );
}

fn signed_identity(mut claims: Value) -> (String, jsonwebtoken::jwk::JwkSet) {
    let fixture: Value =
        serde_json::from_str(include_str!("fixtures/chatgpt-jwt-test.json")).unwrap();
    let key = STANDARD
        .decode(fixture["private_der"].as_str().unwrap())
        .unwrap();
    claims["iat"] = json!(oauth::now());
    let mut header = Header::new(Algorithm::RS256);
    header.kid = Some("oort-test".into());
    let token = encode(&header, &claims, &EncodingKey::from_rsa_der(&key)).unwrap();
    (
        token,
        serde_json::from_value(fixture["jwks"].clone()).unwrap(),
    )
}

#[test]
fn identity_tokens_require_trusted_signature_issuer_audience_nonce_and_subject() {
    let claims = json!({"iss":oauth::ISSUER,"aud":"oaiapp_test","sub":"test-subject","exp":oauth::now()+3600,"nonce":"test-nonce","email":"test@example.invalid"});
    let (token, keys) = signed_identity(claims.clone());
    let identity = oauth::validate_identity(
        &token,
        "oaiapp_test",
        Some("test-nonce"),
        Some("test-subject"),
        &keys,
    )
    .unwrap();
    assert_eq!(identity.sub, "test-subject");
    assert!(
        oauth::validate_identity(&token, "oaiapp_wrong", Some("test-nonce"), None, &keys).is_err()
    );
    assert!(
        oauth::validate_identity(&token, "oaiapp_test", Some("wrong-nonce"), None, &keys).is_err()
    );
    assert!(oauth::validate_identity(
        &token,
        "oaiapp_test",
        Some("test-nonce"),
        Some("wrong-subject"),
        &keys
    )
    .is_err());
    for (key, value) in [
        ("iss", json!("https://evil.invalid")),
        ("exp", json!(oauth::now() - 60)),
        ("sub", json!("")),
    ] {
        let mut bad = claims.clone();
        bad[key] = value;
        let (token, keys) = signed_identity(bad);
        assert!(
            oauth::validate_identity(&token, "oaiapp_test", Some("test-nonce"), None, &keys)
                .is_err()
        );
    }
    let hmac = encode(
        &Header::new(Algorithm::HS256),
        &claims,
        &EncodingKey::from_secret(b"synthetic-test-secret"),
    )
    .unwrap();
    assert!(
        oauth::validate_identity(&hmac, "oaiapp_test", Some("test-nonce"), None, &keys).is_err()
    );
    let mut parts: Vec<_> = token.split('.').map(String::from).collect();
    parts[1] = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(br#"{"sub":"tampered"}"#);
    assert!(oauth::validate_identity(&parts.join("."), "oaiapp_test", None, None, &keys).is_err());
}

#[test]
fn refresh_replaces_rotating_tokens_and_does_not_invent_plan_permission() {
    let first: TokenReply = serde_json::from_value(json!({"access_token":"access-1","refresh_token":"refresh-1","id_token":"id-1","token_type":"Bearer","expires_in":3600,"scope":oauth::SCOPES})).unwrap();
    let first = Credentials::from_reply(first, None).unwrap();
    let next: TokenReply = serde_json::from_value(json!({"access_token":"access-2","refresh_token":"refresh-2","token_type":"Bearer","expires_in":3600})).unwrap();
    let next = Credentials::from_reply(next, Some(&first)).unwrap();
    assert_eq!(next.access_token, "access-2");
    assert_eq!(next.refresh_token.as_deref(), Some("refresh-2"));
    assert_eq!(next.id_token, "id-1");
    assert!(next.plan_enabled());
    let identity_only: TokenReply =
        serde_json::from_value(json!({"id_token":"id-only","scope":"openid profile email"}))
            .unwrap();
    assert!(!Credentials::from_reply(identity_only, None)
        .unwrap()
        .plan_enabled());
    assert!(oauth::RequestFailure {
        status: Some(400),
        code: Some("refresh_token_reused".into()),
        request_id: None
    }
    .terminal_refresh());
    assert!(!oauth::RequestFailure {
        status: Some(503),
        code: None,
        request_id: None
    }
    .terminal_refresh());
}

#[test]
fn protected_vault_handles_large_tokens_and_rejects_tampering_and_wrong_keys() {
    let key = vault::new_key();
    let plaintext = format!("synthetic-access-token:{}", "x".repeat(12000));
    let first = vault::seal(&key, plaintext.as_bytes()).unwrap();
    let second = vault::seal(&key, plaintext.as_bytes()).unwrap();
    assert_ne!(first, second);
    assert!(!first.contains("synthetic-access-token"));
    assert_eq!(vault::unseal(&key, &first).unwrap(), plaintext.as_bytes());
    assert!(vault::unseal(&vault::new_key(), &first).is_err());
    let mut value: Value = serde_json::from_str(&first).unwrap();
    let mut bytes = STANDARD
        .decode(value["ciphertext"].as_str().unwrap())
        .unwrap();
    bytes[0] ^= 1;
    value["ciphertext"] = json!(STANDARD.encode(bytes));
    assert!(vault::unseal(&key, &value.to_string()).is_err());
}

#[test]
fn responses_are_stateless_namespaced_and_replay_encrypted_reasoning() {
    let body = responses::request_body(
        "test-model",
        &[json!({"role":"user","content":"Hello"})],
        None,
    );
    assert_eq!(body["store"], false);
    assert_eq!(body["stream"], true);
    assert_eq!(body["tools"][0]["type"], "namespace");
    assert_eq!(body["tools"][0]["name"], "oort");
    for key in [
        "previous_response_id",
        "temperature",
        "max_output_tokens",
        "metadata",
        "conversation",
    ] {
        assert!(body.get(key).is_none());
    }
    let item = responses::replay_item(json!({"type":"reasoning","id":"reason-1","encrypted_content":"opaque-encrypted-reasoning","summary":[],"created_by":"output-only"})).unwrap();
    assert_eq!(item["encrypted_content"], "opaque-encrypted-reasoning");
    assert!(item.get("created_by").is_none());
    assert!(item.get("content").is_none());
    let history = [HistoryMessage {
        role: "user".into(),
        content: "Hello".into(),
    }];
    assert_eq!(responses::history_input(&history, "Hello").len(), 1);
}

#[test]
fn sse_decoder_preserves_split_utf8_and_mixed_frame_endings() {
    let text = "data: {\"type\":\"response.output_text.delta\",\"delta\":\"你好\"}\r\n\r\ndata: {\"type\":\"response.completed\",\"response\":{\"status\":\"completed\"}}\n\n";
    let mut decoder = SseDecoder::default();
    let mut events = Vec::new();
    for byte in text.as_bytes() {
        events.extend(decoder.feed(&[*byte]).unwrap());
    }
    assert_eq!(events.len(), 2);
    assert_eq!(events[0]["delta"], "你好");
}

#[tokio::test]
async fn provider_defaults_and_model_selection_never_change_the_api_key_configuration() {
    let pool = init_memory_pool().await.unwrap();
    assert_eq!(
        provider::load(&pool).await.unwrap().provider,
        AiProvider::Api
    );
    let next = provider::save(
        &pool,
        &ProviderConfig {
            provider: AiProvider::Chatgpt,
            chatgpt_model: Some(" test-model ".into()),
        },
    )
    .await
    .unwrap();
    assert_eq!(next.chatgpt_model.as_deref(), Some("test-model"));
    assert_eq!(
        note_core::ai::config::load_config(&pool)
            .await
            .unwrap()
            .model,
        "gpt-4o-mini"
    );
}

#[tokio::test]
async fn callback_listener_cancellation_preserves_no_open_login_listener() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let attempt = Attempt::new(format!("http://{address}/auth/callback"), None, None);
    let cancel = Arc::new(tokio::sync::Notify::new());
    cancel.notify_one();
    assert!(desktop_callback::wait(listener, &attempt, cancel)
        .await
        .is_err());
    assert!(tokio::net::TcpStream::connect(address).await.is_err());
}

#[tokio::test]
async fn callback_listener_rejects_a_wrong_host_and_returns_the_verified_callback() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let attempt = Attempt::new(format!("http://{address}/auth/callback"), None, None);
    let target = format!(
        "/auth/callback?state={}&code=synthetic-code&client_id=oaiapp_test",
        attempt.state
    );
    let task = tokio::spawn(async move {
        let (code, id, mut browser) =
            desktop_callback::wait(listener, &attempt, Arc::new(tokio::sync::Notify::new()))
                .await
                .unwrap();
        desktop_callback::respond(&mut browser, true).await;
        (code, id)
    });
    let mut bad = tokio::net::TcpStream::connect(address).await.unwrap();
    bad.write_all(format!("GET {target} HTTP/1.1\r\nHost: wrong.invalid\r\n\r\n").as_bytes())
        .await
        .unwrap();
    let mut response = String::new();
    tokio::time::timeout(
        std::time::Duration::from_secs(3),
        bad.read_to_string(&mut response),
    )
    .await
    .unwrap()
    .unwrap();
    assert!(response.starts_with("HTTP/1.1 400"));
    let mut browser = tokio::net::TcpStream::connect(address).await.unwrap();
    browser
        .write_all(format!("GET {target} HTTP/1.1\r\nHost: {address}\r\n\r\n").as_bytes())
        .await
        .unwrap();
    response.clear();
    tokio::time::timeout(
        std::time::Duration::from_secs(3),
        browser.read_to_string(&mut response),
    )
    .await
    .unwrap()
    .unwrap();
    assert!(response.starts_with("HTTP/1.1 200"));
    assert!(!response.contains("synthetic-code"));
    let (code, id) = task.await.unwrap();
    assert_eq!(code, "synthetic-code");
    assert_eq!(id, "oaiapp_test");
}

struct StaticToken;
impl TokenSource for StaticToken {
    fn access_token(&self) -> Pin<Box<dyn Future<Output = Result<String, CoreError>> + Send + '_>> {
        Box::pin(async { Ok("synthetic-oauth-token".into()) })
    }
}

async fn mock_streams(replies: Vec<Vec<Value>>) -> (String, tokio::task::JoinHandle<Vec<Value>>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let root = format!("http://{}/v1", listener.local_addr().unwrap());
    let task = tokio::spawn(async move {
        let mut requests = Vec::new();
        for events in replies {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut data = Vec::new();
            let mut chunk = [0u8; 8192];
            let start = loop {
                let n = socket.read(&mut chunk).await.unwrap();
                assert!(n > 0);
                data.extend_from_slice(&chunk[..n]);
                if let Some(i) = data.windows(4).position(|w| w == b"\r\n\r\n") {
                    break i + 4;
                }
            };
            let headers = String::from_utf8_lossy(&data[..start]);
            assert!(headers
                .to_ascii_lowercase()
                .contains("authorization: bearer synthetic-oauth-token"));
            assert_eq!(headers.split_whitespace().nth(1), Some("/v1/responses"));
            let length: usize = headers
                .lines()
                .find_map(|line| {
                    line.to_ascii_lowercase()
                        .strip_prefix("content-length:")
                        .map(|s| s.trim().parse().unwrap())
                })
                .unwrap();
            while data.len() < start + length {
                let n = socket.read(&mut chunk).await.unwrap();
                assert!(n > 0);
                data.extend_from_slice(&chunk[..n]);
            }
            requests.push(serde_json::from_slice(&data[start..start + length]).unwrap());
            let body = events
                .into_iter()
                .map(|event| format!("data: {event}\n\n"))
                .collect::<String>();
            socket.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).await.unwrap();
        }
        requests
    });
    (root, task)
}

fn done_item(index: u64, item: Value) -> Value {
    json!({"type":"response.output_item.done","output_index":index,"item":item})
}
fn completed() -> Value {
    json!({"type":"response.completed","response":{"status":"completed","output":[]}})
}

#[tokio::test]
async fn native_agent_replays_full_history_and_only_executes_tools_after_completion() {
    let (root, server) = mock_streams(vec![vec![
        json!({"type":"response.reasoning_summary_text.delta","delta":"Inspect available canvases"}),
        done_item(0, json!({"type":"reasoning","id":"reason-1","encrypted_content":"encrypted-test-state","summary":[{"type":"summary_text","text":"Inspect available canvases"}]})),
        done_item(1, json!({"type":"function_call","namespace":"oort","name":"list_canvases","call_id":"call-1","arguments":"{}"})), completed(),
    ], vec![
        json!({"type":"response.output_text.delta","delta":"Ready"}),
        done_item(0, json!({"type":"message","role":"assistant","content":[{"type":"output_text","text":"Ready"}]})), completed(),
    ]]).await;
    let pool = init_memory_pool().await.unwrap();
    let ctx = DispatchCtx {
        pool: &pool,
        bridge: None,
        origin: CallOrigin::Assistant,
    };
    let client = ResponsesClient::with_endpoint(StaticToken, &root).unwrap();
    let mut deltas = Vec::new();
    let events = responses::run_agent(
        &client,
        "test-model",
        &ctx,
        &[],
        "List canvases",
        None,
        &AtomicBool::new(false),
        |_| {},
        |event| deltas.push(event),
    )
    .await
    .unwrap();
    assert_eq!(events.last().unwrap().text, "Ready");
    assert!(events
        .iter()
        .any(|e| e.tool.as_deref() == Some("list_canvases") && e.ok == Some(true)));
    assert!(deltas.iter().any(|e| e.delta == "Ready"));
    assert!(deltas.iter().any(|e| e.reasoning && e.delta == "Inspect available canvases"));
    assert!(events.iter().any(|e| e.role == "reasoning" && e.text == "Inspect available canvases"));
    assert!(!serde_json::to_string(&events).unwrap().contains("encrypted-test-state"));
    let tool_events: Vec<_> = events.iter().filter(|e| e.tool.as_deref() == Some("list_canvases")).collect();
    assert_eq!(tool_events.len(), 2);
    assert_eq!(tool_events[0].state.as_deref(), Some("input-available"));
    assert_eq!(tool_events[1].state.as_deref(), Some("output-available"));
    assert_eq!(tool_events[0].call_id, tool_events[1].call_id);
    assert_eq!(tool_events[0].input, Some(json!({})));
    let requests = server.await.unwrap();
    assert!(requests[1]["input"]
        .as_array()
        .unwrap()
        .iter()
        .any(|item| item["encrypted_content"] == "encrypted-test-state"));
    assert!(requests[1]["input"]
        .as_array()
        .unwrap()
        .iter()
        .any(|item| item["type"] == "function_call_output" && item["call_id"] == "call-1"));
    assert_eq!(requests[1]["store"], false);
    assert!(requests[1].get("previous_response_id").is_none());
}

#[tokio::test]
async fn interrupted_streams_do_not_execute_pending_mutations() {
    let (root, server) = mock_streams(vec![vec![done_item(0, json!({"type":"function_call","namespace":"oort","name":"create_notebook","call_id":"call-1","arguments":"{\"name\":\"Must not exist\"}"}))]]).await;
    let pool = init_memory_pool().await.unwrap();
    let ctx = DispatchCtx {
        pool: &pool,
        bridge: None,
        origin: CallOrigin::Assistant,
    };
    let client = ResponsesClient::with_endpoint(StaticToken, &root).unwrap();
    assert!(responses::run_agent(
        &client,
        "test-model",
        &ctx,
        &[],
        "Test",
        None,
        &AtomicBool::new(false),
        |_| {},
        |_| {}
    )
    .await
    .is_err());
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM notebooks")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 0);
    server.await.unwrap();
}
