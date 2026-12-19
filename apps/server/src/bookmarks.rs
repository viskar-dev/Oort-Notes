//! HTTP adapter for the same unfurler used by the desktop app.

use axum::{http::StatusCode, routing::post, Json, Router};
use serde::Deserialize;
use sqlx::SqlitePool;

#[derive(Deserialize)]
struct UnfurlRequest {
    url: String,
}

async fn unfurl(
    Json(body): Json<UnfurlRequest>,
) -> crate::ApiResult<note_core::bookmarks::BookmarkMetadata> {
    note_core::bookmarks::unfurl(&body.url)
        .await
        .map(Json)
        .map_err(|error| {
            use note_core::bookmarks::PreviewError;
            let status = match error {
                PreviewError::InvalidUrl(_) => StatusCode::BAD_REQUEST,
                PreviewError::Timeout => StatusCode::GATEWAY_TIMEOUT,
                PreviewError::Fetch(_) => StatusCode::BAD_GATEWAY,
            };
            (status, error.to_string())
        })
}

pub fn routes() -> Router<SqlitePool> {
    Router::new().route("/api/bookmarks/unfurl", post(unfurl))
}
