use crate::audit;
use crate::calls::livekit::{self, BrokerRequest};
use crate::calls::occupancy::CallOccupancyStore;
use crate::calls::turn::{generate_turn_credentials, IceServer};
use crate::calls::CallError;
use crate::config::Config;
use crate::devices;
use crate::limits::{self, ServerHardMax};
use crate::rooms;
use crate::sockudo::Publisher;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::collections::HashMap;
use utoipa::ToSchema;

#[derive(Debug, Deserialize, ToSchema)]
pub struct JoinCallRequest {
    pub client_id: String,
    /// Call mode advertised to callees: "voice" (default) or "video".
    #[serde(default)]
    pub mode: Option<String>,
    /// Opaque per-subscription encrypted call previews (see notification-preview-v1).
    #[serde(default)]
    pub call_previews: HashMap<String, String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct CallParticipantClient {
    pub user_id: String,
    pub client_ids: Vec<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct JoinCallResponse {
    /// Media backend for this call: "mesh" or "livekit".
    pub backend: String,
    /// ICE servers for the mesh backend (empty for livekit).
    pub ice_servers: Vec<IceServer>,
    /// User ids currently in the call, including the caller. Clients use this
    /// to exchange ephemeral keys for call-signal encryption.
    pub participants: Vec<String>,
    /// Active client ids for each participant, used as the target of call
    /// signals because the server routes to an occupied client.
    pub participant_clients: Vec<CallParticipantClient>,
    /// LiveKit connection details when backend = "livekit".
    #[serde(skip_serializing_if = "Option::is_none")]
    pub livekit: Option<JoinLiveKit>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct JoinLiveKit {
    pub url: String,
    pub room: String,
    pub token: String,
    #[schema(value_type = String, example = "2026-12-20T10:15:00Z")]
    pub expires_at: DateTime<Utc>,
}

/// Mints LiveKit join details for one participant, via the broker when
/// configured, otherwise with the local API key/secret.
async fn mint_livekit_join(
    config: &Config,
    call_id: &str,
    room_id: &str,
    user_id: &str,
    client_id: &str,
) -> Result<JoinLiveKit, CallError> {
    if !config.livekit_token_endpoint.is_empty() {
        let resp = livekit::mint_from_broker(
            &config.livekit_token_endpoint,
            &config.livekit_instance_token,
            &BrokerRequest {
                tenant_id: &config.tenant_id,
                call_id,
                room_id,
                user_id,
                client_id,
                role: "publisher",
                requested_ttl_seconds: livekit::TOKEN_TTL_SECONDS,
            },
        )
        .await
        .map_err(CallError::Backend)?;
        return Ok(JoinLiveKit {
            url: resp.url,
            room: resp.room,
            token: resp.token,
            expires_at: resp.expires_at,
        });
    }
    let room = livekit::room_name(&config.call_room_namespace, call_id);
    let ident = livekit::identity(user_id, client_id);
    let (token, expires_at) = livekit::mint_local_token(
        &config.livekit_api_key,
        &config.livekit_api_secret,
        &room,
        &ident,
        chrono::Duration::seconds(livekit::TOKEN_TTL_SECONDS),
    )
    .map_err(CallError::Backend)?;
    Ok(JoinLiveKit {
        url: config.livekit_url.clone(),
        room,
        token,
        expires_at,
    })
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct LeaveCallRequest {
    pub client_id: String,
    /// Final effective call mode reported by the leaving client.
    #[serde(default)]
    pub mode: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct EndCallResponse {
    pub call_id: String,
    pub room_id: String,
    pub initiator_id: String,
    #[schema(value_type = String, example = "2026-10-12T00:00:00Z")]
    pub started_at: DateTime<Utc>,
    #[schema(value_type = String, example = "2026-10-12T00:00:00Z")]
    pub ended_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct RoomCallView {
    pub call_id: String,
    pub room_id: String,
    pub initiator_id: String,
    #[schema(value_type = String, example = "2026-10-12T00:00:00Z")]
    pub started_at: DateTime<Utc>,
    #[schema(value_type = Option<String>, example = "2026-10-12T00:00:00Z")]
    pub ended_at: Option<DateTime<Utc>>,
    /// Call mode recorded at join time: "voice" or "video".
    pub mode: String,
    pub active: bool,
}

/// Room call history, newest first (server spec §8.7). Only members may read it.
pub async fn list_room_calls(
    pool: &SqlitePool,
    room_id: &str,
    user_id: &str,
    limit: i64,
) -> Result<Vec<RoomCallView>, CallError> {
    if rooms::get_room_for_user(pool, room_id, user_id)
        .await
        .map_err(|_| CallError::RoomNotFound)?
        .is_none()
    {
        return Err(CallError::RoomNotFound);
    }

    let rows: Vec<(String, String, String, DateTime<Utc>, Option<DateTime<Utc>>, String)> = sqlx::query_as(
        "SELECT id, room_id, initiator_id, started_at, ended_at, mode
         FROM call_sessions WHERE room_id = ?
         ORDER BY started_at DESC LIMIT ?",
    )
    .bind(room_id)
    .bind(limit.clamp(1, 200))
    .fetch_all(pool)
    .await?;

    Ok(rows
        .into_iter()
        .map(|(call_id, room_id, initiator_id, started_at, ended_at, mode)| RoomCallView {
            call_id,
            room_id,
            initiator_id,
            started_at,
            ended_at,
            mode,
            active: ended_at.is_none(),
        })
        .collect())
}

type CallSessionRow = (String, DateTime<Utc>, Option<DateTime<Utc>>, String);

#[allow(clippy::too_many_arguments)]
pub async fn join_call(
    pool: &SqlitePool,
    publisher: &Publisher,
    call_occupancy: &CallOccupancyStore,
    server_hard_max: &ServerHardMax,
    config: &Config,
    room_id: &str,
    call_id: &str,
    caller_id: &str,
    req: JoinCallRequest,
) -> Result<(JoinCallResponse, bool, bool), CallError> {
    if !config.calling_enabled {
        return Err(CallError::CallingDisabled);
    }

    // 1. Verify caller is a member of the room
    if rooms::get_room_for_user(pool, room_id, caller_id)
        .await
        .map_err(|_| CallError::RoomNotFound)?
        .is_none()
    {
        return Err(CallError::RoomNotFound);
    }

    // 2. Verify client_id belongs to caller
    if devices::find_by_client_id(pool, caller_id, &req.client_id)
        .await?
        .is_none()
    {
        return Err(CallError::ClientNotOwned);
    }

    let mode = match req.mode.as_deref() {
        Some("video") => "video",
        _ => "voice",
    };

    let backend = config.call_backend.clone();

    // 3. Validate any existing session and mint LiveKit join details before
    // creating session state or publishing call.started. A broker failure must
    // not leave a ringing, dangling call behind.
    let existing_session: Option<CallSessionRow> = sqlx::query_as(
        "SELECT room_id, started_at, ended_at, initiator_id FROM call_sessions WHERE id = ?",
    )
    .bind(call_id)
    .fetch_optional(pool)
    .await?;
    if let Some((existing_room_id, _, ended_at, _)) = &existing_session {
        if existing_room_id != room_id {
            return Err(CallError::CallIdConflict);
        }
        if ended_at.is_some() {
            return Err(CallError::CallEnded);
        }
    }
    let livekit = if backend == "livekit" {
        Some(mint_livekit_join(config, call_id, room_id, caller_id, &req.client_id).await?)
    } else {
        None
    };

    // 4. Transactional session lookup or creation
    let mut tx = pool.begin().await?;

    let existing_session: Option<CallSessionRow> = sqlx::query_as(
        "SELECT room_id, started_at, ended_at, initiator_id FROM call_sessions WHERE id = ?",
    )
    .bind(call_id)
    .fetch_optional(&mut *tx)
    .await?;

    let (first_join, started_at, initiator_id) = match existing_session {
        Some((existing_room_id, started_at, ended_at, init_id)) => {
            if existing_room_id != room_id {
                return Err(CallError::CallIdConflict);
            }
            if ended_at.is_some() {
                return Err(CallError::CallEnded);
            }
            (false, started_at, init_id)
        }
        None => {
            let (started_at,): (DateTime<Utc>,) = sqlx::query_as(
                "INSERT INTO call_sessions (id, room_id, initiator_id, started_at, mode) VALUES (?, ?, ?, CURRENT_TIMESTAMP, ?) RETURNING started_at",
            )
            .bind(call_id)
            .bind(room_id)
            .bind(caller_id)
            .bind(mode)
            .fetch_one(&mut *tx)
            .await?;

            (true, started_at, caller_id.to_string())
        }
    };

    tx.commit().await?;

    // 4. Add client to occupancy store
    let client_already_present = call_occupancy
        .is_client_owner(call_id, caller_id, &req.client_id)
        .await;
    call_occupancy
        .add_client(call_id, caller_id, &req.client_id)
        .await;
    let joined_existing = !first_join && !client_already_present;

    // 5. Enforce call_max_participants
    let instance_limits = limits::get_limits(pool, server_hard_max).await?;
    let effective_max_participants = instance_limits.call_max_participants as usize;

    if call_occupancy.participant_count(call_id).await > effective_max_participants {
        call_occupancy
            .remove_client(call_id, caller_id, &req.client_id)
            .await;
        return Err(CallError::CallFull);
    }

    // 6. If first join, publish call.started and write audit log
    if first_join {
        let channel = format!("private-room-{}", room_id);
        let room_member_count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM room_members WHERE room_id = ?")
                .bind(room_id)
                .fetch_one(pool)
                .await?;
        let event_payload = serde_json::json!({
            "call_id": call_id,
            "room_id": room_id,
            "initiator_id": initiator_id,
            "started_at": started_at,
            "mode": mode,
            "room_member_count": room_member_count,
        });

        if let Err(e) = publisher
            .publish(&channel, "call.started", event_payload)
            .await
        {
            tracing::warn!(
                error = %e,
                call_id = %call_id,
                room_id = %room_id,
                "Failed to publish call.started event"
            );
        }

        let _ = audit::log(
            pool,
            Some(caller_id),
            audit::action::CALL_START,
            Some("call"),
            Some(call_id),
            Some(serde_json::json!({
                "call_id": call_id,
                "room_id": room_id,
            })),
        )
        .await;
    } else if joined_existing {
        // A callee answered (or joined) an existing call. Reflect the join
        // over the room channel so the answering user's other devices stop
        // ringing even without a working push subscription. Other call
        // participants filter on `answered_by` and keep their own ringing.
        // Same-client reconnects do not publish an answer event.
        let channel = format!("private-room-{}", room_id);
        let event_payload = serde_json::json!({
            "call_id": call_id,
            "room_id": room_id,
            "answered_by": caller_id,
            "client_id": req.client_id,
        });
        if let Err(e) = publisher
            .publish(&channel, "call.answered", event_payload)
            .await
        {
            tracing::warn!(
                error = %e,
                call_id = %call_id,
                room_id = %room_id,
                "Failed to publish call.answered event"
            );
        }
    }

    let ice_servers = if backend == "mesh"
        && config.calling_enabled
        && !config.turn_url.trim().is_empty()
    {
        match generate_turn_credentials(config) {
            Ok(creds) => vec![IceServer {
                urls: creds.urls,
                username: creds.username,
                credential: creds.credential,
            }],
            Err(_) => vec![],
        }
    } else {
        vec![]
    };

    let mut participants = call_occupancy
        .participant_user_ids(call_id, "")
        .await;
    participants.sort();
    let participant_clients = call_occupancy
        .participant_clients(call_id)
        .await
        .into_iter()
        .map(|(user_id, client_ids)| CallParticipantClient {
            user_id,
            client_ids,
        })
        .collect();

    Ok((
        JoinCallResponse {
            backend,
            ice_servers,
            participants,
            participant_clients,
            livekit,
        },
        first_join,
        joined_existing,
    ))
}

/// Promotes a call session to video when any participant reports video use.
/// Never downgrades a call that already recorded video.
pub async fn promote_call_mode(
    pool: &SqlitePool,
    room_id: &str,
    call_id: &str,
    mode: Option<&str>,
) -> Result<(), CallError> {
    if mode == Some("video") {
        sqlx::query(
            "UPDATE call_sessions SET mode = 'video' WHERE id = ? AND room_id = ? AND mode != 'video'",
        )
        .bind(call_id)
        .bind(room_id)
        .execute(pool)
        .await?;
    }
    Ok(())
}

pub async fn leave_call(
    pool: &SqlitePool,
    publisher: &Publisher,
    call_occupancy: &CallOccupancyStore,
    calling_enabled: bool,
    room_id: &str,
    call_id: &str,
    caller_id: &str,
    req: LeaveCallRequest,
) -> Result<bool, CallError> {
    if !calling_enabled {
        return Err(CallError::CallingDisabled);
    }

    // 1. Verify caller is a member of the room
    if rooms::get_room_for_user(pool, room_id, caller_id)
        .await
        .map_err(|_| CallError::RoomNotFound)?
        .is_none()
    {
        return Err(CallError::RoomNotFound);
    }

    // 2. Verify client_id belongs to caller
    if devices::find_by_client_id(pool, caller_id, &req.client_id)
        .await?
        .is_none()
    {
        return Err(CallError::ClientNotOwned);
    }

    promote_call_mode(pool, room_id, call_id, req.mode.as_deref()).await?;

    // 3. Remove client from occupancy. Repeating a leave for an already-absent
    // client must stay idempotent and must not settle an unrelated call.
    let was_participant = call_occupancy.is_participant(call_id, caller_id).await;
    call_occupancy
        .remove_client(call_id, caller_id, &req.client_id)
        .await;
    if !was_participant {
        return Ok(false);
    }

    let still_present = call_occupancy.is_participant(call_id, caller_id).await;
    let remaining = call_occupancy.participant_count(call_id).await;
    if remaining == 0 {
        call_occupancy.clear_call(call_id).await;
    }

    // A user with another device still in the call has not left the session.
    // A group call stays alive while at least two users remain; once only one
    // occupied user remains, settle the call for every transport (including
    // LiveKit, where a non-initiator callee's /end is forbidden).
    if still_present || remaining > 1 {
        return Ok(false);
    }

    let session_end: Option<(Option<DateTime<Utc>>,)> = sqlx::query_as(
        "SELECT ended_at FROM call_sessions WHERE id = ? AND room_id = ?",
    )
    .bind(call_id)
    .bind(room_id)
    .fetch_optional(pool)
    .await?;
    let Some((ended_at,)) = session_end else {
        return Ok(false);
    };
    if ended_at.is_some() {
        return Ok(false);
    }

    let ended = expire_call(pool, publisher, call_occupancy, room_id, call_id).await?;
    Ok(ended.is_some())
}

pub async fn end_call(
    pool: &SqlitePool,
    publisher: &Publisher,
    call_occupancy: &CallOccupancyStore,
    calling_enabled: bool,
    room_id: &str,
    call_id: &str,
    caller_id: &str,
) -> Result<EndCallResponse, CallError> {
    if !calling_enabled {
        return Err(CallError::CallingDisabled);
    }

    // 1. Verify caller is a member of the room
    if rooms::get_room_for_user(pool, room_id, caller_id)
        .await
        .map_err(|_| CallError::RoomNotFound)?
        .is_none()
    {
        return Err(CallError::RoomNotFound);
    }

    // 2. Fetch call session
    let session_opt: Option<(String, DateTime<Utc>, Option<DateTime<Utc>>)> = sqlx::query_as(
        "SELECT initiator_id, started_at, ended_at FROM call_sessions WHERE id = ? AND room_id = ?",
    )
    .bind(call_id)
    .bind(room_id)
    .fetch_optional(pool)
    .await?;

    let (initiator_id, started_at, existing_ended_at) = match session_opt {
        Some(s) => s,
        None => return Err(CallError::CallNotFound),
    };

    // 3. Authorization check: caller must be initiator or room owner
    let owner_id: String = sqlx::query_scalar("SELECT owner_id FROM rooms WHERE id = ?")
        .bind(room_id)
        .fetch_one(pool)
        .await?;

    if caller_id != initiator_id && caller_id != owner_id {
        return Err(CallError::Forbidden);
    }

    // 4. Idempotency check
    if let Some(ended_at) = existing_ended_at {
        return Ok(EndCallResponse {
            call_id: call_id.to_string(),
            room_id: room_id.to_string(),
            initiator_id,
            started_at,
            ended_at,
        });
    }

    // 5. Atomic database transaction to update ended_at
    let mut tx = pool.begin().await?;

    let (ended_at,): (DateTime<Utc>,) = sqlx::query_as(
        "UPDATE call_sessions SET ended_at = CURRENT_TIMESTAMP WHERE id = ? AND room_id = ? RETURNING ended_at",
    )
    .bind(call_id)
    .bind(room_id)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;

    call_occupancy.clear_call(call_id).await;

    let duration_seconds = (ended_at - started_at).num_seconds();

    // 6. Post-commit: publish call.ended room event and log audit entry
    let channel = format!("private-room-{}", room_id);
    let event_payload = serde_json::json!({
        "call_id": call_id,
        "room_id": room_id,
        "ended_at": ended_at,
        "duration_seconds": duration_seconds,
    });

    if let Err(e) = publisher
        .publish(&channel, "call.ended", event_payload)
        .await
    {
        tracing::warn!(
            error = %e,
            call_id = %call_id,
            room_id = %room_id,
            "Failed to publish call.ended event"
        );
    }

    let _ = audit::log(
        pool,
        Some(caller_id),
        audit::action::CALL_END,
        Some("call"),
        Some(call_id),
        Some(serde_json::json!({
            "call_id": call_id,
            "room_id": room_id,
        })),
    )
    .await;

    Ok(EndCallResponse {
        call_id: call_id.to_string(),
        room_id: room_id.to_string(),
        initiator_id,
        started_at,
        ended_at,
    })
}


/// Ends a call without a user session (used by the ring timeout and the
/// scoped native decline endpoint). Publishes call.ended and clears occupancy.
pub async fn expire_call(
    pool: &SqlitePool,
    publisher: &Publisher,
    call_occupancy: &CallOccupancyStore,
    room_id: &str,
    call_id: &str,
) -> Result<Option<EndCallResponse>, CallError> {
    let session_opt: Option<(String, DateTime<Utc>, Option<DateTime<Utc>>)> = sqlx::query_as(
        "SELECT initiator_id, started_at, ended_at FROM call_sessions WHERE id = ? AND room_id = ?",
    )
    .bind(call_id)
    .bind(room_id)
    .fetch_optional(pool)
    .await?;
    let (initiator_id, started_at, ended_at) = match session_opt {
        Some(s) => s,
        None => return Ok(None),
    };
    if let Some(ended_at) = ended_at {
        return Ok(Some(EndCallResponse { call_id: call_id.to_string(), room_id: room_id.to_string(), initiator_id, started_at, ended_at }));
    }
    let (ended_at,): (DateTime<Utc>,) = sqlx::query_as(
        "UPDATE call_sessions SET ended_at = CURRENT_TIMESTAMP WHERE id = ? AND room_id = ? RETURNING ended_at",
    )
    .bind(call_id)
    .bind(room_id)
    .fetch_one(pool)
    .await?;
    call_occupancy.clear_call(call_id).await;
    let duration_seconds = (ended_at - started_at).num_seconds();
    let channel = format!("private-room-{}", room_id);
    let payload = serde_json::json!({
        "call_id": call_id,
        "room_id": room_id,
        "ended_at": ended_at,
        "duration_seconds": duration_seconds,
    });
    if let Err(e) = publisher.publish(&channel, "call.ended", payload).await {
        tracing::warn!(error = %e, call_id = %call_id, room_id = %room_id, "Failed to publish call.ended event");
    }
    Ok(Some(EndCallResponse { call_id: call_id.to_string(), room_id: room_id.to_string(), initiator_id, started_at, ended_at }))
}
