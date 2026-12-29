use atoll_stickers::{router, StickerCatalog, StickerSettings};
use axum::body::Body;
use axum::extract::Request;
use axum::http::header::{
    AUTHORIZATION, CACHE_CONTROL, CONTENT_LENGTH, CONTENT_TYPE, ETAG, IF_NONE_MATCH,
};
use axum::http::{HeaderMap, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use tempfile::TempDir;
use tower::ServiceExt;

const TEST_AUTH: &str = "Bearer test-token";

async fn test_auth(request: Request, next: Next) -> Response {
    if request
        .headers()
        .get(AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        == Some(TEST_AUTH)
    {
        next.run(request).await
    } else {
        (StatusCode::UNAUTHORIZED, "authentication required").into_response()
    }
}

fn build_app(catalog: StickerCatalog) -> Router {
    Router::new()
        .nest("/api/v1/stickers", router(catalog))
        .layer(middleware::from_fn(test_auth))
}

fn settings(root: &Path) -> StickerSettings {
    StickerSettings::new(root).with_default_preset("atoll")
}

fn sha256_hex(data: &[u8]) -> String {
    hex::encode(Sha256::digest(data))
}

struct Bundle {
    root: PathBuf,
    _dir: TempDir,
    stickers: Vec<Value>,
}

impl Bundle {
    fn new() -> Self {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path().join("bundle");
        fs::create_dir_all(root.join("files")).expect("bundle files dir");
        Self {
            root,
            _dir: dir,
            stickers: Vec::new(),
        }
    }

    fn add_sticker(
        &mut self,
        id: &str,
        category: &str,
        prompt: Option<&str>,
        tags: &[&str],
        files: &[(&str, &str, &str, &[u8])],
    ) -> usize {
        let mut files_json = serde_json::Map::new();
        for (preset, extension, content_type, bytes) in files {
            let relative = format!("files/{id}/{preset}.{extension}");
            let target = self.root.join(&relative);
            fs::create_dir_all(target.parent().expect("file parent")).expect("mkdir");
            fs::write(&target, bytes).expect("write file");
            files_json.insert(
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
        let prompt_hash = sha256_hex(format!("prompt:{}", prompt.unwrap_or("")).as_bytes());
        let sticker = json!({
            "id": id,
            "category": category,
            "tags": tags,
            "style_version": "1",
            "seed": 42,
            "prompt_hash": prompt_hash,
            "prompt": prompt,
            "alpha_verified": true,
            "review_status": "approved",
            "created_at": "2026-01-01T00:00:00Z",
            "files": files_json,
        });
        self.stickers.push(sticker);
        self.stickers.len() - 1
    }

    fn manifest(&self) -> Value {
        json!({
            "schema_version": 1,
            "bundle_id": "bnd_test",
            "generated_at": "2026-01-01T00:00:00Z",
            "forge_version": "0.1.0",
            "model": {"id": "flux2-klein-4b", "license": "Apache-2.0"},
            "stickers": self.stickers,
        })
    }

    fn write(&self) {
        let manifest = self.manifest();
        fs::write(
            self.root.join("manifest.json"),
            serde_json::to_vec_pretty(&manifest).unwrap(),
        )
        .expect("write manifest");
    }
}

fn request(method: Method, uri: &str) -> axum::http::Request<Body> {
    axum::http::Request::builder()
        .method(method)
        .uri(uri)
        .header(AUTHORIZATION, TEST_AUTH)
        .body(Body::empty())
        .expect("request")
}

async fn send(app: &Router, request: Request) -> (StatusCode, HeaderMap, Vec<u8>) {
    let response = app.clone().oneshot(request).await.expect("response");
    let status = response.status();
    let headers = response.headers().clone();
    let bytes = response
        .into_body()
        .collect()
        .await
        .expect("body")
        .to_bytes()
        .to_vec();
    (status, headers, bytes)
}

fn json_body(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes).expect("json body")
}

fn sticker_id(number: u64) -> String {
    format!("stk_{number:016x}")
}

fn valid_bundle_with_one(id: &str) -> (Bundle, Vec<u8>) {
    let mut bundle = Bundle::new();
    let bytes = b"atoll-image-bytes".to_vec();
    bundle.add_sticker(
        id,
        "reaction",
        Some("a happy star"),
        &["reaction", "happy"],
        &[("atoll", "png", "image/png", &bytes)],
    );
    bundle.write();
    (bundle, bytes)
}

#[test]
fn loads_valid_bundle_and_reports_counts() {
    let mut bundle = Bundle::new();
    let id_one = sticker_id(1);
    let id_two = sticker_id(2);
    bundle.add_sticker(
        &id_one,
        "reaction",
        Some("happy sticker"),
        &["reaction"],
        &[("atoll", "png", "image/png", b"one")],
    );
    bundle.add_sticker(
        &id_two,
        "character",
        None,
        &["character"],
        &[("atoll", "png", "image/png", b"two")],
    );
    let pending = bundle.add_sticker(
        &sticker_id(3),
        "object",
        None,
        &["object"],
        &[("atoll", "png", "image/png", b"three")],
    );
    bundle.stickers[pending]["review_status"] = json!("pending");
    let rejected = bundle.add_sticker(
        &sticker_id(4),
        "object",
        None,
        &["object"],
        &[("atoll", "png", "image/png", b"four")],
    );
    bundle.stickers[rejected]["review_status"] = json!("rejected");
    let no_alpha = bundle.add_sticker(
        &sticker_id(5),
        "object",
        None,
        &["object"],
        &[("atoll", "png", "image/png", b"five")],
    );
    bundle.stickers[no_alpha]["alpha_verified"] = json!(false);
    bundle.write();

    let catalog = StickerCatalog::load(settings(&bundle.root));
    let report = catalog.report();
    assert_eq!(report.loaded, 2);
    assert_eq!(report.skipped, 3);
    assert_eq!(report.bundle_id.as_deref(), Some("bnd_test"));
    assert_eq!(report.warnings.len(), 3);
    assert!(report
        .warnings
        .iter()
        .all(|warning| !warning.contains(bundle.root.to_str().unwrap())));
    assert_eq!(catalog.report().loaded, 2);
}

#[test]
fn missing_invalid_and_wrong_version_manifests_yield_empty_catalog() {
    let missing_dir = tempfile::tempdir().unwrap();
    let missing = StickerCatalog::load(settings(missing_dir.path()));
    assert_eq!(missing.report().loaded, 0);
    assert!(!missing.report().warnings.is_empty());

    let bundle = Bundle::new();
    fs::write(bundle.root.join("manifest.json"), "{not json").unwrap();
    let invalid = StickerCatalog::load(settings(&bundle.root));
    assert_eq!(invalid.report().loaded, 0);
    assert!(!invalid.report().warnings.is_empty());

    let manifest_dir = tempfile::tempdir().unwrap();
    fs::write(
        manifest_dir.path().join("manifest.json"),
        serde_json::to_vec(&json!({
            "schema_version": 2,
            "bundle_id": "bnd_bad",
            "generated_at": "2026-01-01T00:00:00Z",
            "forge_version": "0.1.0",
            "model": {"id": "m", "license": "Apache-2.0"},
            "stickers": []
        }))
        .unwrap(),
    )
    .unwrap();
    let wrong_version = StickerCatalog::load(settings(manifest_dir.path()));
    assert_eq!(wrong_version.report().loaded, 0);
    assert!(!wrong_version.report().warnings.is_empty());
}

#[tokio::test]
async fn missing_manifest_serves_empty_catalog_without_crashing() {
    let dir = tempfile::tempdir().unwrap();
    let app = build_app(StickerCatalog::load(settings(dir.path())));
    let (status, _, body) = send(&app, request(Method::GET, "/api/v1/stickers")).await;
    assert_eq!(status, StatusCode::OK);
    let json = json_body(&body);
    assert_eq!(json["items"], json!([]));
    assert_eq!(json["total"], json!(0));
    assert!(json["next_cursor"].is_null());
}

#[test]
fn skips_bad_checksums_missing_files_traversal_absolute_paths_and_duplicates() {
    let mut bundle = Bundle::new();
    let good_id = sticker_id(1);
    bundle.add_sticker(
        &good_id,
        "reaction",
        None,
        &["reaction"],
        &[("atoll", "png", "image/png", b"good")],
    );

    let bad_checksum_id = sticker_id(2);
    bundle.add_sticker(
        &bad_checksum_id,
        "reaction",
        None,
        &["reaction"],
        &[("atoll", "png", "image/png", b"expected")],
    );
    fs::write(
        bundle
            .root
            .join(format!("files/{bad_checksum_id}/atoll.png")),
        b"tampered",
    )
    .unwrap();

    let missing_id = sticker_id(3);
    bundle.add_sticker(
        &missing_id,
        "reaction",
        None,
        &["reaction"],
        &[("atoll", "png", "image/png", b"missing")],
    );
    fs::remove_file(bundle.root.join(format!("files/{missing_id}/atoll.png"))).unwrap();

    let traversal_id = sticker_id(4);
    let traversal_index = bundle.add_sticker(
        &traversal_id,
        "reaction",
        None,
        &["reaction"],
        &[("atoll", "png", "image/png", b"traversal")],
    );
    bundle.stickers[traversal_index]["files"]["atoll"]["path"] = json!("files/../escape/atoll.png");

    let absolute_id = sticker_id(5);
    let absolute_index = bundle.add_sticker(
        &absolute_id,
        "reaction",
        None,
        &["reaction"],
        &[("atoll", "png", "image/png", b"absolute")],
    );
    let secret_path = bundle._dir.path().join("absolute.png");
    fs::write(&secret_path, b"absolute").unwrap();
    bundle.stickers[absolute_index]["files"]["atoll"]["path"] =
        json!(secret_path.to_str().unwrap());

    let wrong_preset_path_id = sticker_id(6);
    let wrong_preset_index = bundle.add_sticker(
        &wrong_preset_path_id,
        "reaction",
        None,
        &["reaction"],
        &[("atoll", "png", "image/png", b"wrong-path")],
    );
    bundle.stickers[wrong_preset_index]["files"]["atoll"]["path"] =
        json!(format!("files/{wrong_preset_path_id}/other.png"));

    let duplicate_index = bundle.add_sticker(
        &good_id,
        "character",
        None,
        &["character"],
        &[("atoll", "png", "image/png", b"good")],
    );
    assert_eq!(duplicate_index, 6);

    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let symlink_id = sticker_id(7);
        let symlink_index = bundle.add_sticker(
            &symlink_id,
            "reaction",
            None,
            &["reaction"],
            &[("atoll", "png", "image/png", b"outside-content")],
        );
        let outside = bundle._dir.path().join("outside.png");
        fs::write(&outside, b"outside-content").unwrap();
        let link_path = bundle.root.join(format!("files/{symlink_id}/atoll.png"));
        fs::remove_file(&link_path).unwrap();
        symlink(&outside, &link_path).unwrap();
        assert_eq!(symlink_index, 7);
    }

    bundle.write();
    let catalog = StickerCatalog::load(settings(&bundle.root));
    assert_eq!(catalog.report().loaded, 1);
    assert_eq!(catalog.report().bundle_id.as_deref(), Some("bnd_test"));
    assert!(catalog.report().warnings.len() >= 6);
    let expected_skipped = if cfg!(unix) { 7 } else { 6 };
    assert_eq!(catalog.report().skipped, expected_skipped);
}

#[test]
fn checksum_verification_can_be_disabled_but_size_is_still_checked() {
    let mut bundle = Bundle::new();
    let id = sticker_id(10);
    bundle.add_sticker(
        &id,
        "reaction",
        None,
        &["reaction"],
        &[("atoll", "png", "image/png", b"abcd")],
    );
    bundle.write();
    fs::write(bundle.root.join(format!("files/{id}/atoll.png")), b"wxyz").unwrap();

    let strict = StickerCatalog::load(settings(&bundle.root));
    assert_eq!(strict.report().loaded, 0);
    assert_eq!(strict.report().skipped, 1);

    let loose = StickerCatalog::load(settings(&bundle.root).with_verify_checksums(false));
    assert_eq!(loose.report().loaded, 1);
    assert_eq!(loose.report().skipped, 0);

    fs::write(
        bundle.root.join(format!("files/{id}/atoll.png")),
        b"longer-than-before",
    )
    .unwrap();
    let size_mismatch = StickerCatalog::load(settings(&bundle.root).with_verify_checksums(false));
    assert_eq!(size_mismatch.report().loaded, 0);
}

#[tokio::test]
async fn authenticated_routes_require_host_auth_middleware() {
    let id = sticker_id(1);
    let (bundle, _) = valid_bundle_with_one(&id);
    let app = build_app(StickerCatalog::load(settings(&bundle.root)));

    let routes = vec![
        (Method::GET, "/api/v1/stickers".to_string()),
        (Method::GET, "/api/v1/stickers/categories".to_string()),
        (Method::GET, format!("/api/v1/stickers/{id}")),
        (Method::GET, format!("/api/v1/stickers/{id}/file")),
        (Method::POST, "/api/v1/stickers/on-demand".to_string()),
    ];
    for (method, path) in routes {
        let request = axum::http::Request::builder()
            .method(method)
            .uri(&path)
            .body(Body::empty())
            .unwrap();
        let (status, _, _) = send(&app, request).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "unauthenticated {path}");
    }

    let (status, _, _) = send(&app, request(Method::GET, "/api/v1/stickers")).await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn catalog_categories_search_pagination_and_limits() {
    let mut bundle = Bundle::new();
    for number in 1..=60u64 {
        let id = sticker_id(number);
        let category = if number % 2 == 0 {
            "character"
        } else {
            "reaction"
        };
        let bytes = format!("image-{number}");
        let tag = if number % 2 == 0 {
            "even-tag"
        } else {
            "odd-tag"
        };
        bundle.add_sticker(
            &id,
            category,
            None,
            &[category, tag],
            &[("atoll", "png", "image/png", bytes.as_bytes())],
        );
    }
    bundle.write();

    let app = build_app(StickerCatalog::load(settings(&bundle.root)));
    let (status, _, body) = send(&app, request(Method::GET, "/api/v1/stickers")).await;
    assert_eq!(status, StatusCode::OK);
    let first = json_body(&body);
    assert_eq!(first["items"].as_array().unwrap().len(), 50);
    assert_eq!(first["total"], 60);
    assert_eq!(first["items"][0]["id"], sticker_id(1));
    let cursor = first["next_cursor"].as_str().unwrap().to_string();
    assert_eq!(cursor, sticker_id(50));

    let uri = format!("/api/v1/stickers?cursor={cursor}");
    let (status, _, body) = send(&app, request(Method::GET, &uri)).await;
    assert_eq!(status, StatusCode::OK);
    let second = json_body(&body);
    assert_eq!(second["items"].as_array().unwrap().len(), 10);
    assert_eq!(second["items"][0]["id"], sticker_id(51));
    assert_eq!(second["items"][9]["id"], sticker_id(60));
    assert!(second["next_cursor"].is_null());

    let (status, _, body) = send(
        &app,
        request(Method::GET, "/api/v1/stickers?category=character"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let filtered = json_body(&body);
    assert_eq!(filtered["total"], 30);
    assert!(filtered["items"]
        .as_array()
        .unwrap()
        .iter()
        .all(|item| item["category"] == "character"));

    let (status, _, body) = send(&app, request(Method::GET, "/api/v1/stickers?q=EVEN-TAG")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(json_body(&body)["total"], 30);

    let (status, _, body) = send(
        &app,
        request(Method::GET, "/api/v1/stickers?q=stk_0000000000000001"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(json_body(&body)["total"], 1);

    let (status, _, body) = send(&app, request(Method::GET, "/api/v1/stickers/categories")).await;
    assert_eq!(status, StatusCode::OK);
    let categories = json_body(&body);
    assert_eq!(
        categories,
        json!({"categories": [
            {"category": "character", "count": 30},
            {"category": "reaction", "count": 30}
        ]})
    );

    for bad_uri in [
        "/api/v1/stickers?limit=0",
        "/api/v1/stickers?cursor=not-a-cursor",
        "/api/v1/stickers?cursor=stk_ffffffffffffffff",
        "/api/v1/stickers?limit=not-a-number",
    ] {
        let (status, _, _) = send(&app, request(Method::GET, bad_uri)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{bad_uri}");
    }

    let capped_catalog = StickerCatalog::load(settings(&bundle.root).with_max_page_size(5));
    let capped_app = build_app(capped_catalog);
    let (status, _, body) = send(
        &capped_app,
        request(Method::GET, "/api/v1/stickers?limit=100"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let capped = json_body(&body);
    assert_eq!(capped["items"].as_array().unwrap().len(), 5);
    assert_eq!(capped["total"], 60);
    assert_eq!(capped["next_cursor"], sticker_id(5));

    let (_, _, body) = send(&capped_app, request(Method::GET, "/api/v1/stickers")).await;
    assert_eq!(json_body(&body)["items"].as_array().unwrap().len(), 5);
}

#[tokio::test]
async fn summaries_hide_prompts_and_paths_while_details_include_prompt() {
    let mut bundle = Bundle::new();
    let id = sticker_id(7);
    let prompt = "A very specific compiled prompt";
    bundle.add_sticker(
        &id,
        "reaction",
        Some(prompt),
        &["reaction", "prompt-hidden"],
        &[("atoll", "png", "image/png", b"atoll-bytes")],
    );
    bundle.write();
    let app = build_app(StickerCatalog::load(settings(&bundle.root)));

    let (status, _, body) = send(&app, request(Method::GET, "/api/v1/stickers")).await;
    assert_eq!(status, StatusCode::OK);
    let list_text = String::from_utf8(body.clone()).unwrap();
    assert!(!list_text.contains(prompt));
    assert!(!list_text.contains("files/"));
    assert!(!list_text.contains(bundle.root.to_str().unwrap()));
    let list = json_body(&body);
    assert_eq!(list["items"][0]["preview_preset"], "atoll");
    assert_eq!(list["items"][0]["preview"]["content_type"], "image/png");
    assert!(list["items"][0].get("prompt").is_none());

    let uri = format!("/api/v1/stickers/{id}");
    let (status, _, body) = send(&app, request(Method::GET, &uri)).await;
    assert_eq!(status, StatusCode::OK);
    let detail = json_body(&body);
    assert_eq!(detail["prompt"], prompt);
    assert_eq!(detail["files"]["atoll"]["content_type"], "image/png");
    assert!(detail["files"]["atoll"].get("path").is_none());
    let detail_text = String::from_utf8(body).unwrap();
    assert!(!detail_text.contains("files/"));
    assert!(!detail_text.contains(bundle.root.to_str().unwrap()));

    let (status, _, body) = send(
        &app,
        request(Method::GET, "/api/v1/stickers/stk_ffffffffffffffff"),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(json_body(&body)["error"], "sticker_not_found");
}

#[tokio::test]
async fn file_delivery_has_headers_etag_304_and_preset_fallback() {
    let mut bundle = Bundle::new();
    let id = sticker_id(1);
    let atoll_bytes = b"atoll-stream-content".to_vec();
    bundle.add_sticker(
        &id,
        "reaction",
        None,
        &["reaction"],
        &[("atoll", "png", "image/png", &atoll_bytes)],
    );
    bundle.write();
    let app = build_app(StickerCatalog::load(settings(&bundle.root)));

    let uri = format!("/api/v1/stickers/{id}/file");
    let (status, headers, body) = send(&app, request(Method::GET, &uri)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, atoll_bytes);
    assert_eq!(headers.get(CONTENT_TYPE).unwrap(), "image/png");
    assert_eq!(
        headers.get(CACHE_CONTROL).unwrap(),
        "private, max-age=31536000, immutable"
    );
    assert_eq!(
        headers.get(CONTENT_LENGTH).unwrap(),
        atoll_bytes.len().to_string().as_str()
    );
    assert_eq!(headers.get("x-content-type-options").unwrap(), "nosniff");
    let expected_etag = format!("\"{}\"", sha256_hex(&atoll_bytes));
    assert_eq!(headers.get(ETAG).unwrap(), expected_etag.as_str());

    let conditional = axum::http::Request::builder()
        .method(Method::GET)
        .uri(&uri)
        .header(AUTHORIZATION, TEST_AUTH)
        .header(IF_NONE_MATCH, &expected_etag)
        .body(Body::empty())
        .unwrap();
    let (status, headers, body) = send(&app, conditional).await;
    assert_eq!(status, StatusCode::NOT_MODIFIED);
    assert!(body.is_empty());
    assert_eq!(headers.get(ETAG).unwrap(), expected_etag.as_str());

    let weak = format!("W/{expected_etag}");
    let conditional = axum::http::Request::builder()
        .method(Method::GET)
        .uri(&uri)
        .header(AUTHORIZATION, TEST_AUTH)
        .header(IF_NONE_MATCH, weak)
        .body(Body::empty())
        .unwrap();
    let (status, _, body) = send(&app, conditional).await;
    assert_eq!(status, StatusCode::NOT_MODIFIED);
    assert!(body.is_empty());

    let conditional = axum::http::Request::builder()
        .method(Method::GET)
        .uri(&uri)
        .header(AUTHORIZATION, TEST_AUTH)
        .header(IF_NONE_MATCH, "\"different\"")
        .body(Body::empty())
        .unwrap();
    let (status, _, body) = send(&app, conditional).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, atoll_bytes);

    let atoll_uri = format!("/api/v1/stickers/{id}/file?preset=atoll");
    let (status, headers, body) = send(&app, request(Method::GET, &atoll_uri)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, atoll_bytes);
    assert_eq!(headers.get(CONTENT_TYPE).unwrap(), "image/png");

    for bad_preset in ["unknown", "..%2Fatoll.png", ""] {
        let bad_uri = format!("/api/v1/stickers/{id}/file?preset={bad_preset}");
        let (status, _, body) = send(&app, request(Method::GET, &bad_uri)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{bad_uri}");
        assert_eq!(json_body(&body)["error"], "unknown_preset");
    }

    // A configured default preset that is absent from the bundle falls back to
    // the first available preset.
    let fallback_app = build_app(StickerCatalog::load(
        settings(&bundle.root).with_default_preset("missing"),
    ));
    let (status, headers, body) = send(&fallback_app, request(Method::GET, &uri)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, atoll_bytes);
    assert_eq!(headers.get(CONTENT_TYPE).unwrap(), "image/png");
    let (_, _, body) = send(
        &fallback_app,
        request(Method::GET, &format!("/api/v1/stickers/{id}")),
    )
    .await;
    assert_eq!(json_body(&body)["preview_preset"], "atoll");

    let missing_uri = format!("/api/v1/stickers/{id}/file?preset=other");
    let (status, _, body) = send(&app, request(Method::GET, &missing_uri)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(!String::from_utf8_lossy(&body).contains(bundle.root.to_str().unwrap()));

    fs::remove_file(bundle.root.join(format!("files/{id}/atoll.png"))).unwrap();
    let (status, _, body) = send(&app, request(Method::GET, &uri)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let text = String::from_utf8_lossy(&body);
    assert_eq!(json_body(&body)["error"], "sticker_file_unavailable");
    assert!(!text.contains(bundle.root.to_str().unwrap()));
}

#[tokio::test]
async fn on_demand_is_an_authenticated_501_stub() {
    let id = sticker_id(1);
    let (bundle, _) = valid_bundle_with_one(&id);
    let catalog = StickerCatalog::load(settings(&bundle.root).with_on_demand_enabled(true));
    let app = build_app(catalog);

    let unauthenticated = axum::http::Request::builder()
        .method(Method::POST)
        .uri("/api/v1/stickers/on-demand")
        .body(Body::empty())
        .unwrap();
    let (status, _, _) = send(&app, unauthenticated).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    let (status, _, body) = send(&app, request(Method::POST, "/api/v1/stickers/on-demand")).await;
    assert_eq!(status, StatusCode::NOT_IMPLEMENTED);
    let json = json_body(&body);
    assert_eq!(json["error"], "on_demand_not_implemented");
    assert!(json["message"].as_str().unwrap().contains("reserved"));
}

#[tokio::test]
async fn disabled_catalog_returns_503_for_every_route() {
    let id = sticker_id(1);
    let (bundle, _) = valid_bundle_with_one(&id);
    let catalog = StickerCatalog::load(settings(&bundle.root).with_enabled(false));
    assert!(!catalog.is_enabled());
    let app = build_app(catalog);

    let detail = format!("/api/v1/stickers/{id}");
    let file = format!("/api/v1/stickers/{id}/file");
    for (method, path) in [
        (Method::GET, "/api/v1/stickers".to_string()),
        (Method::GET, "/api/v1/stickers/categories".to_string()),
        (Method::GET, detail),
        (Method::GET, file),
        (Method::POST, "/api/v1/stickers/on-demand".to_string()),
    ] {
        let (status, _, body) = send(&app, request(method, &path)).await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{path}");
        assert_eq!(json_body(&body)["error"], "stickers_disabled");
    }
}

#[cfg(feature = "utoipa")]
#[test]
fn openapi_document_includes_sticker_paths_and_schemas() {
    use utoipa::OpenApi;
    let document = serde_json::to_value(atoll_stickers::openapi::StickerApi::openapi()).unwrap();
    let paths = document["paths"].as_object().unwrap();
    for path in [
        "/api/v1/stickers",
        "/api/v1/stickers/categories",
        "/api/v1/stickers/{id}",
        "/api/v1/stickers/{id}/file",
        "/api/v1/stickers/on-demand",
    ] {
        assert!(paths.contains_key(path), "missing path {path}");
    }
    let schemas = document["components"]["schemas"].as_object().unwrap();
    for schema in [
        "StickerSummary",
        "StickerDetail",
        "StickerPage",
        "ErrorResponse",
        "PublicFile",
    ] {
        assert!(schemas.contains_key(schema), "missing schema {schema}");
    }
    assert_eq!(
        document["components"]["securitySchemes"]["bearer_auth"]["scheme"],
        "bearer"
    );
    for (path, method) in [
        ("/api/v1/stickers", "get"),
        ("/api/v1/stickers/categories", "get"),
        ("/api/v1/stickers/{id}", "get"),
        ("/api/v1/stickers/{id}/file", "get"),
        ("/api/v1/stickers/on-demand", "post"),
    ] {
        let security = document["paths"][path][method]["security"]
            .as_array()
            .unwrap_or_else(|| panic!("missing security for {method} {path}"));
        assert!(
            security
                .iter()
                .any(|entry| entry.get("bearer_auth").is_some()),
            "missing bearer_auth for {method} {path}"
        );
    }
}
