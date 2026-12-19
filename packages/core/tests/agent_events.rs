use note_core::{
    ai::{
        bridge::CallOrigin,
        dispatch::DispatchCtx,
        llm::{run_agent_with_sink, LlmClient},
    },
    init_memory_pool,
};
use serde_json::json;
use std::sync::{Arc, Mutex};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};

#[tokio::test]
async fn api_key_provider_emits_public_reasoning_and_correlated_tool_lifecycle() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("http://{}/v1", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
        for tools in [true, false] {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut bytes = Vec::new();
            let mut buffer = [0u8; 4096];
            let start = loop {
                let count = socket.read(&mut buffer).await.unwrap();
                assert!(count > 0);
                bytes.extend_from_slice(&buffer[..count]);
                if let Some(index) = bytes.windows(4).position(|value| value == b"\r\n\r\n") {
                    break index + 4;
                }
            };
            let headers = String::from_utf8_lossy(&bytes[..start]);
            let length: usize = headers
                .lines()
                .find_map(|line| {
                    line.to_ascii_lowercase()
                        .strip_prefix("content-length:")
                        .map(|value| value.trim().parse().unwrap())
                })
                .unwrap();
            while bytes.len() < start + length {
                let count = socket.read(&mut buffer).await.unwrap();
                assert!(count > 0);
                bytes.extend_from_slice(&buffer[..count]);
            }
            let message = if tools {
                json!({"role":"assistant", "content":null, "reasoning_content":"Inspect available canvases", "tool_calls":[{
                    "id":"call-1", "type":"function", "function":{"name":"list_canvases", "arguments":"{}"}
                }]})
            } else {
                json!({"role":"assistant", "content":"Done"})
            };
            let body = json!({"id":"response-1", "object":"chat.completion", "created":1, "model":"test-model",
                "choices":[{"index":0, "message":message, "finish_reason": if tools { "tool_calls" } else { "stop" }}]}).to_string();
            socket.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).await.unwrap();
        }
    });
    let pool = init_memory_pool().await.unwrap();
    let ctx = DispatchCtx {
        pool: &pool,
        bridge: None,
        origin: CallOrigin::Assistant,
    };
    let live = Arc::new(Mutex::new(Vec::new()));
    let sink = live.clone();
    let events = run_agent_with_sink(
        &LlmClient::new(&endpoint, "test-model", "synthetic-key"),
        &ctx,
        &[],
        "List canvases",
        None,
        None,
        Some(Box::new(move |event| sink.lock().unwrap().push(event))),
    )
    .await
    .unwrap();
    server.await.unwrap();
    assert_eq!(events[0].role, "reasoning");
    assert_eq!(events[0].text, "Inspect available canvases");
    assert_eq!(events[1].state.as_deref(), Some("input-available"));
    assert_eq!(events[2].state.as_deref(), Some("output-available"));
    assert_eq!(events[1].call_id, events[2].call_id);
    assert_eq!(events[1].input, Some(json!({})));
    assert_eq!(events.last().unwrap().text, "Done");
    assert_eq!(live.lock().unwrap().len(), events.len());
}
