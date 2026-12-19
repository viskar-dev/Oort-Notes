use std::collections::{BTreeMap, HashSet};
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::ai::{
    bridge,
    dispatch::{self, DispatchCtx},
    llm::{self, AgentEvent, HistoryMessage},
    tools,
};
use crate::CoreError;

use super::oauth;

pub trait TokenSource: Send + Sync {
    fn access_token(&self) -> Pin<Box<dyn Future<Output = Result<String, CoreError>> + Send + '_>>;
}

#[derive(Clone, Serialize, Deserialize)]
pub struct TextDelta {
    pub response_id: String,
    pub delta: String,
    pub reset: bool,
    /// Public reasoning summaries only; encrypted reasoning stays private.
    #[serde(default)]
    pub reasoning: bool,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Model {
    pub id: String,
    pub name: String,
}

pub struct ResponsesClient<S> {
    http: reqwest::Client,
    source: S,
    base_url: String,
}

impl<S: TokenSource> ResponsesClient<S> {
    pub fn new(source: S) -> Result<Self, CoreError> {
        Self::with_endpoint(source, oauth::RESOURCE)
    }

    pub fn with_endpoint(source: S, base_url: &str) -> Result<Self, CoreError> {
        let url = reqwest::Url::parse(base_url)?;
        let local = url.host().is_some_and(|host| match host {
            url::Host::Ipv4(ip) => ip.is_loopback(),
            url::Host::Ipv6(ip) => ip.is_loopback(),
            _ => false,
        });
        if base_url != oauth::RESOURCE
            && (!local
                || url.scheme() != "http"
                || url.query().is_some()
                || url.password().is_some()
                || !url.username().is_empty())
        {
            return Err(CoreError::Ai("Untrusted ChatGPT inference endpoint".into()));
        }
        Ok(Self {
            http: oauth::http_client()?,
            source,
            base_url: base_url.trim_end_matches('/').into(),
        })
    }

    pub async fn models(&self) -> Result<Vec<Model>, CoreError> {
        let token = self.source.access_token().await?;
        let response = self
            .http
            .get(format!("{}/models", self.base_url))
            .bearer_auth(token)
            .send()
            .await
            .map_err(|_| CoreError::Ai("Could not reach the ChatGPT model catalog".into()))?;
        let status = response.status();
        let value = oauth::bounded_json(response).await?;
        if !status.is_success() {
            return Err(response_error(status.as_u16(), &value));
        }
        let models = value["models"]
            .as_array()
            .ok_or_else(|| CoreError::Ai("ChatGPT returned an invalid model catalog".into()))?;
        Ok(models
            .iter()
            .filter(|model| model["visibility"] == "list")
            .filter_map(|model| {
                Some(Model {
                    id: model["slug"].as_str()?.into(),
                    name: model["display_name"].as_str()?.into(),
                })
            })
            .collect())
    }

    async fn complete(
        &self,
        body: Value,
        cancel: &AtomicBool,
        delta: &mut impl FnMut(TextDelta),
    ) -> Result<Vec<Value>, CoreError> {
        let response_id = crate::repo::new_id();
        delta(TextDelta {
            response_id: response_id.clone(),
            delta: String::new(),
            reset: true,
            reasoning: false,
        });
        let token = self.source.access_token().await?;
        let mut response = self
            .http
            .post(format!("{}/responses", self.base_url))
            .bearer_auth(token)
            .json(&body)
            .timeout(Duration::from_secs(120))
            .send()
            .await
            .map_err(|_| CoreError::Ai("Could not reach ChatGPT inference".into()))?;
        if !response.status().is_success() {
            let status = response.status().as_u16();
            let body = oauth::bounded_json(response).await.unwrap_or(Value::Null);
            return Err(response_error(status, &body));
        }
        let mut decoder = SseDecoder::default();
        let mut items = BTreeMap::new();
        let mut completed = false;
        loop {
            if cancel.load(Ordering::SeqCst) {
                return Err(CoreError::Ai("ChatGPT turn cancelled".into()));
            }
            let chunk = tokio::select! {
                chunk = response.chunk() => chunk.map_err(|_| CoreError::Ai("ChatGPT's response stream was interrupted".into()))?,
                _ = tokio::time::sleep(Duration::from_millis(150)) => continue,
            };
            let Some(chunk) = chunk else {
                break;
            };
            for event in decoder.feed(&chunk)? {
                match event["type"].as_str() {
                    Some("response.output_text.delta") => {
                        if let Some(text) = event["delta"].as_str() {
                            delta(TextDelta {
                                response_id: response_id.clone(),
                                delta: text.into(),
                                reset: false,
                                reasoning: false,
                            });
                        }
                    }
                    Some("response.reasoning_summary_text.delta") => {
                        if let Some(text) = event["delta"].as_str() {
                            delta(TextDelta { response_id: response_id.clone(), delta: text.into(), reset: false, reasoning: true });
                        }
                    }
                    Some("response.output_item.done") => {
                        let index = event["output_index"].as_u64().ok_or_else(|| {
                            CoreError::Ai("ChatGPT output is missing its position".into())
                        })?;
                        if items.insert(index, event["item"].clone()).is_some() {
                            return Err(CoreError::Ai(
                                "ChatGPT repeated a completed output item".into(),
                            ));
                        }
                    }
                    Some("response.completed") => {
                        if event["response"]["status"] != "completed" {
                            return Err(CoreError::Ai(
                                "ChatGPT response did not complete successfully".into(),
                            ));
                        }
                        if items.is_empty() {
                            if let Some(output) = event["response"]["output"].as_array() {
                                for (index, item) in output.iter().enumerate() {
                                    items.insert(index as u64, item.clone());
                                }
                            }
                        }
                        completed = true;
                    }
                    Some("response.failed" | "response.incomplete" | "error") => {
                        return Err(response_error(0, &event))
                    }
                    _ => {}
                }
            }
            if completed {
                break;
            }
        }
        if !completed {
            return Err(CoreError::Ai(
                "ChatGPT stream ended before response.completed; no pending tools were executed"
                    .into(),
            ));
        }
        Ok(items.into_values().collect())
    }
}

pub fn request_body(model: &str, input: &[Value], context: Option<&str>) -> Value {
    let functions: Vec<Value> = tools::public_tools().into_iter().map(|tool| json!({
        "type": "function", "name": tool.name, "description": tool.description, "parameters": tool.parameters, "strict": false
    })).collect();
    json!({ "model": model, "instructions": format!("{}\n{}", llm::SYSTEM_PROMPT, context.unwrap_or("")),
        "input": input, "tools": [{ "type": "namespace", "name": "oort", "description": "Tools for the user's open Oort Notes canvas", "tools": functions }],
        "store": false, "stream": true, "include": ["reasoning.encrypted_content"] })
}

pub fn history_input(history: &[HistoryMessage], user_message: &str) -> Vec<Value> {
    let mut input: Vec<Value> = history
        .iter()
        .filter(|m| matches!(m.role.as_str(), "user" | "assistant"))
        .map(|message| json!({ "role": message.role, "content": message.content }))
        .collect();
    if !history
        .last()
        .is_some_and(|m| m.role == "user" && m.content == user_message)
    {
        input.push(json!({ "role": "user", "content": user_message }));
    }
    input
}

pub async fn run_agent<S: TokenSource>(
    client: &ResponsesClient<S>,
    model: &str,
    ctx: &DispatchCtx<'_>,
    history: &[HistoryMessage],
    user_message: &str,
    context: Option<&str>,
    cancel: &AtomicBool,
    mut sink: impl FnMut(AgentEvent) + Send,
    mut delta: impl FnMut(TextDelta) + Send,
) -> Result<Vec<AgentEvent>, CoreError> {
    let mut input = history_input(history, user_message);
    let allowed: HashSet<_> = tools::public_tools().into_iter().map(|t| t.name).collect();
    let mut events = Vec::new();
    let mut executed = HashSet::new();
    let mut tool_count = 0;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(600);
    for _ in 0..llm::MAX_STEPS {
        if cancel.load(Ordering::SeqCst) {
            break;
        }
        let output = tokio::time::timeout_at(
            deadline,
            client.complete(request_body(model, &input, context), cancel, &mut delta),
        )
        .await
        .map_err(|_| CoreError::Ai("ChatGPT turn exceeded its time limit".into()))??;
        let refused = output.iter().any(|item| {
            item["content"]
                .as_array()
                .is_some_and(|parts| parts.iter().any(|part| part["type"] == "refusal"))
        });
        let calls: Vec<_> = output
            .iter()
            .filter(|item| item["type"] == "function_call")
            .cloned()
            .collect();
        for item in &output {
            if item["type"] == "reasoning" {
                let text = item["summary"].as_array().map(|parts| parts.iter()
                    .filter(|part| part["type"] == "summary_text")
                    .filter_map(|part| part["text"].as_str()).collect::<Vec<_>>().join("\n\n"))
                    .unwrap_or_default();
                if !text.trim().is_empty() { push(&mut events, &mut sink, AgentEvent::reasoning(llm::clip(text))); }
            }
            if item["type"] == "message" {
                if let Some(parts) = item["content"].as_array() {
                    let text: String = parts
                        .iter()
                        .filter_map(|part| {
                            part["text"].as_str().or_else(|| part["refusal"].as_str())
                        })
                        .collect::<Vec<_>>()
                        .join("\n");
                    if !text.is_empty() {
                        push(&mut events, &mut sink, AgentEvent::assistant(text));
                    }
                }
            }
        }
        for item in output {
            input.push(replay_item(item)?);
        }
        if refused || calls.is_empty() {
            return Ok(events);
        }
        for call in calls {
            if cancel.load(Ordering::SeqCst) {
                break;
            }
            if tokio::time::Instant::now() >= deadline {
                return Err(CoreError::Ai(
                    "ChatGPT turn exceeded its time limit before the next tool could run".into(),
                ));
            }
            tool_count += 1;
            if tool_count > 64 {
                return Err(CoreError::Ai(
                    "ChatGPT reached the canvas tool-call limit".into(),
                ));
            }
            let id = call["call_id"]
                .as_str()
                .filter(|s| !s.is_empty())
                .ok_or_else(|| CoreError::Ai("ChatGPT tool call is missing its ID".into()))?;
            if !executed.insert(id.to_string()) {
                return Err(CoreError::Ai(
                    "ChatGPT repeated a tool-call ID; the duplicate was not executed".into(),
                ));
            }
            let name = call["name"].as_str().unwrap_or("");
            let valid_namespace = call.get("namespace").is_none_or(|ns| ns == "oort");
            let result = if !allowed.contains(name) || !valid_namespace {
                Err(CoreError::Ai(
                    "ChatGPT requested an unregistered canvas tool".into(),
                ))
            } else {
                match call["arguments"]
                    .as_str()
                    .and_then(|args| serde_json::from_str::<Value>(args).ok())
                {
                    Some(args) => {
                        push(&mut events, &mut sink, AgentEvent::tool_start(id, name, &args));
                        let mutating = llm::MUTATING_TOOLS.contains(&name);
                        if mutating {
                            if let Some(bridge) = ctx.bridge {
                                bridge.notify(bridge::events::BEGIN);
                            }
                        }
                        let result =
                            tokio::time::timeout_at(deadline, dispatch::dispatch(ctx, name, args))
                                .await
                                .unwrap_or_else(|_| {
                                    Err(CoreError::Ai(
                                        "ChatGPT tool exceeded the turn deadline".into(),
                                    ))
                                });
                        if mutating {
                            if let Some(bridge) = ctx.bridge {
                                bridge.notify(bridge::events::END);
                            }
                        }
                        result
                    }
                    None => Err(CoreError::Ai(
                        "ChatGPT supplied invalid tool arguments".into(),
                    )),
                }
            };
            let (ok, text, image, display, task_failure) = match result {
                Ok(value) => {
                    let (summary, image) = llm::split_image(&value);
                    let display = value["image_base64"].as_str().map(String::from);
                    let task_failure = llm::tool_task_failure(name, &value);
                    (true, summary.to_string(), image, display, task_failure)
                }
                Err(error) => (false, error.to_string(), None, None, None),
            };
            push(
                &mut events,
                &mut sink,
                AgentEvent::tool(name, ok && task_failure.is_none(), task_failure.unwrap_or_else(|| llm::clip(text.clone())), display).for_call(id),
            );
            let output = if let Some(image) = image {
                json!([{ "type": "input_text", "text": text }, { "type": "input_image", "image_url": image }])
            } else {
                Value::String(text)
            };
            input.push(json!({ "type": "function_call_output", "call_id": id, "output": output }));
        }
    }
    push(
        &mut events,
        &mut sink,
        AgentEvent::note(
            if cancel.load(Ordering::SeqCst) {
                "Turn cancelled — ChatGPT stopped where it was."
            } else {
                "Stopped at the ChatGPT tool-step limit. Continue the conversation to finish."
            }
            .into(),
        ),
    );
    Ok(events)
}

fn push(events: &mut Vec<AgentEvent>, sink: &mut impl FnMut(AgentEvent), event: AgentEvent) {
    sink(event.clone());
    events.push(event);
}

pub fn replay_item(mut item: Value) -> Result<Value, CoreError> {
    if !matches!(
        item["type"].as_str(),
        Some("message" | "function_call" | "reasoning")
    ) {
        return Err(CoreError::Ai(
            "ChatGPT returned an unsupported output item".into(),
        ));
    }
    if let Some(object) = item.as_object_mut() {
        object.remove("created_by");
        object.remove("parsed_arguments");
    }
    if let Some(content) = item.get_mut("content").and_then(Value::as_array_mut) {
        for part in content {
            if let Some(object) = part.as_object_mut() {
                object.remove("parsed");
            }
        }
    }
    Ok(item)
}

pub fn response_error(status: u16, body: &Value) -> CoreError {
    let code = body
        .pointer("/error/code")
        .or_else(|| body.pointer("/response/error/code"))
        .and_then(Value::as_str)
        .filter(|code| {
            code.len() <= 100 && code.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')
        });
    let message = match code {
        Some("subscription_sharing_usage_limit_exceeded") => "ChatGPT plan usage limit reached. Manage usage at https://chatgpt.com/settings/usage.",
        Some("subscription_sharing_user_not_eligible") => "ChatGPT plan use is not available for this account or workspace.",
        Some("subscription_sharing_unsupported_capability") => "This ChatGPT plan route does not support the requested capability.",
        _ if status == 401 => "ChatGPT rejected this account's authorization. Sign in again and check plan-use permissions.",
        _ if status == 403 => "ChatGPT denied this request due to account, region, or workspace policy.",
        _ if status == 503 => "ChatGPT plan routing is temporarily unavailable or not enabled for this account.",
        _ => "ChatGPT did not complete this response. Check account access and try again.",
    };
    let phase = if status == 0 {
        "stream failure".to_string()
    } else {
        format!("HTTP {status}")
    };
    CoreError::Ai(format!(
        "{message} ({phase}){}",
        code.map(|code| format!(" [{code}]")).unwrap_or_default()
    ))
}

#[derive(Default)]
pub struct SseDecoder {
    bytes: Vec<u8>,
    total: usize,
}

impl SseDecoder {
    pub fn feed(&mut self, chunk: &[u8]) -> Result<Vec<Value>, CoreError> {
        self.total += chunk.len();
        if self.total > 16 * 1024 * 1024 {
            return Err(CoreError::Ai(
                "ChatGPT response exceeded the stream limit".into(),
            ));
        }
        self.bytes.extend_from_slice(chunk);
        let mut events = Vec::new();
        loop {
            let lf = self
                .bytes
                .windows(2)
                .position(|w| w == b"\n\n")
                .map(|i| (i, 2));
            let crlf = self
                .bytes
                .windows(4)
                .position(|w| w == b"\r\n\r\n")
                .map(|i| (i, 4));
            let boundary = [lf, crlf]
                .into_iter()
                .flatten()
                .min_by_key(|(index, _)| *index);
            let Some((index, size)) = boundary else {
                break;
            };
            let frame: Vec<_> = self.bytes.drain(..index + size).collect();
            let text = std::str::from_utf8(&frame)
                .map_err(|_| CoreError::Ai("ChatGPT sent invalid stream encoding".into()))?;
            let data = text
                .lines()
                .filter_map(|line| line.strip_prefix("data:").map(str::trim_start))
                .collect::<Vec<_>>()
                .join("\n");
            if data.is_empty() || data == "[DONE]" {
                continue;
            }
            events.push(
                serde_json::from_str(&data)
                    .map_err(|_| CoreError::Ai("ChatGPT sent malformed stream data".into()))?,
            );
        }
        Ok(events)
    }
}
