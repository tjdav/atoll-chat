mod common;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use axum::Router;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;
use std::fs;
use std::path::{Path, PathBuf};
use tempfile::TempDir;
use tower::ServiceExt;

const STICKER_ONE: &str = "stk_0000000000000001";
const STICKER_TWO: &str = "stk_0000000000000002";
const TELEGRAM_BYTES: &[u8] = b"telegram-sticker-bytes";
const WHATSAPP_BYTES: &[u8] = b"whatsapp-sticker-bytes";

struct BundleFixture {
    _dir: TempDir,
    root: PathBuf,
}

fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

fn add_sticker(
    root: &Path,
    id: &str,
    category: &str,
    prompt: &str,
    files: &[(&str, &str, &str, &[u8])],
) -> Value {
    let mut file_map = serde_json::Map::new();
    for (preset, extension, content_type, bytes) in files {
        let relative = format!("files/{id}/{preset}.{extension}");
        let path = root.join(&relative);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, bytes).unwrap();
        file_map.insert(
            (*preset).to_string(),
            json!({
                "path": relative,
                "content_type": content_type,
                "width": 512,
                "height": 512,
                "bytes": bytes.len(),
                "sha256": sha256_hex(bytes),
            }),
        );
    }
    json!({
        "id": id,
        "category": category,
        "tags": [category, "happy"],
        "style_version": "1",
        "seed": 42,
        "prompt_hash": sha256_hex(prompt.as_bytes()),
        "prompt": prompt,
        "alpha_verified": true,
        "review_status": "approved",
        "created_at": "2026-01-01T00:00:00Z",
        "files": file_map,
    })
}

fn write_bundle() -> BundleFixture {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("bundle");
    fs::create_dir_all(&root).unwrap();
    let sticker_one = add_sticker(
        &root,
        STICKER_ONE,
        "reaction",
        "compiled reaction prompt",
        &[
            ("telegram", "png", "image/png", TELEGRAM_BYTES),
            ("whatsapp", "webp", "image/webp", WHATSAPP_BYTES),
        ],
    );
    let sticker_two = add_sticker(
        &root,
        STICKER_TWO,
        "character",
        "compiled character prompt",
        &[("telegram", "png", "image/png", b"character-bytes")],
    );
    let manifest = json!({
        "schema_version": 1,
        "bundle_id": "bnd_test",
        "generated_at": "2026-01-01T00:00:00Z",
        "forge_version": "0.1.0",
        "model": {"id": "flux2-klein-4b", "license": "Apache-2.0"},
        "stickers": [sticker_one, sticker_two],
    });
    fs::write(
        root.join("manifest.json"),
        serde_json::to_vec_pretty(&manifest).unwrap(),
    )
    .unwrap();
    BundleFixture { _dir: dir, root }
}

async fn setup_enabled_app(
    asset_dir: PathBuf,
    max_page_size: usize,
) -> (Router, SqlitePool, String) {
    let (app, pool, _) = common::setup_test_app_with_custom_config(move |config| {
        config.sticker_catalog_enabled = true;
        config.sticker_asset_dir = asset_dir;
        config.sticker_default_preset = "telegram".to_string();
        config.sticker_max_page_size = max_page_size;
        config.sticker_on_demand_enabled = true;
    })
    .await;
    let (token, _user_id) = common::create_test_user_and_session(&app, &pool).await;
    (app, pool, token)
}

async fn send(
    app: &Router,
    request: Request<Body>,
) -> (StatusCode, axum::http::HeaderMap, Vec<u8>) {
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let headers = response.headers().clone();
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap()
        .to_vec();
    (status, headers, body)
}

fn authed(method: &str, uri: &str, token: &str) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(uri)
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .body(Body::empty())
        .unwrap()
}

fn unauthenticated(method: &str, uri: &str) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(uri)
        .body(Body::empty())
        .unwrap()
}

fn json_body(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes).unwrap()
}

#[tokio::test]
async fn test_sticker_catalog_requires_authentication() {
    let bundle = write_bundle();
    let (app, _pool, token) = setup_enabled_app(bundle.root, 100).await;

    let (status, _, _) = send(&app, unauthenticated("GET", "/api/v1/stickers")).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    let (status, _, _) = send(
        &app,
        unauthenticated("GET", &format!("/api/v1/stickers/{STICKER_ONE}")),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    let (status, _, _) = send(&app, unauthenticated("POST", "/api/v1/stickers/on-demand")).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    let (status, _, _) = send(&app, authed("GET", "/api/v1/stickers", &token)).await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn test_sticker_catalog_categories_listing_detail_and_file_delivery() {
    let bundle = write_bundle();
    let (app, _pool, token) = setup_enabled_app(bundle.root, 1).await;

    let (status, _, body) = send(&app, authed("GET", "/api/v1/stickers", &token)).await;
    assert_eq!(status, StatusCode::OK);
    let page = json_body(&body);
    assert_eq!(page["total"], 2);
    assert_eq!(page["items"].as_array().unwrap().len(), 1);
    assert_eq!(page["items"][0]["id"], STICKER_ONE);
    assert_eq!(page["items"][0]["preview_preset"], "telegram");
    assert!(page["items"][0].get("prompt").is_none());
    let cursor = page["next_cursor"].as_str().unwrap().to_string();

    let paged_uri = format!("/api/v1/stickers?cursor={cursor}");
    let (status, _, body) = send(&app, authed("GET", &paged_uri, &token)).await;
    assert_eq!(status, StatusCode::OK);
    let page_two = json_body(&body);
    assert_eq!(page_two["items"].as_array().unwrap().len(), 1);
    assert_eq!(page_two["items"][0]["id"], STICKER_TWO);
    assert!(page_two["next_cursor"].is_null());

    let (status, _, body) = send(
        &app,
        authed("GET", "/api/v1/stickers?category=character", &token),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(json_body(&body)["total"], 1);

    let (status, _, body) = send(&app, authed("GET", "/api/v1/stickers/categories", &token)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        json_body(&body),
        json!({"categories": [
            {"category": "character", "count": 1},
            {"category": "reaction", "count": 1}
        ]})
    );

    let detail_uri = format!("/api/v1/stickers/{STICKER_ONE}");
    let (status, _, body) = send(&app, authed("GET", &detail_uri, &token)).await;
    assert_eq!(status, StatusCode::OK);
    let detail = json_body(&body);
    assert_eq!(detail["prompt"], "compiled reaction prompt");
    assert_eq!(detail["preview_preset"], "telegram");
    assert!(detail["files"]["telegram"].get("path").is_none());

    let file_uri = format!("/api/v1/stickers/{STICKER_ONE}/file");
    let (status, headers, body) = send(&app, authed("GET", &file_uri, &token)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, TELEGRAM_BYTES);
    assert_eq!(headers.get(header::CONTENT_TYPE).unwrap(), "image/png");
    assert_eq!(
        headers.get(header::CACHE_CONTROL).unwrap(),
        "private, max-age=31536000, immutable"
    );
    let etag = format!("\"{}\"", sha256_hex(TELEGRAM_BYTES));
    assert_eq!(headers.get(header::ETAG).unwrap(), etag.as_str());

    let conditional = Request::builder()
        .method("GET")
        .uri(&file_uri)
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .header(header::IF_NONE_MATCH, &etag)
        .body(Body::empty())
        .unwrap();
    let (status, headers, body) = send(&app, conditional).await;
    assert_eq!(status, StatusCode::NOT_MODIFIED);
    assert!(body.is_empty());
    assert_eq!(headers.get(header::ETAG).unwrap(), etag.as_str());

    let whatsapp_uri = format!("/api/v1/stickers/{STICKER_ONE}/file?preset=whatsapp");
    let (status, headers, body) = send(&app, authed("GET", &whatsapp_uri, &token)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, WHATSAPP_BYTES);
    assert_eq!(headers.get(header::CONTENT_TYPE).unwrap(), "image/webp");

    let unknown_preset_uri = format!("/api/v1/stickers/{STICKER_ONE}/file?preset=unknown");
    let (status, _, body) = send(&app, authed("GET", &unknown_preset_uri, &token)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(json_body(&body)["error"], "unknown_preset");

    let unknown_id_uri = "/api/v1/stickers/stk_ffffffffffffffff";
    let (status, _, body) = send(&app, authed("GET", unknown_id_uri, &token)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(json_body(&body)["error"], "sticker_not_found");

    let (status, _, body) = send(&app, authed("POST", "/api/v1/stickers/on-demand", &token)).await;
    assert_eq!(status, StatusCode::NOT_IMPLEMENTED);
    assert_eq!(json_body(&body)["error"], "on_demand_not_implemented");
}

#[tokio::test]
async fn test_sticker_catalog_disabled_returns_503() {
    let (app, pool) = common::setup_test_app().await;
    let (token, _user_id) = common::create_test_user_and_session(&app, &pool).await;

    let routes = [
        ("GET", "/api/v1/stickers".to_string()),
        ("GET", "/api/v1/stickers/categories".to_string()),
        ("GET", format!("/api/v1/stickers/{STICKER_ONE}")),
        ("GET", format!("/api/v1/stickers/{STICKER_ONE}/file")),
        ("POST", "/api/v1/stickers/on-demand".to_string()),
    ];
    for (method, uri) in routes {
        let (status, _, body) = send(&app, authed(method, &uri, &token)).await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{method} {uri}");
        assert_eq!(json_body(&body)["error"], "stickers_disabled");
    }
}

#[tokio::test]
async fn test_sticker_catalog_missing_manifest_is_empty_without_crashing() {
    let missing = tempfile::tempdir().unwrap();
    let (app, _pool, token) = setup_enabled_app(missing.path().join("absent"), 100).await;

    let (status, _, body) = send(&app, authed("GET", "/api/v1/stickers", &token)).await;
    assert_eq!(status, StatusCode::OK);
    let page = json_body(&body);
    assert_eq!(page["items"], json!([]));
    assert_eq!(page["total"], 0);

    let (status, _, body) = send(&app, authed("GET", "/api/v1/stickers/categories", &token)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(json_body(&body), json!({"categories": []}));
}
