//! Versioned `.oort` files for notebooks, chapters, and topics.

use std::collections::{BTreeMap, HashMap, HashSet};

use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

use crate::backup::{export_data, ArchiveCounts, ArchiveData};
use crate::error::CoreError;
use crate::models::Notebook;
use crate::repo;

pub const SHARE_FORMAT: u32 = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ShareKind {
    Notebook,
    Chapter,
    Topic,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ShareImportResult {
    pub kind: ShareKind,
    pub id: String,
    pub notebook_id: String,
    pub chapter_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShareArchive {
    pub app: String,
    pub kind: ShareKind,
    pub format: u32,
    pub created_at: i64,
    pub counts: ArchiveCounts,
    pub data: ArchiveData,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Builds a shareable `.oort` archive (JSON string) for one notebook.
pub async fn build_notebook_share(
    pool: &SqlitePool,
    notebook_id: &str,
) -> Result<String, CoreError> {
    build_share(pool, ShareKind::Notebook, notebook_id).await
}

pub async fn build_share(
    pool: &SqlitePool,
    kind: ShareKind,
    id: &str,
) -> Result<String, CoreError> {
    let chapter_id = match kind {
        ShareKind::Notebook => None,
        ShareKind::Chapter => Some(id.to_string()),
        ShareKind::Topic => Some(repo::load_topic(pool, id).await?.chapter_id),
    };
    let notebook_id = match &chapter_id {
        Some(chapter_id) => repo::load_chapter(pool, chapter_id).await?.notebook_id,
        None => id.to_string(),
    };
    let all = export_data(pool).await?;

    let notebook = all
        .notebooks
        .iter()
        .find(|r| r.id == notebook_id && r.deleted_at.is_none())
        .cloned()
        .ok_or_else(|| CoreError::NotFound(format!("notebook {notebook_id}")))?;

    let chapters: Vec<_> = all
        .chapters
        .into_iter()
        .filter(|r| r.notebook_id == notebook_id && r.deleted_at.is_none())
        .filter(|r| chapter_id.as_ref().is_none_or(|id| &r.id == id))
        .collect();
    let chapter_ids: HashSet<String> = chapters.iter().map(|r| r.id.clone()).collect();

    let topics: Vec<_> = all
        .topics
        .into_iter()
        .filter(|r| chapter_ids.contains(&r.chapter_id) && r.deleted_at.is_none())
        .filter(|r| kind != ShareKind::Topic || r.id == id)
        .collect();
    let topic_ids: HashSet<String> = topics.iter().map(|r| r.id.clone()).collect();

    let topic_pages: Vec<_> = all
        .topic_pages
        .into_iter()
        .filter(|r| topic_ids.contains(&r.topic_id))
        .collect();

    let mut chapter_canvas: Vec<_> = all
        .chapter_canvas
        .into_iter()
        .filter(|r| chapter_ids.contains(&r.chapter_id))
        .collect();

    if kind == ShareKind::Topic {
        let pages: HashSet<String> = topic_ids
            .iter()
            .chain(topic_pages.iter().map(|p| &p.id))
            .map(|id| format!("page:{id}"))
            .collect();
        for canvas in &mut chapter_canvas {
            canvas.snapshot = filter_topic_snapshot(&canvas.snapshot, &pages)?;
            canvas.byte_size = canvas.snapshot.len() as i64;
            canvas.shape_count = snapshot_shape_count(&canvas.snapshot)?;
        }
    }

    let preset_ids: HashSet<String> = chapters
        .iter()
        .filter_map(|r| r.page_preset_id.clone())
        .chain(chapters.iter().filter_map(|r| r.ui_preset_id.clone()))
        .collect();
    let ui_presets: Vec<_> = all
        .ui_presets
        .into_iter()
        .filter(|r| preset_ids.contains(&r.id))
        .collect();

    let topic_tags: Vec<_> = all
        .topic_tags
        .into_iter()
        .filter(|r| topic_ids.contains(&r.topic_id))
        .collect();
    let tag_ids: HashSet<String> = topic_tags.iter().map(|r| r.tag_id.clone()).collect();
    let tags: Vec<_> = all
        .tags
        .into_iter()
        .filter(|r| tag_ids.contains(&r.id))
        .collect();

    let data = ArchiveData {
        ui_presets,
        notebooks: vec![notebook],
        chapters,
        topics,
        topic_pages,
        chapter_canvas,
        tags,
        topic_tags,
    };
    let counts = ArchiveCounts {
        notebooks: data.notebooks.len(),
        chapters: data.chapters.len(),
        topics: data.topics.len(),
        topic_pages: data.topic_pages.len(),
        chapter_canvas: data.chapter_canvas.len(),
        ui_presets: data.ui_presets.len(),
        tags: data.tags.len(),
        topic_tags: data.topic_tags.len(),
    };
    let archive = ShareArchive {
        app: "oort-notes".to_string(),
        kind,
        format: SHARE_FORMAT,
        created_at: now_ms(),
        counts,
        data,
    };

    Ok(serde_json::to_string(&archive)?)
}

/// Imports a notebook archive as a new notebook with fresh IDs.
pub async fn import_notebook(
    pool: &SqlitePool,
    archive_json: &str,
    name_override: Option<&str>,
) -> Result<Notebook, CoreError> {
    let result = import_share(pool, archive_json, None, name_override).await?;
    repo::load_notebook(pool, &result.notebook_id).await
}

pub async fn import_share(
    pool: &SqlitePool,
    archive_json: &str,
    destination_id: Option<&str>,
    name_override: Option<&str>,
) -> Result<ShareImportResult, CoreError> {
    if archive_json.len() > 64 * 1024 * 1024 {
        return Err(CoreError::Internal(
            "this .oort file is larger than 64 MB".into(),
        ));
    }
    let archive: ShareArchive = serde_json::from_str(archive_json)
        .map_err(|e| CoreError::Internal(format!("not a valid Oort file: {e}")))?;
    let kind = archive.kind;
    if archive.app != "oort-notes" {
        return Err(CoreError::Internal(format!(
            "this file is not an Oort archive (app: '{}')",
            archive.app
        )));
    }
    if archive.format == 0 || archive.format > SHARE_FORMAT {
        return Err(CoreError::Internal(format!(
            "this Oort file uses format {} but this version only understands up to {SHARE_FORMAT}; update the app to import it",
            archive.format
        )));
    }

    let mut data = archive.data;
    validate_share(&data, kind)?;
    if kind == ShareKind::Topic {
        let pages = data
            .topics
            .iter()
            .map(|r| &r.id)
            .chain(data.topic_pages.iter().map(|r| &r.id))
            .map(|id| format!("page:{id}"))
            .collect();
        for canvas in &mut data.chapter_canvas {
            canvas.snapshot = filter_topic_snapshot(&canvas.snapshot, &pages)?;
        }
    }
    let source = data
        .notebooks
        .first()
        .ok_or_else(|| CoreError::Internal("this notebook file has no notebook".to_string()))?;
    let imported_name = name_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| match kind {
            ShareKind::Notebook => source.name.trim(),
            ShareKind::Chapter => data.chapters[0].name.trim(),
            ShareKind::Topic => data.topics[0].name.trim(),
        });
    if imported_name.is_empty() {
        return Err(CoreError::Internal("import name is required".to_string()));
    }

    // Fresh IDs allow repeated imports without collisions.
    let destination = destination_id.filter(|id| !id.is_empty());
    let (notebook_id, destination_chapter_id) = match kind {
        ShareKind::Notebook => (repo::new_id(), None),
        ShareKind::Chapter => {
            let notebook = repo::load_notebook(
                pool,
                destination
                    .ok_or_else(|| CoreError::Internal("choose a destination notebook".into()))?,
            )
            .await?;
            (notebook.id, None)
        }
        ShareKind::Topic => {
            let chapter = repo::load_chapter(
                pool,
                destination
                    .ok_or_else(|| CoreError::Internal("choose a destination chapter".into()))?,
            )
            .await?;
            (chapter.notebook_id, Some(chapter.id))
        }
    };
    let mut chapter_ids: HashMap<String, String> = HashMap::new();
    for r in &data.chapters {
        chapter_ids.insert(
            r.id.clone(),
            destination_chapter_id.clone().unwrap_or_else(repo::new_id),
        );
    }
    let mut topic_ids: HashMap<String, String> = HashMap::new();
    for r in &data.topics {
        topic_ids.insert(r.id.clone(), repo::new_id());
    }
    let mut topic_page_ids: HashMap<String, String> = HashMap::new();
    for r in &data.topic_pages {
        topic_page_ids.insert(r.id.clone(), repo::new_id());
    }

    // Rewrite entity and canvas record references together.
    let mut page_replacements: BTreeMap<String, String> = BTreeMap::new();
    for (old, new) in &topic_ids {
        page_replacements.insert(old.clone(), new.clone());
        page_replacements.insert(format!("page:{old}"), format!("page:{new}"));
    }
    for (old, new) in &topic_page_ids {
        page_replacements.insert(old.clone(), new.clone());
        page_replacements.insert(format!("page:{old}"), format!("page:{new}"));
    }
    for canvas in &data.chapter_canvas {
        let snapshot: serde_json::Value = serde_json::from_str(&canvas.snapshot)?;
        if let Some(store) = snapshot
            .pointer("/document/store")
            .and_then(|v| v.as_object())
        {
            for id in store.keys() {
                if !page_replacements.contains_key(id)
                    && ["shape:", "asset:", "binding:"]
                        .iter()
                        .any(|prefix| id.starts_with(prefix))
                {
                    if let Some((prefix, _)) = id.split_once(':') {
                        page_replacements
                            .insert(id.clone(), format!("{prefix}:{}", repo::new_id()));
                    }
                }
            }
        }
    }

    let known_presets: HashSet<String> = sqlx::query_scalar("SELECT id FROM page_presets")
        .fetch_all(pool)
        .await?
        .into_iter()
        .collect();

    let mut tx = pool.begin().await?;

    // Reuse existing presets by ID.
    let mut ui_preset_ids: HashMap<String, String> = HashMap::new();
    for r in &data.ui_presets {
        let exists: Option<String> = sqlx::query_scalar("SELECT id FROM ui_presets WHERE id = ?")
            .bind(&r.id)
            .fetch_optional(&mut *tx)
            .await?;
        if exists.is_none() {
            sqlx::query(
                "INSERT INTO ui_presets (id, name, config, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?)",
            )
            .bind(&r.id)
            .bind(&r.name)
            .bind(&r.config)
            .bind(r.created_at)
            .bind(r.updated_at)
            .execute(&mut *tx)
            .await?;
        }
        ui_preset_ids.insert(r.id.clone(), r.id.clone());
    }

    // Tags are deduplicated by id, then by case-insensitive name.
    let existing_tags: Vec<(String, String)> = sqlx::query_as("SELECT id, name FROM tags")
        .fetch_all(&mut *tx)
        .await?;
    let mut tag_ids: HashMap<String, String> = HashMap::new();
    for r in &data.tags {
        if let Some((existing_id, _)) = existing_tags.iter().find(|(id, _)| id == &r.id) {
            tag_ids.insert(r.id.clone(), existing_id.clone());
            continue;
        }
        if let Some((existing_id, _)) = existing_tags
            .iter()
            .find(|(_, name)| name.eq_ignore_ascii_case(&r.name))
        {
            tag_ids.insert(r.id.clone(), existing_id.clone());
            continue;
        }
        sqlx::query("INSERT INTO tags (id, name, created_at) VALUES (?, ?, ?)")
            .bind(&r.id)
            .bind(&r.name)
            .bind(r.created_at)
            .execute(&mut *tx)
            .await?;
        tag_ids.insert(r.id.clone(), r.id.clone());
    }

    if kind == ShareKind::Notebook {
        sqlx::query(
            "INSERT INTO notebooks (id, name, label, description, icon, is_favorite,
                                position, last_opened_at, archived_at, created_at,
                                updated_at, deleted_at)
         VALUES (?, ?, ?, ?, ?, 0, 0, NULL, NULL, ?, ?, NULL)",
        )
        .bind(&notebook_id)
        .bind(imported_name)
        .bind(&source.label)
        .bind(&source.description)
        .bind(&source.icon)
        .bind(source.created_at)
        .bind(source.updated_at)
        .execute(&mut *tx)
        .await?;
    }

    for r in data.chapters.iter().filter(|_| kind != ShareKind::Topic) {
        let new_id = chapter_ids
            .get(&r.id)
            .ok_or_else(|| CoreError::Internal("chapter id map is missing an entry".to_string()))?;
        let page_preset_id = r
            .page_preset_id
            .as_ref()
            .filter(|p| known_presets.contains(*p));
        let ui_preset_id = r.ui_preset_id.as_ref().and_then(|id| ui_preset_ids.get(id));
        sqlx::query(
            "INSERT INTO chapters (id, notebook_id, name, canvas_type, page_preset_id,
                                   page_width, page_height, scroll_width, background,
                                   position, created_at, updated_at, deleted_at, ui_preset_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)",
        )
        .bind(new_id)
        .bind(&notebook_id)
        .bind(if kind == ShareKind::Chapter {
            imported_name
        } else {
            &r.name
        })
        .bind(&r.canvas_type)
        .bind(page_preset_id)
        .bind(r.page_width)
        .bind(r.page_height)
        .bind(r.scroll_width)
        .bind(&r.background)
        .bind(r.position)
        .bind(r.created_at)
        .bind(r.updated_at)
        .bind(ui_preset_id)
        .execute(&mut *tx)
        .await?;
    }

    for r in &data.topics {
        let new_id = topic_ids
            .get(&r.id)
            .ok_or_else(|| CoreError::Internal("topic id map is missing an entry".to_string()))?;
        let new_chapter_id = chapter_ids.get(&r.chapter_id).ok_or_else(|| {
            CoreError::Internal("topic references an unknown chapter".to_string())
        })?;
        let inherited = data
            .chapters
            .iter()
            .find(|c| c.id == r.chapter_id && r.canvas_type.is_none());
        let canvas_type = r
            .canvas_type
            .as_ref()
            .or_else(|| inherited.map(|c| &c.canvas_type));
        let page_preset_id = r
            .page_preset_id
            .as_ref()
            .or_else(|| inherited.and_then(|c| c.page_preset_id.as_ref()));
        let page_width = r
            .page_width
            .or_else(|| inherited.and_then(|c| c.page_width));
        let page_height = r
            .page_height
            .or_else(|| inherited.and_then(|c| c.page_height));
        sqlx::query(
            "INSERT INTO topics (id, chapter_id, name, position, is_pinned,
                                 last_opened_at, created_at, updated_at, deleted_at,
                                 canvas_type, page_preset_id, page_width, page_height)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)",
        )
        .bind(new_id)
        .bind(new_chapter_id)
        .bind(if kind == ShareKind::Topic {
            imported_name
        } else {
            &r.name
        })
        .bind(r.position)
        .bind(r.is_pinned)
        .bind(r.last_opened_at)
        .bind(r.created_at)
        .bind(r.updated_at)
        .bind(canvas_type)
        .bind(page_preset_id.filter(|id| known_presets.contains(*id)))
        .bind(page_width)
        .bind(page_height)
        .execute(&mut *tx)
        .await?;
    }

    for r in &data.topic_pages {
        let new_id = topic_page_ids.get(&r.id).ok_or_else(|| {
            CoreError::Internal("topic page id map is missing an entry".to_string())
        })?;
        let new_topic_id = topic_ids.get(&r.topic_id).ok_or_else(|| {
            CoreError::Internal("topic page references an unknown topic".to_string())
        })?;
        sqlx::query(
            "INSERT INTO topic_pages (id, topic_id, name, position, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(new_id)
        .bind(new_topic_id)
        .bind(&r.name)
        .bind(r.position)
        .bind(r.created_at)
        .bind(r.updated_at)
        .execute(&mut *tx)
        .await?;
    }

    for r in &data.chapter_canvas {
        let new_chapter_id = chapter_ids.get(&r.chapter_id).ok_or_else(|| {
            CoreError::Internal("canvas references an unknown chapter".to_string())
        })?;
        let mut snapshot = rewrite_snapshot(&r.snapshot, &page_replacements)?;
        if kind == ShareKind::Topic {
            let existing: Option<String> =
                sqlx::query_scalar("SELECT snapshot FROM chapter_canvas WHERE chapter_id = ?")
                    .bind(new_chapter_id)
                    .fetch_optional(&mut *tx)
                    .await?;
            if let Some(existing) = existing {
                snapshot = merge_snapshots(&existing, &snapshot)?;
            }
        }
        let byte_size = snapshot.len() as i64;
        sqlx::query(
            "INSERT INTO chapter_canvas (chapter_id, snapshot, snapshot_format,
                                         tldraw_version, shape_count, byte_size, saved_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(chapter_id) DO UPDATE SET snapshot = excluded.snapshot,
                snapshot_format = excluded.snapshot_format, tldraw_version = excluded.tldraw_version,
                shape_count = excluded.shape_count, byte_size = excluded.byte_size, saved_at = excluded.saved_at",
        )
        .bind(new_chapter_id)
        .bind(&snapshot)
        .bind(r.snapshot_format)
        .bind(&r.tldraw_version)
        .bind(snapshot_shape_count(&snapshot)?)
        .bind(byte_size)
        .bind(r.saved_at)
        .execute(&mut *tx)
        .await?;
    }

    for r in &data.topic_tags {
        let Some(new_topic_id) = topic_ids.get(&r.topic_id) else {
            continue;
        };
        let Some(new_tag_id) = tag_ids.get(&r.tag_id) else {
            continue;
        };
        sqlx::query("INSERT OR IGNORE INTO topic_tags (topic_id, tag_id) VALUES (?, ?)")
            .bind(new_topic_id)
            .bind(new_tag_id)
            .execute(&mut *tx)
            .await?;
    }

    // Restore source timestamps only for newly created parents.
    if kind == ShareKind::Notebook {
        sqlx::query("UPDATE notebooks SET updated_at = ? WHERE id = ?")
            .bind(source.updated_at)
            .bind(&notebook_id)
            .execute(&mut *tx)
            .await?;
    }
    for r in data.chapters.iter().filter(|_| kind != ShareKind::Topic) {
        let new_id = &chapter_ids[&r.id];
        sqlx::query("UPDATE chapters SET updated_at = ? WHERE id = ?")
            .bind(r.updated_at)
            .bind(new_id)
            .execute(&mut *tx)
            .await?;
    }
    for r in &data.topics {
        let new_id = &topic_ids[&r.id];
        sqlx::query("UPDATE topics SET updated_at = ? WHERE id = ?")
            .bind(r.updated_at)
            .bind(new_id)
            .execute(&mut *tx)
            .await?;
    }

    tx.commit().await?;

    let chapter_id = data.chapters.first().map(|r| chapter_ids[&r.id].clone());
    let id = match kind {
        ShareKind::Notebook => notebook_id.clone(),
        ShareKind::Chapter => chapter_ids[&data.chapters[0].id].clone(),
        ShareKind::Topic => topic_ids[&data.topics[0].id].clone(),
    };
    Ok(ShareImportResult {
        kind,
        id,
        notebook_id,
        chapter_id,
    })
}

fn validate_share(data: &ArchiveData, kind: ShareKind) -> Result<(), CoreError> {
    let notebooks: HashSet<_> = data.notebooks.iter().map(|r| &r.id).collect();
    let chapters: HashSet<_> = data.chapters.iter().map(|r| &r.id).collect();
    let topics: HashSet<_> = data.topics.iter().map(|r| &r.id).collect();
    let pages: HashSet<_> = data.topic_pages.iter().map(|r| &r.id).collect();
    let valid = data.notebooks.len() == 1
        && chapters.len() == data.chapters.len()
        && topics.len() == data.topics.len()
        && pages.len() == data.topic_pages.len()
        && (kind == ShareKind::Notebook || data.chapters.len() == 1)
        && (kind != ShareKind::Topic || data.topics.len() == 1)
        && data
            .chapters
            .iter()
            .all(|r| notebooks.contains(&r.notebook_id))
        && data.topics.iter().all(|r| chapters.contains(&r.chapter_id))
        && data
            .topic_pages
            .iter()
            .all(|r| topics.contains(&r.topic_id))
        && data
            .chapter_canvas
            .iter()
            .all(|r| chapters.contains(&r.chapter_id))
        && data.topic_tags.iter().all(|r| topics.contains(&r.topic_id));
    if !valid {
        return Err(CoreError::Internal("invalid Oort archive hierarchy".into()));
    }
    Ok(())
}

fn snapshot_shape_count(snapshot: &str) -> Result<i64, CoreError> {
    let value: serde_json::Value = serde_json::from_str(snapshot)?;
    Ok(value
        .pointer("/document/store")
        .and_then(|v| v.as_object())
        .map(|store| store.keys().filter(|id| id.starts_with("shape:")).count() as i64)
        .unwrap_or(0))
}

fn filter_topic_snapshot(snapshot: &str, pages: &HashSet<String>) -> Result<String, CoreError> {
    let mut value: serde_json::Value = serde_json::from_str(snapshot)?;
    let store = value
        .pointer_mut("/document/store")
        .and_then(|v| v.as_object_mut())
        .ok_or_else(|| CoreError::Internal("invalid canvas snapshot".into()))?;
    let mut keep = pages.clone();
    loop {
        let before = keep.len();
        for (id, record) in store.iter() {
            if record
                .get("parentId")
                .and_then(|v| v.as_str())
                .is_some_and(|parent| keep.contains(parent))
            {
                keep.insert(id.clone());
            }
        }
        if keep.len() == before {
            break;
        }
    }
    for (id, record) in store.iter() {
        if id.starts_with("binding:")
            && ["fromId", "toId"].iter().all(|key| {
                record
                    .get(key)
                    .and_then(|v| v.as_str())
                    .is_some_and(|id| keep.contains(id))
            })
        {
            keep.insert(id.clone());
        }
    }
    let mut references = HashSet::new();
    for id in &keep {
        if let Some(record) = store.get(id) {
            collect_asset_references(record, &mut references);
        }
    }
    keep.extend(references);
    store.retain(|id, _| keep.contains(id) || id == "document:document");
    value.as_object_mut().map(|v| v.remove("session"));
    Ok(serde_json::to_string(&value)?)
}

fn collect_asset_references(value: &serde_json::Value, ids: &mut HashSet<String>) {
    match value {
        serde_json::Value::String(id) if id.starts_with("asset:") => {
            ids.insert(id.clone());
        }
        serde_json::Value::Array(items) => {
            items.iter().for_each(|v| collect_asset_references(v, ids))
        }
        serde_json::Value::Object(obj) => {
            obj.values().for_each(|v| collect_asset_references(v, ids))
        }
        _ => {}
    }
}

fn merge_snapshots(existing: &str, imported: &str) -> Result<String, CoreError> {
    let mut existing: serde_json::Value = serde_json::from_str(existing)?;
    let imported: serde_json::Value = serde_json::from_str(imported)?;
    if existing.pointer("/document/schema") != imported.pointer("/document/schema") {
        return Err(CoreError::Internal(
            "canvas schemas differ; import into a new chapter or update the app".into(),
        ));
    }
    let target = existing
        .pointer_mut("/document/store")
        .and_then(|v| v.as_object_mut())
        .ok_or_else(|| CoreError::Internal("invalid destination canvas snapshot".into()))?;
    let source = imported
        .pointer("/document/store")
        .and_then(|v| v.as_object())
        .ok_or_else(|| CoreError::Internal("invalid imported canvas snapshot".into()))?;
    target.extend(
        source
            .iter()
            .filter(|(id, _)| id.as_str() != "document:document")
            .map(|(id, record)| (id.clone(), record.clone())),
    );
    Ok(serde_json::to_string(&existing)?)
}

fn rewrite_snapshot(
    snapshot: &str,
    replacements: &BTreeMap<String, String>,
) -> Result<String, CoreError> {
    let mut value: serde_json::Value = serde_json::from_str(snapshot)?;
    rewrite_value(&mut value, replacements);
    Ok(serde_json::to_string(&value)?)
}

fn rewrite_value(value: &mut serde_json::Value, replacements: &BTreeMap<String, String>) {
    match value {
        serde_json::Value::String(s) => {
            if let Some(new) = replacements.get(s) {
                *s = new.clone();
            }
        }
        serde_json::Value::Array(items) => {
            for item in items {
                rewrite_value(item, replacements);
            }
        }
        serde_json::Value::Object(obj) => {
            let mut new_obj = serde_json::Map::new();
            for (key, mut child) in std::mem::take(obj) {
                rewrite_value(&mut child, replacements);
                let new_key = replacements.get(&key).cloned().unwrap_or(key);
                new_obj.insert(new_key, child);
            }
            *obj = new_obj;
        }
        _ => {}
    }
}
