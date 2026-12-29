use axum::{
    body::Body,
    http::{header, Method, Request, Response, StatusCode},
};
use std::{
    convert::Infallible,
    future::Future,
    pin::Pin,
    task::{Context, Poll},
};
use tower::ServiceExt;
use tower::Service;
use tower_http::services::{ServeDir, ServeFile};

const IMMUTABLE_ASSET_CACHE: &str = "public, max-age=31536000, immutable";

/// Serves the compiled SPA.
///
/// Static asset paths must never fall back to `index.html`: otherwise a stale
/// chunk request after a deploy receives `200 text/html` and fails with a
/// confusing MIME error instead of a clear 404. Cache-Control is authoritative
/// here so CDNs and browsers agree on which files are immutable and which must
/// be revalidated after a deploy.
#[derive(Clone)]
pub struct SpaService {
    dir: ServeDir,
    index: ServeFile,
}

pub fn build_spa_service(dir: &str) -> SpaService {
    let index_path = format!("{}/index.html", dir);
    SpaService {
        dir: ServeDir::new(dir),
        index: ServeFile::new(index_path),
    }
}

impl Service<Request<Body>> for SpaService {
    type Response = Response<Body>;
    type Error = Infallible;
    type Future = Pin<Box<dyn Future<Output = Result<Self::Response, Self::Error>> + Send>>;

    fn poll_ready(&mut self, _cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        Poll::Ready(Ok(()))
    }

    fn call(&mut self, req: Request<Body>) -> Self::Future {
        let dir = self.dir.clone();
        let index = self.index.clone();
        Box::pin(async move {
            let path = req.uri().path().to_string();
            let method = req.method().clone();
            let static_file = is_static_file_path(&path);

            let mut resp = match dir.oneshot(req).await {
                Ok(resp) if resp.status() != StatusCode::NOT_FOUND => resp.map(Body::new),
                Ok(_) if static_file => return Ok(not_found(method)),
                Ok(_) => match index
                    .oneshot(
                        Request::builder()
                            .method(method)
                            .uri("/")
                            .body(Body::empty())
                            .expect("valid index fallback request"),
                    )
                    .await
                {
                    Ok(resp) => resp.map(Body::new),
                    Err(never) => match never {},
                },
                Err(never) => match never {},
            };

            let cache_control = if resp.status() == StatusCode::NOT_FOUND {
                "no-store"
            } else {
                cache_control_for_path(&path)
            };
            resp.headers_mut().insert(
                header::CACHE_CONTROL,
                header::HeaderValue::from_static(cache_control),
            );
            Ok(resp)
        })
    }
}

fn not_found(method: Method) -> Response<Body> {
    let body = if method == Method::HEAD {
        Body::empty()
    } else {
        Body::from("Not Found")
    };
    Response::builder()
        .status(StatusCode::NOT_FOUND)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .body(body)
        .expect("valid not-found response")
}

/// Asset-like paths must return a real 404 when missing instead of the SPA
/// shell. This covers `/assets/*`, sticker assets, `.well-known` files, and
/// root-level files such as `sw.js`, `favicon.ico`, or `licenses.html`.
fn is_static_file_path(path: &str) -> bool {
    if path.starts_with("/assets/")
        || path.starts_with("/stickers/")
        || path.starts_with("/.well-known/")
    {
        return true;
    }
    path.rsplit('/')
        .next()
        .is_some_and(|name| name.contains('.'))
}

fn cache_control_for_path(path: &str) -> &'static str {
    if path.starts_with("/assets/") {
        let name = path.rsplit('/').next().unwrap_or_default();
        if is_hashed_asset_name(name) {
            return IMMUTABLE_ASSET_CACHE;
        }
    }
    "no-cache"
}

fn is_hashed_asset_name(name: &str) -> bool {
    let Some((stem, ext)) = name.rsplit_once('.') else {
        return false;
    };
    if ext != "js" && ext != "css" {
        return false;
    }
    let Some((_, hash)) = stem.rsplit_once('-') else {
        return false;
    };
    hash.len() == 8 && hash.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hashed_bundles_are_immutable_but_manifest_and_public_assets_are_not() {
        assert_eq!(
            cache_control_for_path("/assets/js/auth-client-FOJCWTNR.js"),
            IMMUTABLE_ASSET_CACHE
        );
        assert_eq!(
            cache_control_for_path("/assets/css/ui-text-2TZSDJGT.css"),
            IMMUTABLE_ASSET_CACHE
        );
        assert_eq!(cache_control_for_path("/assets/js/manifest.js"), "no-cache");
        assert_eq!(cache_control_for_path("/assets/css/tokens.css"), "no-cache");
        assert_eq!(cache_control_for_path("/assets/sqlite-worker.js"), "no-cache");
        assert_eq!(cache_control_for_path("/assets/onboarding/remembered-server.png"), "no-cache");
        assert_eq!(cache_control_for_path("/sw.js"), "no-cache");
        assert_eq!(cache_control_for_path("/recover/"), "no-cache");
    }

    #[test]
    fn static_file_paths_never_use_spa_fallback() {
        assert!(is_static_file_path("/assets/js/missing-ABCDEFGH.js"));
        assert!(is_static_file_path("/assets/"));
        assert!(is_static_file_path("/sw.js"));
        assert!(is_static_file_path("/favicon.ico"));
        assert!(is_static_file_path("/.well-known/acme-challenge/token"));
        assert!(!is_static_file_path("/app/"));
        assert!(!is_static_file_path("/recover/"));
        assert!(!is_static_file_path("/rooms/abc123"));
    }
}
