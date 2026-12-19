//! Persist finite-page dimensions and their reflowed document together. A
//! partial save would put later-sheet content onto the wrong sheet on reload.

use crate::{repo, CoreError, Topic};
use serde::Deserialize;
use serde_json::Value;
use sqlx::SqlitePool;

#[derive(Debug, thiserror::Error)]
pub enum ResizeError {
    #[error("{0}")]
    Invalid(&'static str),
    #[error("The page size changed elsewhere. Reopen this canvas before resizing it.")]
    Conflict,
    #[error(transparent)]
    Core(#[from] CoreError),
    #[error(transparent)]
    Database(#[from] sqlx::Error),
}

#[derive(Deserialize)]
pub struct ResizeTopicPages {
    pub width: i64,
    pub height: i64,
    pub expected_width: i64,
    pub expected_height: i64,
    pub snapshot: Value,
}

pub async fn resize_topic_pages(
    pool: &SqlitePool,
    id: &str,
    input: ResizeTopicPages,
) -> Result<Topic, ResizeError> {
    if !(200..=20000).contains(&input.width) || !(200..=20000).contains(&input.height) {
        return Err(ResizeError::Invalid(
            "Page dimensions must be between 200 and 20000 canvas units.",
        ));
    }
    let topic = repo::load_topic(pool, id).await?;
    if topic.canvas_type != "page" {
        return Err(ResizeError::Invalid("Only finite topics have a page size."));
    }
    let page_id = format!("page:{id}");
    let record = &input.snapshot["document"]["store"][&page_id];
    if record["typeName"] != "page"
        || record["id"] != page_id
        || record["meta"]["oortPageSize"]["width"].as_i64() != Some(input.width)
        || record["meta"]["oortPageSize"]["height"].as_i64() != Some(input.height)
    {
        return Err(ResizeError::Invalid(
            "The resized canvas snapshot does not match its page dimensions.",
        ));
    }
    let snapshot = input.snapshot.to_string();
    if snapshot.len() > 128 * 1024 * 1024 {
        return Err(ResizeError::Invalid(
            "The resized canvas snapshot exceeds 128 MB.",
        ));
    }
    let count = repo::count_shapes(&input.snapshot);
    let mut transaction = pool.begin().await?;
    let changed = sqlx::query("UPDATE topics SET canvas_type = 'page', page_width = ?, page_height = ?, updated_at = CAST(strftime('%s','now') AS INTEGER) * 1000
        WHERE id = ? AND deleted_at IS NULL AND EXISTS (SELECT 1 FROM v_topics v WHERE v.id = topics.id
            AND v.canvas_type = 'page' AND v.page_width = ? AND v.page_height = ?)")
        .bind(input.width).bind(input.height).bind(id).bind(input.expected_width).bind(input.expected_height)
        .execute(&mut *transaction).await?;
    if changed.rows_affected() != 1 {
        return Err(ResizeError::Conflict);
    }
    sqlx::query("INSERT INTO chapter_canvas (chapter_id, snapshot, snapshot_format, shape_count, byte_size)
        VALUES (?, ?, 1, ?, ?) ON CONFLICT(chapter_id) DO UPDATE SET snapshot = excluded.snapshot,
        snapshot_format = excluded.snapshot_format, shape_count = excluded.shape_count, byte_size = excluded.byte_size")
        .bind(&topic.chapter_id).bind(&snapshot).bind(count).bind(snapshot.len() as i64)
        .execute(&mut *transaction).await?;
    transaction.commit().await?;
    Ok(repo::load_topic(pool, id).await?)
}
