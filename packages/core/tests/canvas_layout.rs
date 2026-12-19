use note_core::{canvas_layout::{resize_topic_pages, ResizeError, ResizeTopicPages}, init_memory_pool, repo};
use serde_json::{json, Value};
use sqlx::SqlitePool;

async fn seed() -> (SqlitePool, String) {
    let pool = init_memory_pool().await.unwrap();
    let notebook = repo::create_notebook(&pool, &repo::new_id(), "Notebook", None, None, None).await.unwrap();
    let chapter = repo::create_chapter(&pool, &repo::new_id(), &notebook.id, "Chapter", "page", None, Some(800), Some(1000), None, None, None).await.unwrap();
    let topic = repo::create_topic(&pool, &repo::new_id(), &chapter.id, "Topic").await.unwrap();
    (pool, topic.id)
}

fn input(id: &str) -> ResizeTopicPages {
    let page_id = format!("page:{id}");
    ResizeTopicPages { width: 1600, height: 2000, expected_width: 800, expected_height: 1000,
        snapshot: json!({"document":{"store":{
            page_id.clone(): {"id":page_id,"typeName":"page","meta":{"oortPageSize":{"width":1600,"height":2000}}},
            "page:other": {"id":"page:other","typeName":"page","meta":{"keep":"other topic"}},
            "shape:second-sheet": {"id":"shape:second-sheet","typeName":"shape","y":2120}
        }}}),
    }
}

#[tokio::test]
async fn saves_real_dimensions_and_reflowed_content_together_for_legacy_topics() {
    let (pool, id) = seed().await;
    let requested = input(&id);
    let expected = requested.snapshot.clone();
    let topic = resize_topic_pages(&pool, &id, requested).await.unwrap();
    assert_eq!((topic.page_width, topic.page_height), (Some(1600), Some(2000)));
    let saved = repo::load_chapter_canvas(&pool, &topic.chapter_id).await.unwrap();
    assert_eq!(saved.snapshot, expected);
    assert_eq!(saved.shape_count, 1);
    assert_eq!(saved.snapshot["document"]["store"]["page:other"]["meta"]["keep"], "other topic");
}

#[tokio::test]
async fn persistence_failure_rolls_back_the_dimensions_too() {
    let (pool, id) = seed().await;
    let topic = repo::load_topic(&pool, &id).await.unwrap();
    let before = json!({"before":"unchanged"});
    repo::save_chapter_canvas(&pool, &topic.chapter_id, &before, None).await.unwrap();
    sqlx::query("CREATE TRIGGER reject_test_canvas BEFORE INSERT ON chapter_canvas BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;")
        .execute(&pool).await.unwrap();
    assert!(resize_topic_pages(&pool, &id, input(&id)).await.is_err());
    let topic = repo::load_topic(&pool, &id).await.unwrap();
    assert_eq!((topic.page_width, topic.page_height), (Some(800), Some(1000)));
    assert_eq!(repo::load_chapter_canvas(&pool, &topic.chapter_id).await.unwrap().snapshot, before);
}

#[tokio::test]
async fn stale_dimensions_and_mismatched_snapshots_are_rejected_without_changes() {
    let (pool, id) = seed().await;
    let mut stale = input(&id);
    stale.expected_width = 999;
    assert!(matches!(resize_topic_pages(&pool, &id, stale).await, Err(ResizeError::Conflict)));
    let mut mismatch = input(&id);
    mismatch.snapshot = Value::Null;
    assert!(matches!(resize_topic_pages(&pool, &id, mismatch).await, Err(ResizeError::Invalid(_))));
    assert_eq!(repo::load_topic(&pool, &id).await.unwrap().page_width, Some(800));
}
