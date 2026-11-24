use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use note_core::repo;
use serde_json::{json, Value};
use tower::ServiceExt;

#[tokio::test]
async fn share_routes_export_and_import_each_kind() {
    let pool = note_core::init_memory_pool().await.unwrap();
    let notebook = repo::create_notebook(&pool, &repo::new_id(), "Physics", None, None, None)
        .await
        .unwrap();
    let chapter = repo::create_chapter(
        &pool,
        &repo::new_id(),
        &notebook.id,
        "Mechanics",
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
    let topic = repo::create_topic(&pool, &repo::new_id(), &chapter.id, "Gravity")
        .await
        .unwrap();
    let app = note_server::build_router(pool);

    for (kind, id, destination) in [
        ("notebook", &notebook.id, None),
        ("chapter", &chapter.id, Some(&notebook.id)),
        ("topic", &topic.id, Some(&chapter.id)),
    ] {
        let response = app
            .clone()
            .oneshot(
                Request::get(format!("/api/share/{kind}/{id}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let archive: String = serde_json::from_slice(&bytes).unwrap();
        let contents: Value = serde_json::from_str(&archive).unwrap();
        assert_eq!(contents["kind"], kind);

        let response = app
            .clone()
            .oneshot(
                Request::post("/api/share/import")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({"archive":archive, "destination_id":destination, "name":"Imported"})
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let imported: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(imported["kind"], kind);
        assert_ne!(imported["id"], id.as_str());
    }
}
