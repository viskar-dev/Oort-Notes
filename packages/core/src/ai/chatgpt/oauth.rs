use std::collections::HashMap;
use std::fmt;
use std::time::{SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use jsonwebtoken::{decode, decode_header, jwk::JwkSet, Algorithm, DecodingKey, Validation};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use url::Url;

use crate::CoreError;

pub const ISSUER: &str = "https://auth.openai.com";
pub const AUTHORIZE: &str = "https://auth.openai.com/api/accounts/authorize";
pub const TOKEN: &str = "https://auth.openai.com/api/accounts/oauth/token";
pub const DISCOVERY: &str = "https://auth.openai.com/.well-known/openid-configuration";
pub const JWKS: &str = "https://auth.openai.com/.well-known/jwks.json";
pub const RESOURCE: &str = "https://api.openai.com/v1";
pub const DYNAMIC_CLIENT: &str = "dynamic_agent_client";
pub const PLAN_SCOPE: &str = "chatgpt.tokens.use.direct";
pub const SCOPES: &str =
    "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";

pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

pub fn random_value() -> String {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn secure_eq(left: &str, right: &str) -> bool {
    Sha256::digest(left.as_bytes())
        .ct_eq(&Sha256::digest(right.as_bytes()))
        .into()
}

pub struct Attempt {
    pub state: String,
    pub nonce: String,
    pub verifier: String,
    pub redirect_uri: String,
    pub client_id: Option<String>,
    pub expected_subject: Option<String>,
}

impl Attempt {
    pub fn new(
        redirect_uri: String,
        client_id: Option<String>,
        expected_subject: Option<String>,
    ) -> Self {
        Self {
            state: random_value(),
            nonce: random_value(),
            verifier: random_value(),
            redirect_uri,
            client_id,
            expected_subject,
        }
    }

    pub fn authorization_url(
        &self,
        host_id: &str,
        email: Option<&str>,
        enable_plan: bool,
    ) -> Result<String, CoreError> {
        let mut url = Url::parse(AUTHORIZE)?;
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(self.verifier.as_bytes()));
        url.query_pairs_mut()
            .append_pair(
                "client_id",
                self.client_id.as_deref().unwrap_or(DYNAMIC_CLIENT),
            )
            .append_pair("ext_agent_host_id", host_id)
            .append_pair("response_type", "code")
            .append_pair("redirect_uri", &self.redirect_uri)
            .append_pair("scope", SCOPES)
            .append_pair("resource", RESOURCE)
            .append_pair("state", &self.state)
            .append_pair("nonce", &self.nonce)
            .append_pair("code_challenge_method", "S256")
            .append_pair("code_challenge", &challenge);
        if self.client_id.is_none() {
            url.query_pairs_mut()
                .append_pair("agent_name_hint", "Oort Notes");
        }
        if let Some(email) = email {
            url.query_pairs_mut().append_pair("login_hint", email);
        }
        if enable_plan {
            url.query_pairs_mut().append_pair("prompt", "consent");
        }
        Ok(url.into())
    }
}

pub enum Callback {
    Authorized { code: String, client_id: String },
    Denied,
}

pub fn parse_callback(target: &str, attempt: &Attempt) -> Result<Callback, CoreError> {
    let expected = Url::parse(&attempt.redirect_uri)?;
    let actual = expected.join(target)?;
    if !target.starts_with('/')
        || actual.origin() != expected.origin()
        || actual.path() != "/auth/callback"
        || actual.fragment().is_some()
    {
        return Err(CoreError::Ai("Unexpected ChatGPT callback address".into()));
    }
    let mut values = HashMap::new();
    for (key, value) in actual.query_pairs() {
        if values
            .insert(key.into_owned(), value.into_owned())
            .is_some()
        {
            return Err(CoreError::Ai(
                "Duplicate ChatGPT callback parameters".into(),
            ));
        }
    }
    if !values
        .get("state")
        .is_some_and(|state| secure_eq(state, &attempt.state))
    {
        return Err(CoreError::Ai("ChatGPT sign-in state did not match".into()));
    }
    if values.contains_key("error") {
        return Ok(Callback::Denied);
    }
    let code = values
        .remove("code")
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            CoreError::Ai("ChatGPT callback is missing its authorization code".into())
        })?;
    let client_id = match (&attempt.client_id, values.remove("client_id")) {
        (Some(expected), Some(actual)) if expected != &actual => {
            return Err(CoreError::Ai(
                "ChatGPT returned a different account registration".into(),
            ))
        }
        (Some(expected), _) => expected.clone(),
        (None, Some(id)) if !id.is_empty() && id != DYNAMIC_CLIENT && id.len() <= 256 => id,
        _ => {
            return Err(CoreError::Ai(
                "ChatGPT registration did not return an issued client ID".into(),
            ))
        }
    };
    Ok(Callback::Authorized { code, client_id })
}

#[derive(Clone, Serialize, Deserialize)]
pub struct TokenReply {
    #[serde(default)]
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub id_token: Option<String>,
    #[serde(default)]
    pub token_type: String,
    #[serde(default)]
    pub expires_in: i64,
    pub scope: Option<String>,
    pub earliest_refresh_at: Option<Value>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Credentials {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub id_token: String,
    pub expires_at: i64,
    pub earliest_refresh_at: Option<i64>,
    pub scopes: Vec<String>,
}

impl Credentials {
    pub fn plan_enabled(&self) -> bool {
        self.scopes.iter().any(|scope| scope == PLAN_SCOPE)
    }

    pub fn from_reply(reply: TokenReply, previous: Option<&Self>) -> Result<Self, CoreError> {
        let scopes: Vec<String> = match reply.scope {
            Some(scopes) => scopes.split_whitespace().map(String::from).collect(),
            None => previous.map(|p| p.scopes.clone()).unwrap_or_default(),
        };
        if scopes.iter().any(|scope| scope == PLAN_SCOPE)
            && (!reply.token_type.eq_ignore_ascii_case("bearer")
                || reply.expires_in <= 0
                || reply.access_token.is_empty())
        {
            return Err(CoreError::Ai(
                "ChatGPT returned an invalid access-token response".into(),
            ));
        }
        let id_token = reply
            .id_token
            .or_else(|| previous.map(|p| p.id_token.clone()))
            .ok_or_else(|| CoreError::Ai("ChatGPT did not return an identity token".into()))?;
        if scopes.iter().any(|scope| scope == "offline_access")
            && reply
                .refresh_token
                .as_deref()
                .is_none_or(|token| token.is_empty())
        {
            return Err(CoreError::Ai("ChatGPT did not return the renewable token required by this grant; start a fresh sign-in".into()));
        }
        Ok(Self {
            access_token: reply.access_token,
            refresh_token: reply
                .refresh_token
                .or_else(|| previous.and_then(|p| p.refresh_token.clone())),
            id_token,
            expires_at: now().saturating_add(reply.expires_in.max(0)),
            earliest_refresh_at: reply.earliest_refresh_at.and_then(|v| v.as_i64()),
            scopes,
        })
    }
}

#[derive(Clone, Deserialize)]
pub struct Identity {
    pub sub: String,
    pub email: Option<String>,
    pub nonce: Option<String>,
    pub iat: i64,
}

pub fn validate_identity(
    token: &str,
    client_id: &str,
    nonce: Option<&str>,
    subject: Option<&str>,
    keys: &JwkSet,
) -> Result<Identity, CoreError> {
    let invalid =
        || CoreError::Ai("ChatGPT identity-token validation failed; start a fresh sign-in".into());
    let header = decode_header(token).map_err(|_| invalid())?;
    if header.alg != Algorithm::RS256 {
        return Err(invalid());
    }
    let key = keys
        .find(header.kid.as_deref().ok_or_else(invalid)?)
        .ok_or_else(invalid)?;
    let key = DecodingKey::from_jwk(key).map_err(|_| invalid())?;
    let mut validation = Validation::new(Algorithm::RS256);
    validation.set_issuer(&[ISSUER]);
    validation.set_audience(&[client_id]);
    validation.set_required_spec_claims(&["iss", "aud", "sub", "exp", "iat"]);
    validation.leeway = 5;
    let identity = decode::<Identity>(token, &key, &validation)
        .map_err(|_| invalid())?
        .claims;
    if identity.sub.trim().is_empty()
        || identity.iat > now() + 5
        || nonce.is_some_and(|expected| {
            !identity
                .nonce
                .as_deref()
                .is_some_and(|actual| secure_eq(expected, actual))
        })
        || subject.is_some_and(|expected| expected != identity.sub)
    {
        return Err(invalid());
    }
    Ok(identity)
}

#[derive(Debug)]
pub struct RequestFailure {
    pub status: Option<u16>,
    pub code: Option<String>,
    pub request_id: Option<String>,
}

impl RequestFailure {
    pub fn terminal_refresh(&self) -> bool {
        matches!(
            self.code.as_deref(),
            Some(
                "invalid_grant"
                    | "invalid_refresh_token"
                    | "token_expired"
                    | "refresh_token_expired"
                    | "refresh_token_invalidated"
                    | "refresh_token_reused"
            )
        )
    }
}

impl fmt::Display for RequestFailure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "ChatGPT OAuth request failed")?;
        if let Some(status) = self.status {
            write!(f, " (HTTP {status})")?;
        }
        if let Some(code) = &self.code {
            write!(f, " [{code}]")?;
        }
        if let Some(id) = &self.request_id {
            write!(f, "; request ID {id}")?;
        }
        write!(f, ". Check your connection or start a fresh sign-in.")
    }
}

pub fn http_client() -> Result<reqwest::Client, CoreError> {
    Ok(reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(30))
        .build()?)
}

pub async fn bounded_json(mut response: reqwest::Response) -> Result<Value, CoreError> {
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        if data.len() + chunk.len() > 2 * 1024 * 1024 {
            return Err(CoreError::Ai(
                "ChatGPT response exceeded its size limit".into(),
            ));
        }
        data.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&data)
        .map_err(|_| CoreError::Ai("ChatGPT returned an invalid JSON response".into()))
}

async fn token_request(
    http: &reqwest::Client,
    form: &[(&str, &str)],
) -> Result<TokenReply, RequestFailure> {
    let failure = || RequestFailure {
        status: None,
        code: None,
        request_id: None,
    };
    let response = http
        .post(TOKEN)
        .form(form)
        .send()
        .await
        .map_err(|_| failure())?;
    let status = response.status();
    let request_id = response
        .headers()
        .get("x-request-id")
        .or_else(|| response.headers().get("openai-request-id"))
        .and_then(|v| v.to_str().ok())
        .filter(|s| {
            s.len() <= 128
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        })
        .map(String::from);
    let value = bounded_json(response).await.map_err(|_| RequestFailure {
        status: Some(status.as_u16()),
        code: None,
        request_id: request_id.clone(),
    })?;
    if !status.is_success() {
        let code = value["error"]
            .as_str()
            .filter(|s| s.len() <= 80 && s.bytes().all(|b| b.is_ascii_lowercase() || b == b'_'))
            .map(String::from);
        return Err(RequestFailure {
            status: Some(status.as_u16()),
            code,
            request_id,
        });
    }
    serde_json::from_value(value).map_err(|_| failure())
}

pub async fn exchange(
    http: &reqwest::Client,
    attempt: &Attempt,
    client_id: &str,
    code: &str,
) -> Result<TokenReply, RequestFailure> {
    token_request(
        http,
        &[
            ("grant_type", "authorization_code"),
            ("client_id", client_id),
            ("code", code),
            ("code_verifier", &attempt.verifier),
            ("redirect_uri", &attempt.redirect_uri),
            ("resource", RESOURCE),
        ],
    )
    .await
}

pub async fn refresh(
    http: &reqwest::Client,
    client_id: &str,
    refresh_token: &str,
) -> Result<TokenReply, RequestFailure> {
    token_request(
        http,
        &[
            ("grant_type", "refresh_token"),
            ("client_id", client_id),
            ("refresh_token", refresh_token),
            ("resource", RESOURCE),
        ],
    )
    .await
}

pub async fn identity(
    http: &reqwest::Client,
    token: &str,
    client_id: &str,
    nonce: Option<&str>,
    subject: Option<&str>,
) -> Result<Identity, CoreError> {
    let response = http.get(JWKS).send().await.map_err(|_| {
        CoreError::Ai("Could not retrieve OpenAI identity-verification keys".into())
    })?;
    if !response.status().is_success() {
        return Err(CoreError::Ai(
            "OpenAI identity-verification keys are unavailable".into(),
        ));
    }
    let keys: JwkSet = serde_json::from_value(bounded_json(response).await?)
        .map_err(|_| CoreError::Ai("OpenAI returned invalid identity-verification keys".into()))?;
    validate_identity(token, client_id, nonce, subject, &keys)
}

pub async fn revoke(
    http: &reqwest::Client,
    client_id: &str,
    refresh_token: &str,
) -> Result<(), CoreError> {
    let response =
        http.get(DISCOVERY).send().await.map_err(|_| {
            CoreError::Ai("OpenAI session-revocation discovery is unavailable".into())
        })?;
    if !response.status().is_success() {
        return Err(CoreError::Ai(
            "OpenAI session-revocation discovery failed".into(),
        ));
    }
    let discovery = bounded_json(response).await?;
    let endpoint = discovery["revocation_endpoint"]
        .as_str()
        .ok_or_else(|| CoreError::Ai("OpenAI did not publish a revocation endpoint".into()))?;
    let url = Url::parse(endpoint)?;
    if discovery["issuer"] != ISSUER
        || url.scheme() != "https"
        || url.host_str() != Some("auth.openai.com")
        || url.port_or_known_default() != Some(443)
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(CoreError::Ai(
            "OpenAI returned an untrusted revocation endpoint".into(),
        ));
    }
    for delay in [0, 250, 750] {
        if delay > 0 {
            tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
        }
        if let Ok(response) = http
            .post(url.clone())
            .form(&[
                ("token", refresh_token),
                ("token_type_hint", "refresh_token"),
                ("client_id", client_id),
            ])
            .send()
            .await
        {
            if response.status().as_u16() == 200 {
                return Ok(());
            }
            if !response.status().is_server_error() {
                break;
            }
        }
    }
    Err(CoreError::Ai("Local sign-out completed, but remote revocation was not confirmed. Disconnect Oort Notes in ChatGPT settings.".into()))
}
