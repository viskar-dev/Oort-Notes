//! Round-trip tests for single-notebook `.oort` share files: export one
//! notebook, import it as a copy with fresh ids, and prove the canvas
//! page references were rewritten to the copied topic ids.

use note_core::init_memory_pool;
use note_core::repo::*;
use note_core::share::{
    build_notebook_share, build_share, import_notebook, import_share, ShareKind,
};
use serde_json::{json, Value};
use sqlx::SqlitePool;

async fn seed(pool: &SqlitePool) -> (String, String, String, Value) {
    let ui = create_ui_preset(pool, &new_id(), "Focus", &json!({"zen": true}))
        .await
        .unwrap();

    let notebook = create_notebook(
        pool,
        &new_id(),
        "Physics",
        Some("PHYS"),
        Some("Mechanics 101"),
        Some("atom"),
    )
    .await
    .unwrap();
    let chapter = create_chapter(
        pool,
        &new_id(),
        &notebook.id,
        "Kinematics",
        "page",
        Some("a4-portrait"),
        None,
        None,
        None,
        Some("grid"),
        Some(&ui.id),
    )
    .await
    .unwrap();
    let topic = create_topic(pool, &new_id(), &chapter.id, "Free fall")
        .await
        .unwrap();
    let page = create_topic_page(pool, &new_id(), &topic.id, "Page 1")
        .await
        .unwrap();

    let snapshot = json!({
        "document": {
            "store": {
                format!("page:{}", topic.id): { "id": format!("page:{}", topic.id), "name": "Free fall" },
                format!("page:{}", page.id): { "id": format!("page:{}", page.id), "name": "Page 1" },
                "shape:s1": { "id": "shape:s1", "type": "geo", "parentId": format!("page:{}", topic.id) }
            }
        },
        "session": { "currentPageId": format!("page:{}", topic.id) }
    });
    save_chapter_canvas(pool, &chapter.id, &snapshot, Some("3.0.0"))
        .await
        .unwrap();

    (notebook.id, chapter.id, topic.id, snapshot)
}

#[tokio::test]
async fn notebook_share_roundtrip_creates_a_copy() {
    let source = init_memory_pool().await.unwrap();
    let (notebook_id, chapter_id, topic_id, _snapshot) = seed(&source).await;

    let archive = build_notebook_share(&source, &notebook_id).await.unwrap();
    let parsed: Value = serde_json::from_str(&archive).unwrap();
    assert_eq!(parsed["kind"], "notebook");
    assert_eq!(parsed["data"]["notebooks"][0]["name"], "Physics");
    assert_eq!(parsed["data"]["notebooks"].as_array().unwrap().len(), 1);

    let target = init_memory_pool().await.unwrap();
    let imported = import_notebook(&target, &archive, Some("Physics copy"))
        .await
        .unwrap();

    assert_ne!(imported.id, notebook_id);
    assert_eq!(imported.name, "Physics copy");
    assert_eq!(imported.chapters_count, 1);
    assert_eq!(imported.topics_count, 1);

    // The copied notebook has fresh chapter/topic ids, and the canvas page
    // records now reference the copied topics.
    let chapters = list_chapters(&target, &imported.id).await.unwrap();
    assert_eq!(chapters.len(), 1);
    assert_ne!(chapters[0].id, chapter_id);
    assert_eq!(
        chapters[0].ui_preset_id,
        Some(list_ui_presets(&target).await.unwrap()[0].id.clone())
    );

    let topics = list_topics(&target, &chapters[0].id).await.unwrap();
    assert_eq!(topics.len(), 1);
    assert_ne!(topics[0].id, topic_id);
    assert_eq!(topics[0].name, "Free fall");

    let canvas = load_chapter_canvas(&target, &chapters[0].id).await.unwrap();
    let store = &canvas.snapshot["document"]["store"];
    let page_key = format!("page:{}", topics[0].id);
    assert!(
        store.get(&page_key).is_some(),
        "canvas should reference the copied topic"
    );
    assert_eq!(canvas.snapshot["session"]["currentPageId"], page_key);
    assert!(
        store.get(&format!("page:{}", topic_id)).is_none(),
        "old topic id must not remain in the copy"
    );

    // The same file can be imported again with a different name.
    let second = import_notebook(&target, &archive, Some("Physics second copy"))
        .await
        .unwrap();
    assert_ne!(second.id, imported.id);
    assert_eq!(second.name, "Physics second copy");
}

#[tokio::test]
async fn notebook_share_rejects_foreign_files() {
    let pool = init_memory_pool().await.unwrap();
    let result = import_notebook(&pool, r#"{"app":"other","kind":"notebook","format":1,"created_at":1,"counts":{"notebooks":0,"chapters":0,"topics":0,"topic_pages":0,"chapter_canvas":0,"ui_presets":0,"tags":0,"topic_tags":0},"data":{"ui_presets":[],"notebooks":[],"chapters":[],"topics":[],"topic_pages":[],"chapter_canvas":[],"tags":[],"topic_tags":[]}}"#, None).await;
    assert!(result.is_err());
}

#[tokio::test]
async fn notebook_share_keeps_mixed_topic_layouts_and_reads_legacy_files() {
    let pool = init_memory_pool().await.unwrap();
    let (notebook_id, chapter_id, _, _) = seed(&pool).await;
    let infinite = create_topic_with_layout(
        &pool,
        &new_id(),
        &chapter_id,
        "Sketches",
        TopicLayout {
            canvas_type: Some("infinite".into()),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let finite = create_topic_with_layout(
        &pool,
        &new_id(),
        &chapter_id,
        "Small sheets",
        TopicLayout {
            canvas_type: Some("page".into()),
            page_width: Some(600),
            page_height: Some(900),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(infinite.canvas_type, "infinite");
    assert_eq!(infinite.page_width, None);
    assert_eq!(finite.page_width, Some(600));

    let archive = build_notebook_share(&pool, &notebook_id).await.unwrap();
    let target = init_memory_pool().await.unwrap();
    let imported = import_notebook(&target, &archive, None).await.unwrap();
    let chapters = list_chapters(&target, &imported.id).await.unwrap();
    let topics = list_topics(&target, &chapters[0].id).await.unwrap();
    assert_eq!(
        topics
            .iter()
            .find(|t| t.name == "Sketches")
            .unwrap()
            .canvas_type,
        "infinite"
    );
    let sheet = topics.iter().find(|t| t.name == "Small sheets").unwrap();
    assert_eq!(
        (sheet.page_width, sheet.page_height),
        (Some(600), Some(900))
    );
    assert_eq!(
        topics
            .iter()
            .find(|t| t.name == "Free fall")
            .unwrap()
            .page_width,
        chapters[0].page_width
    );

    let mut legacy: Value = serde_json::from_str(&archive).unwrap();
    legacy["format"] = json!(1);
    for row in legacy["data"]["topics"].as_array_mut().unwrap() {
        for field in ["canvas_type", "page_preset_id", "page_width", "page_height"] {
            row.as_object_mut().unwrap().remove(field);
        }
    }
    let imported = import_notebook(&target, &legacy.to_string(), Some("Legacy"))
        .await
        .unwrap();
    let chapters = list_chapters(&target, &imported.id).await.unwrap();
    let topics = list_topics(&target, &chapters[0].id).await.unwrap();
    assert!(topics
        .iter()
        .all(|t| t.canvas_type == "page" && t.page_width == chapters[0].page_width));
}

#[tokio::test]
async fn chapter_share_imports_into_an_existing_notebook() {
    let source = init_memory_pool().await.unwrap();
    let (_, chapter_id, topic_id, _) = seed(&source).await;
    let archive = build_share(&source, ShareKind::Chapter, &chapter_id)
        .await
        .unwrap();
    let parsed: Value = serde_json::from_str(&archive).unwrap();
    assert_eq!(parsed["kind"], "chapter");
    assert_eq!(parsed["data"]["chapters"].as_array().unwrap().len(), 1);

    let target = init_memory_pool().await.unwrap();
    let notebook = create_notebook(&target, &new_id(), "Destination", None, None, None)
        .await
        .unwrap();
    assert!(import_share(&target, &archive, None, None).await.is_err());
    assert!(import_share(&target, &archive, Some("missing"), None)
        .await
        .is_err());
    let result = import_share(&target, &archive, Some(&notebook.id), Some("Chapter copy"))
        .await
        .unwrap();
    assert_eq!(result.kind, ShareKind::Chapter);
    assert_eq!(result.notebook_id, notebook.id);
    assert_ne!(result.id, chapter_id);
    let chapter = load_chapter(&target, &result.id).await.unwrap();
    assert_eq!(chapter.name, "Chapter copy");
    assert_eq!(chapter.topics_count, 1);
    let topics = list_topics(&target, &chapter.id).await.unwrap();
    assert_ne!(topics[0].id, topic_id);
    let notebook_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM notebooks")
        .fetch_one(&target)
        .await
        .unwrap();
    assert_eq!(notebook_count, 1);
}

#[tokio::test]
async fn topic_share_filters_other_topics_and_merges_without_collisions() {
    let pool = init_memory_pool().await.unwrap();
    let (_, chapter_id, topic_id, mut snapshot) = seed(&pool).await;
    let sibling = create_topic(&pool, &new_id(), &chapter_id, "Private sibling")
        .await
        .unwrap();
    let store = snapshot["document"]["store"].as_object_mut().unwrap();
    store.insert(
        "document:document".into(),
        json!({"id":"document:document", "typeName":"document"}),
    );
    store.insert(
        format!("page:{}", sibling.id),
        json!({"id":format!("page:{}", sibling.id)}),
    );
    store.insert(
        "shape:private".into(),
        json!({"id":"shape:private", "parentId":format!("page:{}", sibling.id)}),
    );
    store.insert(
        "shape:child".into(),
        json!({"id":"shape:child", "parentId":"shape:s1", "props":{"assetId":"asset:used"}}),
    );
    store.insert(
        "asset:used".into(),
        json!({"id":"asset:used", "typeName":"asset"}),
    );
    store.insert(
        "asset:private".into(),
        json!({"id":"asset:private", "typeName":"asset"}),
    );
    store.insert(
        "binding:internal".into(),
        json!({"id":"binding:internal", "fromId":"shape:s1", "toId":"shape:child"}),
    );
    store.insert(
        "binding:external".into(),
        json!({"id":"binding:external", "fromId":"shape:s1", "toId":"shape:private"}),
    );
    save_chapter_canvas(&pool, &chapter_id, &snapshot, None)
        .await
        .unwrap();

    let archive = build_share(&pool, ShareKind::Topic, &topic_id)
        .await
        .unwrap();
    let parsed: Value = serde_json::from_str(&archive).unwrap();
    assert_eq!(parsed["kind"], "topic");
    assert_eq!(parsed["data"]["topics"].as_array().unwrap().len(), 1);
    let canvas: Value = serde_json::from_str(
        parsed["data"]["chapter_canvas"][0]["snapshot"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    let store = canvas["document"]["store"].as_object().unwrap();
    assert!(store.contains_key("shape:child"));
    assert!(store.contains_key("asset:used"));
    assert!(store.contains_key("binding:internal"));
    assert!(store.contains_key("document:document"));
    for id in ["shape:private", "asset:private", "binding:external"] {
        assert!(!store.contains_key(id));
    }
    assert!(!store.contains_key(&format!("page:{}", sibling.id)));
    assert!(canvas.get("session").is_none());

    for name in ["First copy", "Second copy"] {
        let imported = import_share(&pool, &archive, Some(&chapter_id), Some(name))
            .await
            .unwrap();
        assert_eq!(imported.kind, ShareKind::Topic);
        assert_ne!(imported.id, topic_id);
        assert_eq!(load_topic(&pool, &imported.id).await.unwrap().name, name);
        assert_eq!(
            list_topic_pages(&pool, &imported.id).await.unwrap().len(),
            1
        );
        let merged = load_chapter_canvas(&pool, &chapter_id).await.unwrap();
        let store = merged.snapshot["document"]["store"].as_object().unwrap();
        assert!(store.contains_key(&format!("page:{}", imported.id)));
        assert!(store.contains_key("shape:private"));
        assert!(store.contains_key("shape:s1"));
        assert_eq!(merged.snapshot["session"], snapshot["session"]);
        let imported_page = format!("page:{}", imported.id);
        let parent = store
            .values()
            .find(|r| r["parentId"] == imported_page)
            .unwrap();
        assert_ne!(parent["id"], "shape:s1");
    }
    assert_eq!(list_topics(&pool, &chapter_id).await.unwrap().len(), 4);
    let canvas = load_chapter_canvas(&pool, &chapter_id).await.unwrap();
    assert_eq!(canvas.shape_count, 7);
}

#[tokio::test]
async fn share_validation_and_failed_canvas_merge_leave_destination_unchanged() {
    let pool = init_memory_pool().await.unwrap();
    let (_, chapter_id, topic_id, _) = seed(&pool).await;
    let archive = build_share(&pool, ShareKind::Topic, &topic_id)
        .await
        .unwrap();
    let mut invalid: Value = serde_json::from_str(&archive).unwrap();
    invalid["data"]["topics"][0]["chapter_id"] = json!("missing");
    assert!(
        import_share(&pool, &invalid.to_string(), Some(&chapter_id), None)
            .await
            .is_err()
    );
    invalid = serde_json::from_str(&archive).unwrap();
    invalid["format"] = json!(999);
    assert!(
        import_share(&pool, &invalid.to_string(), Some(&chapter_id), None)
            .await
            .is_err()
    );
    invalid = serde_json::from_str(&archive).unwrap();
    let mut canvas: Value = serde_json::from_str(
        invalid["data"]["chapter_canvas"][0]["snapshot"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    canvas["document"]["schema"] = json!({"schemaVersion": 999});
    invalid["data"]["chapter_canvas"][0]["snapshot"] = json!(canvas.to_string());
    assert!(
        import_share(&pool, &invalid.to_string(), Some(&chapter_id), None)
            .await
            .is_err()
    );
    assert_eq!(list_topics(&pool, &chapter_id).await.unwrap().len(), 1);
}

#[tokio::test]
async fn topic_share_imports_into_an_empty_chapter() {
    let pool = init_memory_pool().await.unwrap();
    let (notebook_id, _, topic_id, _) = seed(&pool).await;
    let chapter = create_chapter(
        &pool,
        &new_id(),
        &notebook_id,
        "Empty",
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
    let archive = build_share(&pool, ShareKind::Topic, &topic_id)
        .await
        .unwrap();
    let imported = import_share(&pool, &archive, Some(&chapter.id), None)
        .await
        .unwrap();
    let topic = load_topic(&pool, &imported.id).await.unwrap();
    assert_eq!(topic.canvas_type, "page");
    assert_eq!(topic.chapter_id, chapter.id);
    let canvas = load_chapter_canvas(&pool, &chapter.id).await.unwrap();
    assert!(canvas.snapshot["document"]["store"]
        .get(format!("page:{}", topic.id))
        .is_some());
}
