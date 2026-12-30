use crate::auth::AuthUser;
use crate::bot::acks::{self, AckView, RegisterAckRequest};
use crate::bot::auth::BotAuth;
use crate::bot::ledger::{self, AppendLedgerRequest, LedgerEntryView};
use crate::bot::proxy::{
    self, LlmCompleteRequest, LlmCompleteResponse, ProxyRequest, ProxyResponse,
};
use crate::bot::settings;
use crate::bot::state::{
    self, parse_scope_segments, PutStateRequest, StateMigrationRequest, StateRecordView,
    StateTransactionRequest,
};
use crate::bot::surfaces::{
    self, PublishSurfaceStateRequest, RoomSurfaceView, SurfaceStateResponse,
};
use crate::bot::timers::{self, CreateTimerRequest, TimerView};
use crate::bot::util::require_room_member;
use crate::error::{ApiError, ErrorResponse};
use crate::AppState;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use utoipa::{IntoParams, ToSchema};

// ---------------- Bot settings (runtime) ----------------

#[derive(Debug, Deserialize, IntoParams)]
pub struct BotSettingQuery {
    pub scope_kind: Option<String>,
    pub scope_id: Option<String>,
}

#[utoipa::path(
    get,
    path = "/api/v1/bots/me/settings",
    tag = "Bot API",
    params(BotSettingQuery),
    responses(
        (status = 200, description = "Bot-encrypted settings"),
        (status = 401, description = "Unauthorized", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn bot_list_settings(
    State(state): State<AppState>,
    auth: BotAuth,
    Query(query): Query<BotSettingQuery>,
) -> Result<Json<Value>, ApiError> {
    let items = settings::list_bot_settings(
        &state,
        &auth.bot_id,
        query.scope_kind.as_deref(),
        query.scope_id.as_deref(),
    )
    .await?;
    Ok(Json(json!({ "settings": items })))
}

#[utoipa::path(
    get,
    path = "/api/v1/bots/me/settings/{key}",
    tag = "Bot API",
    params(
        ("key" = String, Path, description = "Setting key"),
        BotSettingQuery
    ),
    responses(
        (status = 200, description = "Bot-encrypted setting"),
        (status = 404, description = "Not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn bot_get_setting(
    State(state): State<AppState>,
    auth: BotAuth,
    Path(key): Path<String>,
    Query(query): Query<BotSettingQuery>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        settings::get_bot_setting(
            &state,
            &auth.bot_id,
            &key,
            query.scope_kind.as_deref(),
            query.scope_id.as_deref(),
        )
        .await?,
    ))
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct BotWriteSettingRequest {
    pub scope_kind: String,
    pub scope_id: Option<String>,
    pub value_encrypted_bot: String,
    pub value_encrypted_client: Option<String>,
}

#[utoipa::path(
    put,
    path = "/api/v1/bots/me/settings/{key}",
    tag = "Bot API",
    params(("key" = String, Path, description = "Setting key")),
    request_body = BotWriteSettingRequest,
    responses(
        (status = 200, description = "Setting updated"),
        (status = 400, description = "Invalid request", body = ErrorResponse),
        (status = 403, description = "Scope unauthorized", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn bot_write_setting(
    State(state): State<AppState>,
    auth: BotAuth,
    Path(key): Path<String>,
    Json(req): Json<BotWriteSettingRequest>,
) -> Result<Json<Value>, ApiError> {
    let scope_id = req.scope_id.unwrap_or_default();
    Ok(Json(
        settings::runtime_write_setting(
            &state,
            &auth.bot_id,
            &key,
            &req.scope_kind,
            &scope_id,
            req.value_encrypted_bot,
            req.value_encrypted_client,
        )
        .await?,
    ))
}

// ---------------- State store ----------------

#[derive(Debug, Deserialize, IntoParams)]
pub struct StateListQuery {
    pub prefix: Option<String>,
    pub limit: Option<i64>,
}

#[utoipa::path(
    get,
    path = "/api/v1/bots/me/state/{*rest}",
    tag = "Bot State",
    params(
        ("rest" = String, Path, description = "State path: {scope}/{namespace}[/{key}]"),
        StateListQuery
    ),
    responses(
        (status = 200, description = "State record or list"),
        (status = 403, description = "Missing capability", body = ErrorResponse),
        (status = 404, description = "Not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn state_get(
    State(state): State<AppState>,
    auth: BotAuth,
    Path(rest): Path<String>,
    Query(query): Query<StateListQuery>,
) -> Result<Json<Value>, ApiError> {
    let segments: Vec<String> = rest
        .split('/')
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    let (scope, consumed) = parse_scope_segments(&segments)?;
    if segments.len() <= consumed {
        return Err(ApiError::BadRequest("missing_namespace".to_string()));
    }
    state::authorize_state_access(&state.pool, &auth.bot_id, &scope, "manage_state").await?;
    let namespace = &segments[consumed];
    if segments.len() == consumed + 1 {
        let items = state::list_state(
            &state.pool,
            &auth.bot_id,
            &scope,
            namespace,
            query.prefix.as_deref(),
            query.limit.unwrap_or(100),
        )
        .await?;
        Ok(Json(json!({ "records": items })))
    } else {
        let key = segments[consumed + 1..].join("/");
        let record = state::get_state(&state.pool, &auth.bot_id, &scope, namespace, &key).await?;
        Ok(Json(json!(record)))
    }
}

#[utoipa::path(
    put,
    path = "/api/v1/bots/me/state/{*rest}",
    tag = "Bot State",
    params(("rest" = String, Path, description = "State path: {scope}/{namespace}/{key}")),
    request_body = PutStateRequest,
    responses(
        (status = 200, description = "State written", body = StateRecordView),
        (status = 409, description = "CAS conflict", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn state_put(
    State(state): State<AppState>,
    auth: BotAuth,
    Path(rest): Path<String>,
    Json(req): Json<PutStateRequest>,
) -> Result<Json<StateRecordView>, ApiError> {
    let segments: Vec<String> = rest
        .split('/')
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    let (scope, consumed) = parse_scope_segments(&segments)?;
    if segments.len() < consumed + 2 {
        return Err(ApiError::BadRequest("invalid_state_path".to_string()));
    }
    state::authorize_state_access(&state.pool, &auth.bot_id, &scope, "manage_state").await?;
    let namespace = &segments[consumed];
    let key = segments[consumed + 1..].join("/");
    Ok(Json(
        state::put_state(&state, &auth.bot_id, &scope, namespace, &key, req).await?,
    ))
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct StateDeleteQuery {
    pub if_version: Option<i64>,
}

#[utoipa::path(
    delete,
    path = "/api/v1/bots/me/state/{*rest}",
    tag = "Bot State",
    params(
        ("rest" = String, Path, description = "State path: {scope}/{namespace}/{key}"),
        StateDeleteQuery
    ),
    responses(
        (status = 204, description = "State deleted"),
        (status = 409, description = "CAS conflict", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn state_delete(
    State(state): State<AppState>,
    auth: BotAuth,
    Path(rest): Path<String>,
    Query(query): Query<StateDeleteQuery>,
) -> Result<StatusCode, ApiError> {
    let segments: Vec<String> = rest
        .split('/')
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    let (scope, consumed) = parse_scope_segments(&segments)?;
    if segments.len() < consumed + 2 {
        return Err(ApiError::BadRequest("invalid_state_path".to_string()));
    }
    state::authorize_state_access(&state.pool, &auth.bot_id, &scope, "manage_state").await?;
    let namespace = &segments[consumed];
    let key = segments[consumed + 1..].join("/");
    state::delete_state(&state, &auth.bot_id, &scope, namespace, &key, query.if_version).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    post,
    path = "/api/v1/bots/me/state/transaction",
    tag = "Bot State",
    request_body = StateTransactionRequest,
    responses(
        (status = 200, description = "Transaction committed"),
        (status = 409, description = "CAS conflict (no partial write)", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn state_transaction(
    State(state): State<AppState>,
    auth: BotAuth,
    Json(req): Json<StateTransactionRequest>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(state::state_transaction(&state, &auth.bot_id, req).await?))
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct ActivateStateRequest {
    pub namespace: String,
    pub key: String,
    pub value_ciphertext: String,
}

#[utoipa::path(
    post,
    path = "/api/v1/bots/me/state/activate",
    tag = "Bot State",
    request_body = ActivateStateRequest,
    responses(
        (status = 200, description = "Initial state written", body = StateRecordView),
        (status = 403, description = "Forbidden", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn state_activate_put(
    State(state): State<AppState>,
    auth: BotAuth,
    Json(req): Json<ActivateStateRequest>,
) -> Result<Json<StateRecordView>, ApiError> {
    let scope = crate::bot::state::ParsedScope { kind: "bot".to_string(), key: String::new() };
    let view = crate::bot::state::put_state(
        &state,
        &auth.bot_id,
        &scope,
        &req.namespace,
        &req.key,
        crate::bot::state::PutStateRequest {
            value_ciphertext: req.value_ciphertext,
            if_version: None,
            if_match: None,
            ttl_seconds: None,
        },
    )
    .await?;
    Ok(Json(view))
}

#[utoipa::path(
    get,
    path = "/api/v1/bots/me/state/partitions/{namespace}",
    tag = "Bot State",
    params(("namespace" = String, Path, description = "State namespace")),
    responses(
        (status = 200, description = "Stored state partitions for namespace"),
        (status = 403, description = "Missing manage_state capability", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn state_partitions(
    State(state): State<AppState>,
    auth: BotAuth,
    Path(namespace): Path<String>,
) -> Result<Json<Value>, ApiError> {
    state::authorize_state_access(
        &state.pool,
        &auth.bot_id,
        &state::ParsedScope { kind: "bot".to_string(), key: String::new() },
        "manage_state",
    )
    .await?;
    let partitions = state::list_state_partitions(&state.pool, &auth.bot_id, &namespace).await?;
    Ok(Json(json!({ "partitions": partitions })))
}

#[utoipa::path(
    post,
    path = "/api/v1/bots/me/state/migrate",
    tag = "Bot State",
    request_body = StateMigrationRequest,
    responses(
        (status = 200, description = "Migration completed"),
        (status = 409, description = "Version mismatch", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn state_migrate(
    State(state): State<AppState>,
    auth: BotAuth,
    Json(req): Json<StateMigrationRequest>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(state::state_migrate(&state, &auth.bot_id, req).await?))
}

// ---------------- Timers ----------------

#[utoipa::path(
    post,
    path = "/api/v1/bots/me/timers",
    tag = "Bot Timers",
    request_body = CreateTimerRequest,
    responses(
        (status = 201, description = "Timer created", body = TimerView),
        (status = 400, description = "Invalid schedule", body = ErrorResponse),
        (status = 403, description = "Missing capability", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn create_timer(
    State(state): State<AppState>,
    auth: BotAuth,
    Json(req): Json<CreateTimerRequest>,
) -> Result<(StatusCode, Json<TimerView>), ApiError> {
    let view = timers::create_timer(&state, &auth.bot_id, req).await?;
    Ok((StatusCode::CREATED, Json(view)))
}

#[utoipa::path(
    get,
    path = "/api/v1/bots/me/timers",
    tag = "Bot Timers",
    responses(
        (status = 200, description = "Bot timers", body = Vec<TimerView>)
    ),
    security(("bearer_auth" = []))
)]
pub async fn list_timers(
    State(state): State<AppState>,
    auth: BotAuth,
) -> Result<Json<Vec<TimerView>>, ApiError> {
    Ok(Json(timers::list_timers(&state.pool, &auth.bot_id).await?))
}

#[utoipa::path(
    delete,
    path = "/api/v1/bots/me/timers/{timer_id}",
    tag = "Bot Timers",
    params(("timer_id" = String, Path, description = "Timer ID")),
    responses(
        (status = 200, description = "Timer cancelled", body = TimerView),
        (status = 404, description = "Not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn cancel_timer(
    State(state): State<AppState>,
    auth: BotAuth,
    Path(timer_id): Path<String>,
) -> Result<Json<TimerView>, ApiError> {
    Ok(Json(timers::cancel_timer(&state, &auth.bot_id, &timer_id).await?))
}

// ---------------- Surfaces ----------------

#[utoipa::path(
    post,
    path = "/api/v1/bots/me/surfaces/{surface_id}/state",
    tag = "Bot Surfaces",
    params(("surface_id" = String, Path, description = "Surface ID")),
    request_body = PublishSurfaceStateRequest,
    responses(
        (status = 200, description = "Surface state published", body = SurfaceStateResponse),
        (status = 409, description = "Stale sequence", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn publish_surface_state(
    State(state): State<AppState>,
    auth: BotAuth,
    Path(surface_id): Path<String>,
    Json(req): Json<PublishSurfaceStateRequest>,
) -> Result<Json<SurfaceStateResponse>, ApiError> {
    Ok(Json(
        surfaces::publish_surface_state(
            &state,
            &auth.bot_id,
            &auth.capsule_id,
            &surface_id,
            req,
        )
        .await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v1/surfaces/{surface_id}/state",
    tag = "Bot Surfaces",
    params(("surface_id" = String, Path, description = "Surface ID")),
    responses(
        (status = 200, description = "Latest surface state", body = SurfaceStateResponse),
        (status = 403, description = "Forbidden", body = ErrorResponse),
        (status = 404, description = "Not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn get_surface_state(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(surface_id): Path<String>,
) -> Result<Json<SurfaceStateResponse>, ApiError> {
    Ok(Json(
        surfaces::get_surface_state_for_user(&state.pool, &state.occupancy, &auth.user_id, &surface_id).await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v1/rooms/{room_id}/surfaces",
    tag = "Bot Surfaces",
    params(("room_id" = String, Path, description = "Room ID")),
    responses(
        (status = 200, description = "Room surfaces", body = Vec<RoomSurfaceView>),
        (status = 403, description = "Forbidden", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn list_room_surfaces(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(room_id): Path<String>,
) -> Result<Json<Vec<RoomSurfaceView>>, ApiError> {
    require_room_member(&state.pool, &room_id, &auth.user_id).await?;
    Ok(Json(surfaces::list_room_surfaces(&state.pool, &room_id).await?))
}

// ---------------- Pending acks ----------------

#[utoipa::path(
    post,
    path = "/api/v1/bots/me/acks",
    tag = "Bot API",
    request_body = RegisterAckRequest,
    responses(
        (status = 201, description = "Ack registered", body = AckView),
        (status = 409, description = "Correlation key already used", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn register_ack(
    State(state): State<AppState>,
    auth: BotAuth,
    Json(req): Json<RegisterAckRequest>,
) -> Result<(StatusCode, Json<AckView>), ApiError> {
    let view = acks::register_ack(&state, &auth.bot_id, req).await?;
    Ok((StatusCode::CREATED, Json(view)))
}

#[utoipa::path(
    get,
    path = "/api/v1/bots/me/acks/{ack_id}",
    tag = "Bot API",
    params(("ack_id" = String, Path, description = "Ack ID")),
    responses(
        (status = 200, description = "Ack status", body = AckView),
        (status = 404, description = "Not found", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn get_ack(
    State(state): State<AppState>,
    auth: BotAuth,
    Path(ack_id): Path<String>,
) -> Result<Json<AckView>, ApiError> {
    Ok(Json(acks::get_ack(&state, &auth.bot_id, &ack_id).await?))
}

#[utoipa::path(
    delete,
    path = "/api/v1/bots/me/acks/{ack_id}",
    tag = "Bot API",
    params(("ack_id" = String, Path, description = "Ack ID")),
    responses(
        (status = 200, description = "Ack cancelled", body = AckView),
        (status = 409, description = "Not pending", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn cancel_ack(
    State(state): State<AppState>,
    auth: BotAuth,
    Path(ack_id): Path<String>,
) -> Result<Json<AckView>, ApiError> {
    Ok(Json(acks::cancel_ack(&state, &auth.bot_id, &ack_id).await?))
}

#[utoipa::path(
    post,
    path = "/api/v1/bots/me/acks/{ack_id}/ack",
    tag = "Bot API",
    params(("ack_id" = String, Path, description = "Ack ID")),
    responses(
        (status = 200, description = "Ack received", body = AckView),
        (status = 409, description = "Not pending", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn receive_ack(
    State(state): State<AppState>,
    auth: BotAuth,
    Path(ack_id): Path<String>,
) -> Result<Json<AckView>, ApiError> {
    Ok(Json(acks::receive_ack(&state, &auth.bot_id, &ack_id).await?))
}

// ---------------- Ledger ----------------

#[utoipa::path(
    post,
    path = "/api/v1/bots/me/ledger/{stream_id}/append",
    tag = "Bot API",
    params(("stream_id" = String, Path, description = "Ledger stream ID")),
    request_body = AppendLedgerRequest,
    responses(
        (status = 201, description = "Ledger entry appended", body = LedgerEntryView),
        (status = 409, description = "Prev hash mismatch", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn append_ledger(
    State(state): State<AppState>,
    auth: BotAuth,
    Path(stream_id): Path<String>,
    Json(req): Json<AppendLedgerRequest>,
) -> Result<(StatusCode, Json<LedgerEntryView>), ApiError> {
    let entry = ledger::append_ledger_entry(&state.pool, &auth.bot_id, &stream_id, req).await?;
    Ok((StatusCode::CREATED, Json(entry)))
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct LedgerQuery {
    pub since_seq: Option<i64>,
    pub limit: Option<i64>,
}

#[utoipa::path(
    get,
    path = "/api/v1/bots/me/ledger/{stream_id}/entries",
    tag = "Bot API",
    params(
        ("stream_id" = String, Path, description = "Ledger stream ID"),
        LedgerQuery
    ),
    responses(
        (status = 200, description = "Ledger entries", body = Vec<LedgerEntryView>)
    ),
    security(("bearer_auth" = []))
)]
pub async fn list_ledger(
    State(state): State<AppState>,
    auth: BotAuth,
    Path(stream_id): Path<String>,
    Query(query): Query<LedgerQuery>,
) -> Result<Json<Vec<LedgerEntryView>>, ApiError> {
    Ok(Json(
        ledger::list_ledger_entries(
            &state.pool,
            &auth.bot_id,
            &stream_id,
            query.since_seq.unwrap_or(0),
            query.limit.unwrap_or(100),
        )
        .await?,
    ))
}

#[utoipa::path(
    get,
    path = "/api/v1/bots/me/ledger/{stream_id}/verify",
    tag = "Bot API",
    params(("stream_id" = String, Path, description = "Ledger stream ID")),
    responses(
        (status = 200, description = "Ledger verification result")
    ),
    security(("bearer_auth" = []))
)]
pub async fn verify_ledger(
    State(state): State<AppState>,
    auth: BotAuth,
    Path(stream_id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        ledger::verify_ledger_stream(&state.pool, &auth.bot_id, &stream_id).await?,
    ))
}

// ---------------- Proxy + LLM ----------------

#[utoipa::path(
    post,
    path = "/api/v1/bots/me/proxy",
    tag = "Bot API",
    request_body = ProxyRequest,
    responses(
        (status = 200, description = "Proxied response", body = ProxyResponse),
        (status = 403, description = "Capability or allowlist denied", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn outbound_proxy(
    State(state): State<AppState>,
    auth: BotAuth,
    Json(req): Json<ProxyRequest>,
) -> Result<Json<ProxyResponse>, ApiError> {
    Ok(Json(proxy::outbound_proxy(&state, &auth.bot_id, req).await?))
}

#[utoipa::path(
    post,
    path = "/api/v1/bots/me/llm/complete",
    tag = "Bot API",
    request_body = LlmCompleteRequest,
    responses(
        (status = 200, description = "LLM completion", body = LlmCompleteResponse),
        (status = 403, description = "LLM proxy disabled or capability missing", body = ErrorResponse),
        (status = 429, description = "Budget exceeded", body = ErrorResponse)
    ),
    security(("bearer_auth" = []))
)]
pub async fn llm_complete(
    State(state): State<AppState>,
    auth: BotAuth,
    Json(req): Json<LlmCompleteRequest>,
) -> Result<Json<LlmCompleteResponse>, ApiError> {
    Ok(Json(proxy::llm_complete(&state, &auth.bot_id, req).await?))
}
