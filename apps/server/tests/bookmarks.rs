use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use serde_json::json;
use tower::ServiceExt;

#[tokio::test]
async fn rejects_non_public_urls_without_fetching_them() {
    let pool = note_core::init_memory_pool().await.unwrap();
    let app = note_server::build_router(pool);
    for url in [
        "http://127.0.0.1/",
        "http://169.254.169.254/",
        "file:///secret",
    ] {
        let response = app
            .clone()
            .oneshot(
                Request::post("/api/bookmarks/unfurl")
                    .header("content-type", "application/json")
                    .body(Body::from(json!({"url": url}).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let message = std::str::from_utf8(&bytes).unwrap();
        assert!(message.contains("bookmark preview"));
        assert!(
            !message.contains(url),
            "do not echo potentially sensitive URLs"
        );
    }
}

#[tokio::test]
async fn requires_a_json_url() {
    let pool = note_core::init_memory_pool().await.unwrap();
    let app = note_server::build_router(pool);
    let response = app
        .oneshot(
            Request::post("/api/bookmarks/unfurl")
                .header("content-type", "application/json")
                .body(Body::from("{}"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
}
