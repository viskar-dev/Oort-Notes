use axum::{
    extract::{DefaultBodyLimit, Path, State},
    http::StatusCode,
    routing::post,
    Json, Router,
};
use note_core::canvas_layout::{self, ResizeError, ResizeTopicPages};
use sqlx::SqlitePool;

async fn resize(
    State(pool): State<SqlitePool>,
    Path(id): Path<String>,
    Json(input): Json<ResizeTopicPages>,
) -> crate::ApiResult<note_core::Topic> {
    canvas_layout::resize_topic_pages(&pool, &id, input)
        .await
        .map(Json)
        .map_err(|error| {
            let status = match error {
                ResizeError::Invalid(_) => StatusCode::BAD_REQUEST,
                ResizeError::Conflict => StatusCode::CONFLICT,
                ResizeError::Core(note_core::CoreError::NotFound(_)) => StatusCode::NOT_FOUND,
                _ => StatusCode::INTERNAL_SERVER_ERROR,
            };
            (status, error.to_string())
        })
}

pub fn routes() -> Router<SqlitePool> {
    Router::new().route(
        "/api/topics/{id}/page-size",
        post(resize).layer(DefaultBodyLimit::max(128 * 1024 * 1024)),
    )
}
