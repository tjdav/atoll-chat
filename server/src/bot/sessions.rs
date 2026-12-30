use crate::bot::events::{actor_kind, append_event, event_context};
use crate::bot::grants::require_capability;
use crate::bot::util::room_exists;
use crate::error::ApiError;
use crate::sessions::{
    CreateRoomSessionRequest, JoinResponse, ListRoomSessionsQuery, RoomSessionView,
};
use crate::AppState;
use serde_json::{json, Value};

pub async fn dispatch_session_event(
    state: &AppState,
    room_id: &str,
    session_id: &str,
    event: &str,
    actor_kind_str: &str,
    actor_id: &str,
    extra: Value,
) -> Result<(), ApiError> {
    let bots: Vec<String> = sqlx::query_scalar(
        r#"
        SELECT g.bot_id
        FROM room_bot_grants g
        JOIN room_bot_scopes s ON s.grant_id = g.id
        WHERE g.room_id = ? AND g.status = 'active' AND s.scope = 'manage_sessions'
        "#,
    )
    .bind(room_id)
    .fetch_all(&state.pool)
    .await?;
    let mut payload = json!({
        "event": event,
        "sessionId": session_id,
        "roomId": room_id
    });
    if let (Some(obj), Some(extra_obj)) = (payload.as_object_mut(), extra.as_object()) {
        for (key, value) in extra_obj {
            obj.insert(key.clone(), value.clone());
        }
    }
    for bot_id in bots {
        let ctx = event_context(
            actor_kind(actor_kind_str, actor_id, vec![]),
            room_id,
            Some(session_id.to_string()),
            None,
            None,
            None,
            None,
        );
        if let Err(e) = append_event(
            &state.pool,
            &state.bot_signing_key,
            &bot_id,
            "bot.session_event",
            ctx,
            payload.clone(),
        )
        .await
        {
            tracing::warn!(error = ?e, room_id = %room_id, session_id = %session_id, bot_id = %bot_id, "bot.session_event append failed");
        }
    }
    Ok(())
}

async fn session_type_for_room(
    state: &AppState,
    room_id: &str,
    session_id: &str,
) -> Result<String, ApiError> {
    let row: Option<(String,)> =
        sqlx::query_as("SELECT session_type FROM room_sessions WHERE id = ? AND room_id = ?")
            .bind(session_id)
            .bind(room_id)
            .fetch_optional(&state.pool)
            .await?;
    row.map(|(t,)| t)
        .ok_or_else(|| ApiError::NotFound("session_not_found".to_string()))
}

pub async fn list_sessions(
    state: &AppState,
    bot_id: &str,
    room_id: &str,
    query: ListRoomSessionsQuery,
) -> Result<Vec<RoomSessionView>, ApiError> {
    require_capability(&state.pool, bot_id, room_id, "manage_sessions").await?;
    if !room_exists(&state.pool, room_id).await? {
        return Err(ApiError::NotFound("room_not_found".to_string()));
    }
    Ok(
        crate::sessions::list_room_sessions_admin(&state.pool, &state.occupancy, room_id, query)
            .await?,
    )
}

pub async fn create_session(
    state: &AppState,
    bot_id: &str,
    owner_user_id: &str,
    room_id: &str,
    req: CreateRoomSessionRequest,
) -> Result<RoomSessionView, ApiError> {
    require_capability(&state.pool, bot_id, room_id, "manage_sessions").await?;
    let view = crate::sessions::create_room_session_for_bot(
        &state.pool,
        &state.publisher,
        &state.session_types,
        &state.config,
        room_id,
        owner_user_id,
        req,
    )
    .await?;
    let _ = dispatch_session_event(
        state,
        room_id,
        &view.id,
        "created",
        "bot",
        bot_id,
        json!({
            "sessionType": view.session_type,
            "extensionId": view.extension_id,
            "metadata": view.metadata,
            "createdBy": bot_id
        }),
    )
    .await;
    Ok(view)
}

pub async fn join_session(
    state: &AppState,
    bot_id: &str,
    room_id: &str,
    session_id: &str,
) -> Result<JoinResponse, ApiError> {
    require_capability(&state.pool, bot_id, room_id, "manage_sessions").await?;
    if !room_exists(&state.pool, room_id).await? {
        return Err(ApiError::NotFound("room_not_found".to_string()));
    }
    let session_type = session_type_for_room(state, room_id, session_id).await?;
    let max_participants = state
        .session_types
        .max_participants_for(&session_type)
        .unwrap_or(state.config.server_max_session_participants);
    let resp = state
        .occupancy
        .join_agent(
            &state.publisher,
            &state.config,
            room_id,
            session_id,
            bot_id,
            max_participants,
        )
        .await?;
    let count = resp.roster.len();
    if count == 1 {
        let _ = dispatch_session_event(
            state,
            room_id,
            session_id,
            "started",
            "bot",
            bot_id,
            json!({ "sessionType": session_type, "participantCount": count }),
        )
        .await;
    }
    let _ = dispatch_session_event(
        state,
        room_id,
        session_id,
        "participant_joined",
        "bot",
        bot_id,
        json!({
            "sessionType": session_type,
            "participantId": bot_id,
            "participantKind": "bot",
            "participantCount": count
        }),
    )
    .await;
    Ok(resp)
}

pub async fn leave_session(
    state: &AppState,
    bot_id: &str,
    room_id: &str,
    session_id: &str,
) -> Result<(), ApiError> {
    require_capability(&state.pool, bot_id, room_id, "manage_sessions").await?;
    let session_type = session_type_for_room(state, room_id, session_id).await?;
    state
        .occupancy
        .leave_agent(&state.publisher, &state.config, session_id, bot_id)
        .await?;
    let count = state.occupancy.get_participant_count(session_id).await;
    let _ = dispatch_session_event(
        state,
        room_id,
        session_id,
        "participant_left",
        "bot",
        bot_id,
        json!({
            "sessionType": session_type,
            "participantId": bot_id,
            "participantKind": "bot",
            "participantCount": count
        }),
    )
    .await;
    Ok(())
}

pub async fn close_session(
    state: &AppState,
    bot_id: &str,
    owner_user_id: &str,
    room_id: &str,
    session_id: &str,
) -> Result<(), ApiError> {
    require_capability(&state.pool, bot_id, room_id, "manage_sessions").await?;
    let extension_id = crate::sessions::delete_room_session_for_bot(
        &state.pool,
        &state.publisher,
        &state.occupancy,
        &state.config,
        room_id,
        session_id,
        owner_user_id,
    )
    .await?;
    let _ = dispatch_session_event(
        state,
        room_id,
        session_id,
        "ended",
        "bot",
        bot_id,
        json!({ "extensionId": extension_id, "closedBy": bot_id }),
    )
    .await;
    Ok(())
}
