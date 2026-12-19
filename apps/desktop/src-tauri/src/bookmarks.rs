//! Thin desktop adapter; fetching and security policy live in note-core.

#[tauri::command]
pub async fn bookmark_unfurl(
    url: String,
) -> Result<note_core::bookmarks::BookmarkMetadata, String> {
    note_core::bookmarks::unfurl(&url)
        .await
        .map_err(|error| error.to_string())
}
