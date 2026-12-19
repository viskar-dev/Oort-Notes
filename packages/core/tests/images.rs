use base64::{engine::general_purpose::STANDARD, Engine};
use note_core::ai::{
    bridge::{BoxFut, Bridge, CallOrigin},
    dispatch::{dispatch, DispatchCtx},
    images::{
        config::{self, ImageAdapter, ImageConfig},
        http,
    },
    tools,
};
use note_core::{init_memory_pool, repo, CoreError};
use serde_json::{json, Value};
use std::{io::Cursor, sync::Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

fn png() -> String {
    let mut bytes = Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(2, 2)
        .write_to(&mut bytes, image::ImageFormat::Png)
        .unwrap();
    STANDARD.encode(bytes.into_inner())
}

async fn server(status: &str, response: String) -> (String, tokio::task::JoinHandle<Value>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let status = status.to_string();
    let task = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut request = Vec::new();
        let mut buffer = [0u8; 4096];
        let body = loop {
            let n = stream.read(&mut buffer).await.unwrap();
            assert!(n > 0);
            request.extend_from_slice(&buffer[..n]);
            if let Some(split) = request.windows(4).position(|bytes| bytes == b"\r\n\r\n") {
                let headers = String::from_utf8_lossy(&request[..split]);
                let length: usize = headers
                    .lines()
                    .find_map(|line| {
                        line.to_lowercase()
                            .strip_prefix("content-length:")
                            .map(|value| value.trim().parse().unwrap())
                    })
                    .unwrap();
                if request.len() >= split + 4 + length {
                    break serde_json::from_slice(&request[split + 4..split + 4 + length]).unwrap();
                }
            }
        };
        let reply = format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response}", response.len());
        stream.write_all(reply.as_bytes()).await.unwrap();
        body
    });
    (format!("http://{address}/images/generations"), task)
}

struct Canvas {
    calls: Mutex<Vec<Value>>,
    reject_prepare: bool,
}
impl Bridge for Canvas {
    fn call_frontend<'a>(
        &'a self,
        name: &'a str,
        args: Value,
        _: &'a str,
        _: CallOrigin,
    ) -> BoxFut<'a> {
        assert_eq!(name, "image_generation");
        self.calls.lock().unwrap().push(args.clone());
        let reject = self.reject_prepare && args["stage"] == "prepare";
        Box::pin(async move {
            if reject {
                Err("image would overlap content".into())
            } else if args["stage"] == "complete" {
                Ok(json!({"id":"shape:generated","asset_id":"asset:generated","w":200,"h":200}))
            } else {
                Ok(json!({"ready":true}))
            }
        })
    }
}

async fn seed() -> sqlx::SqlitePool {
    let pool = init_memory_pool().await.unwrap();
    let notebook = repo::create_notebook(&pool, "images-notebook", "Images", None, None, None)
        .await
        .unwrap();
    let chapter = repo::create_chapter(
        &pool,
        "images-canvas",
        &notebook.id,
        "Canvas",
        "infinite",
        None,
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    note_core::ai::config::set_active_canvas(&pool, Some(&chapter.id))
        .await
        .unwrap();
    pool
}

fn args() -> Value {
    json!({"images":[{"prompt":"illustration","x":40,"y":40,"width":200,"height":200}]})
}

#[test]
fn adapter_contracts_are_explicit_and_shared_tools_hide_internal_transport() {
    let mut config = ImageConfig::default();
    let body = http::request_body(&config, "hello");
    assert_eq!(body["n"], 1);
    assert!(body.get("output_format").is_none());
    assert!(body.get("size").is_none());
    assert!(body.get("response_format").is_none());
    config.adapter = ImageAdapter::OpenaiCompatible;
    let body = http::request_body(&config, "hello");
    assert_eq!(body["response_format"], "b64_json");
    assert!(body.get("output_format").is_none());
    assert!(body.get("size").is_none());
    assert!(tools::public_tools()
        .iter()
        .any(|tool| tool.name == "generate_images"));
    assert!(!tools::public_tools()
        .iter()
        .any(|tool| tool.name == "image_generation"));
}

#[test]
fn prevents_unsupported_openai_request_settings_before_any_paid_request() {
    assert!(config::validate(&ImageConfig { adapter: ImageAdapter::OpenaiCompatible, ..Default::default() }).unwrap_err().to_string().contains("response_format"));
}

#[tokio::test]
async fn old_image_settings_load_without_restoring_size_or_output_overrides() {
    let pool = init_memory_pool().await.unwrap();
    let mut old = serde_json::to_value(ImageConfig::default()).unwrap();
    old["size"] = "512x512".into();
    old["output_format"] = "jpeg".into();
    note_core::repo::set_setting(&pool, "ai_image_generation", &old.to_string()).await.unwrap();
    let loaded = config::load(&pool).await.unwrap();
    assert!(config::validate(&loaded).is_ok());
    let body = http::request_body(&loaded, "illustration");
    assert!(body.get("size").is_none());
    assert!(body.get("output_format").is_none());
    config::save(&pool, &loaded).await.unwrap();
    let saved = note_core::repo::get_setting(&pool, "ai_image_generation").await.unwrap().unwrap();
    assert!(!saved.contains("output_format"));
    assert!(!saved.contains("512x512"));
}

#[tokio::test]
async fn reports_the_actual_provider_400_validation_message_without_retrying() {
    let (endpoint, request) = server("400 Bad Request", json!({"error":{
        "message":"Invalid value for output_format.", "code":"invalid_value", "param":"output_format"
    }}).to_string()).await;
    let config = ImageConfig { endpoint, use_api_key: false, ..Default::default() };
    let error = http::generate(&http::client().unwrap(), &config, None, "an illustration").await.err().unwrap().to_string();
    assert!(error.contains("HTTP 400"));
    assert!(error.contains("Invalid value for output_format"));
    assert!(error.contains("parameter: output_format"));
    assert!(!error.contains("billing"));
    let sent = request.await.unwrap();
    assert_eq!(sent["n"], 1);
    assert!(sent.get("response_format").is_none());
}

#[test]
fn rejects_unsafe_endpoint_and_invalid_image_responses() {
    for endpoint in [
        "http://example.com/image",
        "https://user:secret@example.com/image",
        "https://example.com/image?key=secret",
        "file:///tmp/image",
    ] {
        assert!(config::validate(&ImageConfig {
            endpoint: endpoint.into(),
            ..Default::default()
        })
        .is_err());
    }
    assert!(http::decode_response(&json!({"data":[{"url":"https://example.com/a.png"}]})).is_err());
    assert!(
        http::decode_response(&json!({"data":[{"b64_json":STANDARD.encode(b"<svg/>")}]})).is_err()
    );
    assert!(http::decode_response(
        &json!({"data":[{"b64_json":STANDARD.encode(b"\x89PNG\r\n\x1a\ntruncated")}]})
    )
    .is_err());
    assert_eq!(
        http::decode_response(&json!({"data":[{"b64_json":png()}]}))
            .unwrap()
            .mime,
        "image/png"
    );
}

#[tokio::test]
async fn request_url_generation_inserts_through_bridge_without_exposing_image_bytes() {
    let (endpoint, request) =
        server("200 OK", json!({"data":[{"b64_json":png()}]}).to_string()).await;
    let pool = seed().await;
    config::save(
        &pool,
        &ImageConfig {
            enabled: true,
            use_api_key: false,
            endpoint,
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let canvas = Canvas {
        calls: Mutex::new(Vec::new()),
        reject_prepare: false,
    };
    let result = dispatch(
        &DispatchCtx {
            pool: &pool,
            bridge: Some(&canvas),
            origin: CallOrigin::Assistant,
        },
        "generate_images",
        args(),
    )
    .await
    .unwrap();
    assert_eq!(result["results"][0]["status"], "complete");
    assert!(!result.to_string().contains("base64"));
    assert!(!result.to_string().contains("b64_json"));
    let body = request.await.unwrap();
    assert_eq!(body["prompt"], "illustration");
    assert_eq!(body["n"], 1);
    let calls = canvas.calls.lock().unwrap();
    assert_eq!(calls[0]["stage"], "prepare");
    assert_eq!(calls[1]["stage"], "check");
    assert_eq!(calls[2]["stage"], "complete");
    assert_eq!(calls[3]["stage"], "finish");
}

#[tokio::test]
async fn failed_paid_requests_return_individual_errors_without_echoing_provider_secrets() {
    let (endpoint, request) = server(
        "429 Too Many Requests",
        "{\"error\":\"private-provider-secret\"}".into(),
    )
    .await;
    let pool = seed().await;
    config::save(
        &pool,
        &ImageConfig {
            enabled: true,
            use_api_key: false,
            endpoint,
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let canvas = Canvas {
        calls: Mutex::new(Vec::new()),
        reject_prepare: false,
    };
    let result = dispatch(
        &DispatchCtx {
            pool: &pool,
            bridge: Some(&canvas),
            origin: CallOrigin::Assistant,
        },
        "generate_images",
        args(),
    )
    .await
    .unwrap();
    request.await.unwrap();
    assert_eq!(result["results"][0]["status"], "failed");
    assert!(result.to_string().contains("429"));
    assert!(!result.to_string().contains("private-provider-secret"));
    assert_eq!(
        canvas.calls.lock().unwrap().last().unwrap()["stage"],
        "finish"
    );
}

#[tokio::test]
async fn limits_mcp_permission_and_internal_boundary_are_enforced_before_network() {
    let pool = seed().await;
    let canvas = Canvas {
        calls: Mutex::new(Vec::new()),
        reject_prepare: false,
    };
    let ctx = DispatchCtx {
        pool: &pool,
        bridge: Some(&canvas),
        origin: CallOrigin::Mcp,
    };
    let mut oversized = args();
    oversized["images"] = json!(vec![args()["images"][0].clone(); 6]);
    assert!(dispatch(&ctx, "generate_images", oversized)
        .await
        .unwrap_err()
        .to_string()
        .contains("1–5"));
    config::save(
        &pool,
        &ImageConfig {
            enabled: true,
            use_api_key: false,
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert!(dispatch(&ctx, "generate_images", args())
        .await
        .unwrap_err()
        .to_string()
        .contains("MCP"));
    assert!(dispatch(&ctx, "image_generation", json!({}))
        .await
        .unwrap_err()
        .to_string()
        .contains("internal"));
    assert!(canvas.calls.lock().unwrap().is_empty());
}

#[tokio::test]
async fn layout_rejection_prevents_paid_requests() -> Result<(), CoreError> {
    let pool = seed().await;
    config::save(
        &pool,
        &ImageConfig {
            enabled: true,
            use_api_key: false,
            ..Default::default()
        },
    )
    .await?;
    let canvas = Canvas {
        calls: Mutex::new(Vec::new()),
        reject_prepare: true,
    };
    let ctx = DispatchCtx {
        pool: &pool,
        bridge: Some(&canvas),
        origin: CallOrigin::Assistant,
    };
    assert!(dispatch(&ctx, "generate_images", args())
        .await
        .unwrap_err()
        .to_string()
        .contains("overlap"));
    assert_eq!(canvas.calls.lock().unwrap().len(), 2);
    Ok(())
}

#[tokio::test]
async fn bulk_generation_runs_at_most_two_requests_and_keeps_partial_success() {
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!(
        "http://{}/images/generations",
        listener.local_addr().unwrap()
    );
    let active = Arc::new(AtomicUsize::new(0));
    let peak = Arc::new(AtomicUsize::new(0));
    let peak_server = peak.clone();
    let response = json!({"data":[{"b64_json":png()}]}).to_string();
    let server = tokio::spawn(async move {
        let mut tasks = tokio::task::JoinSet::new();
        for index in 0..5 {
            let (mut stream, _) = listener.accept().await.unwrap();
            let (active, peak, response) = (active.clone(), peak_server.clone(), response.clone());
            tasks.spawn(async move {
                let count = active.fetch_add(1, Ordering::SeqCst) + 1;
                peak.fetch_max(count, Ordering::SeqCst);
                let mut bytes = Vec::new();
                loop {
                    let mut buffer = [0; 4096];
                    let n = stream.read(&mut buffer).await.unwrap();
                    assert!(n > 0);
                    bytes.extend_from_slice(&buffer[..n]);
                    if let Some(split) = bytes.windows(4).position(|part| part == b"\r\n\r\n") {
                        let headers = String::from_utf8_lossy(&bytes[..split]).to_lowercase();
                        let len: usize = headers.lines().find_map(|line| line.strip_prefix("content-length:").map(|value| value.trim().parse().unwrap())).unwrap();
                        if bytes.len() >= split + 4 + len { break; }
                    }
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
                let status = if index == 1 { "500 Internal Server Error" } else { "200 OK" };
                stream.write_all(format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response}", response.len()).as_bytes()).await.unwrap();
                active.fetch_sub(1, Ordering::SeqCst);
            });
        }
        while let Some(result) = tasks.join_next().await {
            result.unwrap();
        }
    });
    let pool = seed().await;
    config::save(
        &pool,
        &ImageConfig {
            enabled: true,
            use_api_key: false,
            endpoint,
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let canvas = Canvas {
        calls: Mutex::new(Vec::new()),
        reject_prepare: false,
    };
    let mut request = args();
    request["images"] = json!((0..5).map(|index| json!({"prompt":format!("image {index}"),"x":40+index*240,"y":40,"width":200,"height":200})).collect::<Vec<_>>());
    let result = dispatch(
        &DispatchCtx {
            pool: &pool,
            bridge: Some(&canvas),
            origin: CallOrigin::Assistant,
        },
        "generate_images",
        request,
    )
    .await
    .unwrap();
    server.await.unwrap();
    assert_eq!(result["status"], "partial");
    assert_eq!(result["completed"], 4);
    assert_eq!(result["requested"], 5);
    assert_eq!(result["results"].as_array().unwrap().len(), 5);
    assert!(peak.load(Ordering::SeqCst) <= 2);
}

#[tokio::test]
async fn stop_prevents_queued_assistant_requests() {
    struct Stopped(Canvas);
    impl Bridge for Stopped {
        fn is_cancelled(&self, origin: CallOrigin) -> bool {
            origin == CallOrigin::Assistant
        }
        fn call_frontend<'a>(
            &'a self,
            name: &'a str,
            args: Value,
            canvas: &'a str,
            origin: CallOrigin,
        ) -> BoxFut<'a> {
            self.0.call_frontend(name, args, canvas, origin)
        }
    }
    let pool = seed().await;
    config::save(
        &pool,
        &ImageConfig {
            enabled: true,
            use_api_key: false,
            endpoint: "http://127.0.0.1:1/images/generations".into(),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let canvas = Stopped(Canvas {
        calls: Mutex::new(Vec::new()),
        reject_prepare: false,
    });
    let result = dispatch(
        &DispatchCtx {
            pool: &pool,
            bridge: Some(&canvas),
            origin: CallOrigin::Assistant,
        },
        "generate_images",
        args(),
    )
    .await
    .unwrap();
    assert_eq!(result["completed"], 0);
    let calls = canvas.0.calls.lock().unwrap();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0]["stage"], "prepare");
    assert_eq!(calls[1]["stage"], "finish");
}
