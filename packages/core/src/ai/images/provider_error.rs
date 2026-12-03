//! Bounded provider diagnostics. Do not return raw HTTP bodies, authorization
//! headers, API keys, prompts, or provider URLs to the transcript.

use crate::CoreError;
use serde_json::Value;

fn identifier(value: Option<&str>) -> Option<&str> {
    value.filter(|value| {
        !value.is_empty()
            && value.len() <= 128
            && !value.contains("sk-")
            && !value.contains("xai-")
            && value
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | '[' | ']'))
    })
}

fn safe_identifier<'a>(value: Option<&'a str>, key: Option<&str>, prompt: &str) -> Option<&'a str> {
    identifier(value).filter(|value| {
        !key.filter(|key| !key.is_empty())
            .is_some_and(|key| value.contains(key))
            && (prompt.is_empty() || !value.contains(prompt))
    })
}

fn safe_message(message: &str, key: Option<&str>, prompt: &str) -> String {
    let mut message = message.to_owned();
    if let Some(key) = key.filter(|key| !key.is_empty()) {
        message = message.replace(key, "[redacted]");
    }
    if !prompt.is_empty() {
        message = message.replace(prompt, "[prompt redacted]");
    }
    let mut next_is_secret = false;
    message
        .split_whitespace()
        .map(|word| {
            if next_is_secret {
                next_is_secret = false;
                return "[redacted]";
            }
            if word.to_ascii_lowercase().contains("bearer") {
                next_is_secret = true;
                return "[authorization redacted]";
            }
            if word.contains("sk-") || word.contains("xai-") || word.starts_with("AIza") {
                return "[redacted]";
            }
            if word.contains("://") {
                return "[provider URL redacted]";
            }
            word
        })
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .filter(|c| {
            !c.is_control() && !matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        .take(600)
        .collect()
}

pub(super) fn explain(
    status: u16,
    bytes: &[u8],
    key: Option<&str>,
    prompt: &str,
    request_id: Option<&str>,
) -> CoreError {
    let body = serde_json::from_slice::<Value>(bytes).unwrap_or(Value::Null);
    let error = &body["error"];
    let code = safe_identifier(error["code"].as_str(), key, prompt)
        .or_else(|| safe_identifier(error["type"].as_str(), key, prompt));
    let parameter = safe_identifier(error["param"].as_str(), key, prompt);
    let message = error["message"]
        .as_str()
        .map(|message| safe_message(message, key, prompt))
        .filter(|message| !message.is_empty());
    let mut detail = format!("image provider rejected the request (HTTP {status}");
    if let Some(code) = code {
        detail.push_str(&format!(", code: {code}"));
    }
    if let Some(parameter) = parameter {
        detail.push_str(&format!(", parameter: {parameter}"));
    }
    detail.push(')');
    if let Some(message) = message {
        detail.push_str(&format!(": {message}"));
    } else {
        detail.push_str(match status {
            400 | 422 => ": check the request parameters and model access",
            401 => ": check the image API key and its project",
            403 => ": check model permissions and organization verification",
            429 => ": check rate limits and the API key project's quota",
            _ => ": the provider did not return a supported error message",
        });
    }
    if let Some(id) = safe_identifier(request_id, key, prompt) {
        detail.push_str(&format!(" [request ID: {id}]"));
    }
    detail.push_str(". No automatic retry was made.");
    CoreError::Ai(detail)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_structured_validation_details_not_a_generic_billing_guess() {
        let body = br#"{"error":{"message":"Invalid value for size.","code":"invalid_value","param":"size"}}"#;
        let error = explain(400, body, None, "private image prompt", Some("req-123")).to_string();
        assert!(error.contains("Invalid value for size"));
        assert!(error.contains("parameter: size"));
        assert!(error.contains("invalid_value"));
        assert!(error.contains("req-123"));
        assert!(!error.contains("billing"));
    }

    #[test]
    fn redacts_credentials_prompts_urls_and_unstructured_bodies() {
        let body = serde_json::json!({"error":{"message":"Bad secret-credential sk-other-key Bearer header-token private image prompt https://provider.test/?token=sensitive"}}).to_string();
        let error = explain(
            400,
            body.as_bytes(),
            Some("secret-credential"),
            "private image prompt",
            None,
        )
        .to_string();
        for secret in [
            "secret-credential",
            "sk-other-key",
            "header-token",
            "private image prompt",
            "sensitive",
        ] {
            assert!(!error.contains(secret));
        }
        let error = explain(
            429,
            br#"{"error":"private-provider-secret"}"#,
            None,
            "",
            None,
        )
        .to_string();
        assert!(!error.contains("private-provider-secret"));
        assert!(error.contains("429"));
    }
}
