#[tauri::command]
pub async fn resize_topic_pages(
    id: String,
    input: note_core::canvas_layout::ResizeTopicPages,
    pool: tauri::State<'_, sqlx::SqlitePool>,
) -> Result<note_core::Topic, String> {
    note_core::canvas_layout::resize_topic_pages(&pool, &id, input)
        .await
        .map_err(|error| error.to_string())
}
