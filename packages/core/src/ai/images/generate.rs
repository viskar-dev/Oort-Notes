use super::{config, http};
use crate::ai::{bridge, dispatch::DispatchCtx, params::GenerateImagesArgs};
use crate::CoreError;
use serde_json::{json, Value};
use std::sync::{Arc, OnceLock};
use tokio::sync::Semaphore;

fn err(message: &str) -> CoreError {
    CoreError::Ai(message.into())
}

pub fn validate_args(args: &GenerateImagesArgs) -> Result<(), CoreError> {
    if args.images.is_empty() || args.images.len() > 5 {
        return Err(err("generate_images requires 1–5 images"));
    }
    for item in &args.images {
        if item.prompt.trim().is_empty() || item.prompt.len() > 12000 {
            return Err(err("each image prompt must contain 1–12000 bytes"));
        }
        if !item.x.is_finite()
            || !item.y.is_finite()
            || item.x.abs() > 1e7
            || item.y.abs() > 1e7
            || !item.width.is_finite()
            || !item.height.is_finite()
            || !(64.0..=2048.0).contains(&item.width)
            || !(64.0..=2048.0).contains(&item.height)
        {
            return Err(err(
                "images need finite measured x/y and display width/height between 64 and 2048",
            ));
        }
    }
    Ok(())
}

pub async fn generate_images(
    ctx: &DispatchCtx<'_>,
    args: GenerateImagesArgs,
) -> Result<Value, CoreError> {
    validate_args(&args)?;
    let config = config::load(ctx.pool).await?;
    config::validate(&config)?;
    if !config.enabled {
        return Err(err("enable image generation in Settings → AI first"));
    }
    if ctx.origin == bridge::CallOrigin::Mcp && !config.allow_mcp {
        return Err(err(
            "external MCP image generation is disabled in Settings → AI",
        ));
    }
    let bridge = ctx
        .bridge
        .ok_or_else(|| err("image generation requires the desktop canvas bridge"))?;
    let active = ctx
        .active_canvas()
        .await?
        .ok_or_else(|| err("open a canvas before generating images"))?;
    let canvas_id = active.target_id().to_string();
    let endpoint = config.endpoint.clone();
    let key = if config.use_api_key {
        tokio::task::spawn_blocking(move || config::get_key(&endpoint))
            .await
            .map_err(|_| err("image keychain task failed"))??
    } else {
        None
    };
    if config.use_api_key && key.is_none() {
        return Err(err("configure an image API key in Settings → AI"));
    }
    let client = http::client()?;
    let job = uuid::Uuid::new_v4().to_string();
    let call =
        |args| bridge::call_frontend_tool(bridge, "image_generation", args, &canvas_id, ctx.origin);
    if let Err(error) = call(json!({"stage":"prepare", "job":job, "images":args.images})).await {
        let _ = call(json!({"stage":"finish", "job":job})).await;
        return Err(error);
    }
    static LIMIT: OnceLock<Arc<Semaphore>> = OnceLock::new();
    let limit = LIMIT.get_or_init(|| Arc::new(Semaphore::new(2))).clone();
    let mut results = Vec::new();
    // Schedule pairs so no more than two paid requests run at once, including other callers.
    for (pair, items) in args.images.chunks(2).enumerate() {
        if bridge.is_cancelled(ctx.origin)
            || ctx
                .active_canvas()
                .await
                .ok()
                .flatten()
                .as_ref()
                .map(|c| c.target_id())
                != Some(canvas_id.as_str())
        {
            results.push(json!({"status":"cancelled", "reason":"stopped or canvas changed; queued images were not submitted"}));
            break;
        }
        let mut tasks = tokio::task::JoinSet::new();
        for (offset, item) in items.iter().enumerate() {
            let index = pair * 2 + offset;
            let permit = match limit.clone().acquire_owned().await {
                Ok(permit) => permit,
                Err(_) => {
                    results.push(
                        json!({"index":index,"status":"failed","error":"image queue closed"}),
                    );
                    break;
                }
            };
            if bridge.is_cancelled(ctx.origin) {
                results.push(json!({"index":index,"status":"cancelled","reason":"not submitted"}));
                break;
            }
            if call(json!({"stage":"check", "job":job, "index":index}))
                .await
                .is_err()
            {
                results.push(json!({"index":index,"status":"cancelled","reason":"canvas or reserved space is no longer available; not submitted"}));
                continue;
            }
            let (client, config, key, prompt) = (
                client.clone(),
                config.clone(),
                key.clone(),
                item.prompt.clone(),
            );
            tasks.spawn(async move {
                let _permit = permit;
                Ok::<_, CoreError>((
                    index,
                    http::generate(&client, &config, key.as_deref(), &prompt).await,
                ))
            });
        }
        while let Some(result) = tasks.join_next().await {
            let (index, generated) = match result {
                Ok(Ok(result)) => result,
                _ => {
                    results.push(json!({"status":"failed", "error":"image worker interrupted; check billing before retrying"}));
                    continue;
                }
            };
            let outcome = match generated {
                Ok(image) => match call(json!({"stage":"complete", "job":job, "index":index, "base64":image.base64, "mime":image.mime})).await {
                    Ok(value) => json!({"index":index, "status":"complete", "image":value}),
                    Err(_) => json!({"index":index, "status":"failed", "error":"image was generated but could not be inserted; the provider may have billed it"}),
                },
                Err(error) => {
                    let _ = call(json!({"stage":"failed", "job":job, "index":index})).await;
                    json!({"index":index, "status":"failed", "error":error.to_string()})
                }
            };
            results.push(outcome);
        }
    }
    let _ = call(json!({"stage":"finish", "job":job})).await;
    for index in 0..args.images.len() {
        if !results
            .iter()
            .any(|value| value["index"].as_u64() == Some(index as u64))
        {
            results.push(json!({"index":index,"status":"not_completed","reason":"no completion recorded; check provider billing before retrying"}));
        }
    }
    let completed = results
        .iter()
        .filter(|value| value["status"] == "complete")
        .count();
    results.sort_by_key(|value| value["index"].as_u64().unwrap_or(u64::MAX));
    let status = if completed == args.images.len() {
        "complete"
    } else if completed > 0 {
        "partial"
    } else {
        "failed_or_cancelled"
    };
    Ok(
        json!({"status":status, "results":results, "requested":args.images.len(), "completed":completed, "retry":"Retry failed items only, after checking provider billing; never repeat the entire batch automatically."}),
    )
}
