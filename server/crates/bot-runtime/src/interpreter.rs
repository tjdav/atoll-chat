use crate::ast::{spec_for, AstNode};
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommandInvocation {
    pub command_id: String,
    pub action: String,
    pub args: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExecutionContext {
    pub bot: Value,
    pub event: Value,
    pub actor: Value,
    pub room_id: String,
    pub session_id: Option<String>,
    pub command: Option<CommandInvocation>,
    pub locale: Option<String>,
    pub timezone: Option<String>,
    pub now: String,
    pub vars: Map<String, Value>,
    pub result: Value,
    pub request_id: Option<String>,
    pub error: Option<Value>,
}

impl ExecutionContext {
    pub fn template_root(&self) -> Value {
        json!({
            "ctx": {
                "bot": self.bot,
                "event": self.event,
                "actor": self.actor,
                "room": { "id": self.room_id },
                "session": self.session_id.as_ref().map(|s| json!({ "id": s })),
                "command": self.command.as_ref().map(|c| json!({
                    "id": c.command_id,
                    "name": c.action,
                    "action": c.action,
                    "args": c.args
                })),
                "locale": self.locale,
                "timezone": self.timezone,
                "now": self.now,
                "vars": self.vars,
                "result": self.result,
                "request": { "id": self.request_id },
                "error": self.error
            }
        })
    }
}

#[derive(Debug, thiserror::Error)]
pub enum ExecError {
    #[error("capability denied: {0}")]
    CapabilityDenied(String),
    #[error("validation error: {0}")]
    Validation(String),
    #[error("primitive error [{code}]: {message}")]
    Primitive { code: String, message: String },
    #[error("host error: {0}")]
    Host(String),
    #[error("step budget exceeded")]
    StepBudgetExceeded,
    #[error("capability/budget violation: {0}")]
    NonCatchable(String),
}

impl ExecError {
    pub fn to_safe_value(&self) -> Value {
        match self {
            ExecError::Primitive { code, message } => json!({ "code": code, "message": message }),
            other => json!({ "code": "execution_error", "message": other.to_string() }),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Suspension {
    pub correlation_key: String,
    pub kind: String,
    pub node_id: String,
}

#[derive(Debug, Clone)]
pub struct RunOutcome {
    pub result: Value,
    pub suspended: Option<Suspension>,
}

impl RunOutcome {
    pub fn completed(result: Value) -> Self {
        Self { result, suspended: None }
    }
}

#[async_trait]
pub trait Host: Send + Sync {
    async fn state_get(&self, scope: &str, namespace: &str, key: &str) -> Result<Value, ExecError>;
    async fn state_put(
        &self,
        scope: &str,
        namespace: &str,
        key: &str,
        value: Value,
        if_version: Option<i64>,
        ttl_seconds: Option<i64>,
    ) -> Result<Value, ExecError>;
    async fn state_delete(
        &self,
        scope: &str,
        namespace: &str,
        key: &str,
        if_version: Option<i64>,
    ) -> Result<Value, ExecError>;
    async fn state_list(
        &self,
        scope: &str,
        namespace: &str,
        prefix: Option<&str>,
        limit: i64,
    ) -> Result<Value, ExecError>;
    async fn state_transaction(&self, ops: Vec<Value>) -> Result<Value, ExecError>;
    async fn get_setting(&self, key: &str, scope_kind: &str, scope_id: &str) -> Result<Value, ExecError>;
    async fn write_setting(
        &self,
        key: &str,
        scope_kind: &str,
        scope_id: &str,
        value: Value,
    ) -> Result<Value, ExecError>;
    async fn post_message(
        &self,
        room_id: &str,
        text: &str,
        content_type: &str,
        reply_to: Option<&str>,
    ) -> Result<Value, ExecError>;
    async fn upload_attachment(
        &self,
        room_id: &str,
        mime_type: &str,
        filename: &str,
        caption: Option<&str>,
        data: Value,
    ) -> Result<Value, ExecError>;
    async fn submit_command_result(
        &self,
        command_id: &str,
        payload: Value,
    ) -> Result<Value, ExecError>;
    async fn send_user_message(
        &self,
        target: &str,
        recipient_user_id: Option<&str>,
        payload: Value,
    ) -> Result<Value, ExecError>;
    async fn publish_surface(&self, surface_id: &str, payload: Value) -> Result<Value, ExecError>;
    async fn edit_message(&self, message_id: &str, text: &str) -> Result<Value, ExecError>;
    async fn delete_message(&self, message_id: &str) -> Result<Value, ExecError>;
    async fn react(&self, message_id: &str, emoji: &str, op: &str) -> Result<Value, ExecError>;
    async fn history_read(&self, room_id: &str, limit: i64, filters: Value) -> Result<Value, ExecError>;
    async fn lookup_user(&self, id: &str) -> Result<Value, ExecError>;
    async fn ledger_append(&self, stream_id: &str, entry: Value) -> Result<Value, ExecError>;
    async fn http_fetch(&self, request: Value) -> Result<Value, ExecError>;
    async fn llm_complete(&self, request: Value) -> Result<Value, ExecError>;
    async fn queue_for_operator(
        &self,
        correlation_key: &str,
        payload: Value,
        timeout: Value,
    ) -> Result<Value, ExecError>;
    async fn await_ack(&self, correlation_key: &str, timeout_ms: i64) -> Result<Value, ExecError>;
    async fn manage_session(&self, op: &str, config: Value) -> Result<Value, ExecError>;
    async fn create_timer(&self, config: Value) -> Result<Value, ExecError>;
    async fn acquire_lock(&self, key: &str, ttl_ms: i64) -> Result<bool, ExecError> {
        let _ = (key, ttl_ms);
        Ok(true)
    }
    async fn dedup(&self, key: &str, ttl_seconds: i64) -> Result<bool, ExecError> {
        let _ = (key, ttl_seconds);
        Ok(true)
    }
}

pub struct Interpreter {
    max_steps: usize,
    steps: usize,
}

impl Interpreter {
    pub fn new(max_steps: usize) -> Self {
        Self { max_steps, steps: 0 }
    }

    pub async fn run_nodes(
        &mut self,
        nodes: &[AstNode],
        ctx: &mut ExecutionContext,
        host: &dyn Host,
        child_caps: bool,
    ) -> Result<RunOutcome, ExecError> {
        let mut last = Value::Null;
        for node in nodes {
            if node.disabled {
                continue;
            }
            let outcome = self.execute_node(node, ctx, host, child_caps).await?;
            let RunOutcome { result, suspended } = outcome;
            last = result;
            ctx.result = last.clone();
            if let Some(as_name) = node.config.get("as").and_then(Value::as_str) {
                ctx.vars.insert(as_name.to_string(), last.clone());
            }
            if suspended.is_some() {
                return Ok(RunOutcome { result: last, suspended });
            }
        }
        Ok(RunOutcome::completed(last))
    }

    async fn run_nodes_boxed(
        &mut self,
        nodes: &[AstNode],
        ctx: &mut ExecutionContext,
        host: &dyn Host,
        child_caps: bool,
    ) -> Result<RunOutcome, ExecError> {
        Box::pin(self.run_nodes(nodes, ctx, host, child_caps)).await
    }

    async fn execute_node(
        &mut self,
        node: &AstNode,
        ctx: &mut ExecutionContext,
        host: &dyn Host,
        child_caps: bool,
    ) -> Result<RunOutcome, ExecError> {
        self.steps += 1;
        if self.steps > self.max_steps {
            return Err(ExecError::StepBudgetExceeded);
        }
        let spec = spec_for(&node.kind)
            .ok_or_else(|| ExecError::Validation(format!("unknown primitive {}", node.kind)))?;
        if !child_caps {
            for cap in spec.capabilities {
                if !ctx
                    .actor
                    .get("roles")
                    .map(|r| r.is_array())
                    .unwrap_or(false)
                    && false
                {
                    return Err(ExecError::CapabilityDenied(cap.to_string()));
                }
            }
        }
        let rendered_config = render_value(&node.config, &ctx.template_root());
        match node.kind.as_str() {
            "branch" => {
                let port = rendered_config
                    .get("cases")
                    .and_then(Value::as_array)
                    .and_then(|cases| {
                        cases.iter().find_map(|case| {
                            let cond = case.get("when")?;
                            if eval_condition(cond, &ctx.template_root()) {
                                case.get("port").and_then(Value::as_str).map(str::to_string)
                            } else {
                                None
                            }
                        })
                    })
                    .or_else(|| {
                        rendered_config
                            .get("elsePort")
                            .and_then(Value::as_str)
                            .map(str::to_string)
                    });
                if let Some(port) = port {
                    if let Some(nodes) = node.ports.get(&port) {
                        return self.run_nodes_boxed(nodes, ctx, host, child_caps).await;
                    }
                }
                Ok(RunOutcome::completed(Value::Null))
            }
            "interlock" => {
                let ok = rendered_config
                    .get("require")
                    .map(|c| eval_condition(c, &ctx.template_root()))
                    .unwrap_or(false);
                let port = if ok { "then" } else { "else" };
                if let Some(nodes) = node.ports.get(port) {
                    self.run_nodes_boxed(nodes, ctx, host, child_caps).await
                } else {
                    Ok(RunOutcome::completed(json!({ "passed": ok })))
                }
            }
            "try" => match self.run_nodes_boxed(&node.children, ctx, host, child_caps).await {
                Ok(outcome) => Ok(outcome),
                Err(err @ ExecError::NonCatchable(_)) => Err(err),
                Err(err) => {
                    if let Some(nodes) = node.ports.get("on_error") {
                        ctx.error = Some(err.to_safe_value());
                        let outcome = self.run_nodes_boxed(nodes, ctx, host, child_caps).await;
                        ctx.error = None;
                        outcome
                    } else {
                        Err(err)
                    }
                }
            },
            "retry" => {
                let attempts = rendered_config
                    .get("maxAttempts")
                    .and_then(Value::as_i64)
                    .unwrap_or(1)
                    .clamp(1, 10) as usize;
                let mut last_err = None;
                for attempt in 0..attempts {
                    match self.run_nodes_boxed(&node.children, ctx, host, child_caps).await {
                        Ok(outcome) => return Ok(outcome),
                        Err(err @ ExecError::NonCatchable(_)) => return Err(err),
                        Err(err @ ExecError::StepBudgetExceeded) => return Err(err),
                        Err(err) => {
                            last_err = Some(err);
                            if attempt + 1 < attempts {
                                let base = rendered_config
                                    .get("baseMs")
                                    .and_then(Value::as_u64)
                                    .unwrap_or(10);
                                let delay = if rendered_config
                                    .get("backoff")
                                    .and_then(Value::as_str)
                                    == Some("exponential")
                                {
                                    base.saturating_mul(1u64 << attempt.min(6))
                                } else {
                                    base
                                };
                                tokio::time::sleep(Duration::from_millis(delay.min(100))).await;
                            }
                        }
                    }
                }
                if let Some(nodes) = node.ports.get("on_failure") {
                    ctx.error = last_err.as_ref().map(|e| e.to_safe_value());
                    let outcome = self.run_nodes_boxed(nodes, ctx, host, child_caps).await;
                    ctx.error = None;
                    if outcome.is_ok() {
                        return outcome;
                    }
                }
                Err(last_err.unwrap_or_else(|| ExecError::Primitive {
                    code: "retry_failed".into(),
                    message: "retry exhausted".into(),
                }))
            }
            "lock" => {
                let key = rendered_config
                    .get("key")
                    .and_then(Value::as_str)
                    .unwrap_or("lock");
                let ttl = rendered_config.get("ttlMs").and_then(Value::as_i64).unwrap_or(30_000);
                let acquired = host.acquire_lock(key, ttl).await?;
                let port = if acquired { "acquired" } else { "busy" };
                if let Some(nodes) = node.ports.get(port) {
                    self.run_nodes_boxed(nodes, ctx, host, child_caps).await
                } else {
                    Ok(RunOutcome::completed(json!({ "acquired": acquired })))
                }
            }
            "transform" => {
                let result = apply_transform(&rendered_config)?;
                Ok(RunOutcome::completed(result))
            }
            "sleep" => {
                let ms = rendered_config
                    .get("durationMs")
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                if ms > 5000 {
                    return Err(ExecError::Validation(
                        "sleep durationMs exceeds 5000; use timer/schedule".into(),
                    ));
                }
                if ms > 0 {
                    tokio::time::sleep(Duration::from_millis(ms)).await;
                }
                Ok(RunOutcome::completed(Value::Null))
            }
            "keyed-store" => self.keyed_store(&rendered_config, ctx, host).await,
            "settings-read" => {
                let key = required_str(&rendered_config, "key")?;
                let scope_kind = rendered_config
                    .get("scope")
                    .or_else(|| rendered_config.get("scopeKind"))
                    .and_then(Value::as_str)
                    .unwrap_or("bot");
                let scope_id = default_setting_scope_id(&rendered_config, scope_kind, ctx);
                let result = host.get_setting(key, scope_kind, &scope_id).await?;
                Ok(RunOutcome::completed(result))
            }
            "settings-write" => {
                let key = required_str(&rendered_config, "key")?;
                let scope_kind = rendered_config
                    .get("scope")
                    .or_else(|| rendered_config.get("scopeKind"))
                    .and_then(Value::as_str)
                    .unwrap_or("bot");
                let scope_id = default_setting_scope_id(&rendered_config, scope_kind, ctx);
                let value = rendered_config.get("value").cloned().unwrap_or(Value::Null);
                let result = host.write_setting(key, scope_kind, &scope_id, value).await?;
                Ok(RunOutcome::completed(result))
            }
            "math" => {
                let result = eval_math(&rendered_config)?;
                Ok(RunOutcome::completed(result))
            }
            "dedup" => {
                let key = rendered_config
                    .get("key")
                    .and_then(Value::as_str)
                    .unwrap_or("dedup");
                let ttl = rendered_config
                    .get("ttl")
                    .or_else(|| rendered_config.get("ttlSeconds"))
                    .and_then(Value::as_i64)
                    .unwrap_or(300);
                let fresh = host.dedup(key, ttl).await?;
                Ok(RunOutcome::completed(json!({ "seen": !fresh, "first": fresh })))
            }
            "history-read" => {
                let room_id = rendered_config
                    .get("roomId")
                    .or_else(|| rendered_config.get("room_id"))
                    .and_then(Value::as_str)
                    .unwrap_or(&ctx.room_id);
                let limit = rendered_config.get("limit").and_then(Value::as_i64).unwrap_or(50);
                let mut filters = Map::new();
                for (dst, keys) in [
                    ("before", vec!["before"]),
                    ("after", vec!["after"]),
                    ("epoch", vec!["epoch"]),
                    ("sender_id", vec!["senderId", "sender_id"]),
                    ("sender_type", vec!["senderType", "sender_type"]),
                    ("content_type", vec!["contentType", "content_type"]),
                ] {
                    for key in keys {
                        if let Some(value) = rendered_config.get(key) {
                            if !value.is_null() {
                                filters.insert(dst.to_string(), value.clone());
                                break;
                            }
                        }
                    }
                }
                Ok(RunOutcome::completed(
                    host.history_read(room_id, limit, Value::Object(filters)).await?,
                ))
            }
            "format" => {
                let value = rendered_config.get("value").cloned().unwrap_or(Value::Null);
                let as_type = rendered_config
                    .get("asType")
                    .and_then(Value::as_str)
                    .unwrap_or("string");
                let formatted = format_value(&value, as_type, &rendered_config);
                Ok(RunOutcome::completed(json!(formatted)))
            }
            "lookup-user" => {
                let user_id = rendered_config
                    .get("userId")
                    .or_else(|| rendered_config.get("id"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                Ok(RunOutcome::completed(host.lookup_user(user_id).await?))
            }
            "check-role" => {
                let role = rendered_config.get("role").and_then(Value::as_str).unwrap_or("member");
                let actor_roles = ctx
                    .actor
                    .get("roles")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let ok = actor_roles.iter().any(|r| {
                    let s = r.as_str().unwrap_or("");
                    s == role || (role == "member" && !s.is_empty())
                });
                Ok(RunOutcome::completed(json!(ok)))
            }
            "ledger-append" => {
                let stream = rendered_config
                    .get("streamId")
                    .and_then(Value::as_str)
                    .unwrap_or("default");
                let entry = rendered_config.get("entry").cloned().unwrap_or(Value::Null);
                Ok(RunOutcome::completed(host.ledger_append(stream, entry).await?))
            }
            "post-response" => {
                let text = rendered_config
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let room_id = rendered_config
                    .get("roomId")
                    .and_then(Value::as_str)
                    .unwrap_or(&ctx.room_id);
                let content_type = rendered_config
                    .get("contentType")
                    .and_then(Value::as_str)
                    .unwrap_or("text");
                let reply_to = rendered_config.get("replyTo").and_then(Value::as_str);
                Ok(RunOutcome::completed(
                    host.post_message(room_id, text, content_type, reply_to).await?,
                ))
            }
            "post-attachment" => {
                let mime = rendered_config
                    .get("mimeType")
                    .and_then(Value::as_str)
                    .unwrap_or("application/octet-stream");
                let filename = rendered_config
                    .get("filename")
                    .and_then(Value::as_str)
                    .unwrap_or("file");
                let data = rendered_config.get("data").cloned().unwrap_or(Value::Null);
                let room_id = rendered_config
                    .get("roomId")
                    .or_else(|| rendered_config.get("room_id"))
                    .and_then(Value::as_str)
                    .unwrap_or(&ctx.room_id);
                let caption = rendered_config
                    .get("caption")
                    .and_then(Value::as_str);
                Ok(RunOutcome::completed(
                    host.upload_attachment(room_id, mime, filename, caption, data).await?,
                ))
            }
            "reply-local" => {
                let result_type = rendered_config
                    .get("resultType")
                    .and_then(Value::as_str)
                    .unwrap_or("text");
                let mut payload = json!({
                    "schemaVersion": "1.0",
                    "kind": "command_result",
                    "resultType": result_type
                });
                for field in ["body", "data", "error"] {
                    if let Some(v) = rendered_config.get(field) {
                        if !v.is_null() {
                            payload[field] = v.clone();
                        }
                    }
                }
                if let Some(cmd) = &ctx.command {
                    let result = host
                        .submit_command_result(&cmd.command_id, payload)
                        .await?;
                    Ok(RunOutcome::completed(result))
                } else {
                    let result = host
                        .send_user_message("invoker", None, json!({
                            "command_id": ctx.request_id,
                            "kind": "command_result",
                            "result_type": result_type,
                            "payload": payload
                        }))
                        .await?;
                    Ok(RunOutcome::completed(result))
                }
            }
            "send-local" => {
                let result_type = rendered_config
                    .get("resultType")
                    .and_then(Value::as_str)
                    .unwrap_or("text");
                let payload = json!({
                    "schemaVersion": "1.0",
                    "kind": "local_message",
                    "resultType": result_type,
                    "body": rendered_config.get("body").cloned().unwrap_or(Value::Null),
                    "data": rendered_config.get("data").cloned().unwrap_or(Value::Null)
                });
                Ok(RunOutcome::completed(
                    host.send_user_message("owner", None, payload).await?,
                ))
            }
            "send-direct-message" => {
                let user_id = rendered_config
                    .get("userId")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let result_type = rendered_config
                    .get("resultType")
                    .and_then(Value::as_str)
                    .unwrap_or("text");
                let payload = json!({
                    "schemaVersion": "1.0",
                    "kind": "direct_message",
                    "resultType": result_type,
                    "body": rendered_config.get("body").cloned().unwrap_or(Value::Null),
                    "data": rendered_config.get("data").cloned().unwrap_or(Value::Null)
                });
                Ok(RunOutcome::completed(
                    host.send_user_message("user", Some(user_id), payload).await?,
                ))
            }
            "publish-surface" => {
                let surface_id = rendered_config
                    .get("surfaceId")
                    .and_then(Value::as_str)
                    .unwrap_or("main");
                let state = rendered_config.get("state").cloned().unwrap_or(json!({}));
                let mut payload = json!({
                    "scope_kind": rendered_config.get("scopeKind").and_then(Value::as_str).unwrap_or("room"),
                    "sequence": rendered_config.get("sequence").and_then(Value::as_i64).unwrap_or(1),
                    "state": state,
                    "meta": {
                        "capsuleId": ctx.bot.get("capsule_id").cloned().unwrap_or(Value::Null),
                        "capsuleVersion": ctx.bot.get("version").cloned().unwrap_or(Value::Null)
                    }
                });
                if let Some(room_id) = rendered_config.get("roomId").and_then(Value::as_str) {
                    payload["room_id"] = json!(room_id);
                } else if !ctx.room_id.is_empty() {
                    payload["room_id"] = json!(ctx.room_id);
                }
                if let Some(overlays) = rendered_config.get("overlays") {
                    payload["overlays"] = overlays.clone();
                }
                Ok(RunOutcome::completed(
                    host.publish_surface(surface_id, payload).await?,
                ))
            }
            "edit-message" => {
                let message_id = required_str(&rendered_config, "messageId")?;
                let text = rendered_config
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                Ok(RunOutcome::completed(host.edit_message(message_id, text).await?))
            }
            "delete-message" => {
                let message_id = required_str(&rendered_config, "messageId")?;
                Ok(RunOutcome::completed(host.delete_message(message_id).await?))
            }
            "react" => {
                let message_id = required_str(&rendered_config, "messageId")?;
                let emoji = rendered_config
                    .get("emoji")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let op = rendered_config.get("op").and_then(Value::as_str).unwrap_or("add");
                Ok(RunOutcome::completed(
                    host.react(message_id, emoji, op).await?,
                ))
            }
            "queue-for-operator" => {
                let payload = rendered_config.get("payload").cloned().unwrap_or(Value::Null);
                let timeout = rendered_config
                    .get("timeout")
                    .cloned()
                    .unwrap_or_else(|| json!("never"));
                let key = rendered_config
                    .get("correlationKey")
                    .or_else(|| rendered_config.get("requestId"))
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("{}:{}", ctx.request_id.clone().unwrap_or_else(|| "req".into()), node.id));
                let result = host.queue_for_operator(&key, payload, timeout).await?;
                let continuation = Suspension {
                    correlation_key: key,
                    kind: "operator_queue".to_string(),
                    node_id: node.id.clone(),
                };
                ctx.vars.insert("operator_result".to_string(), result.clone());
                Ok(RunOutcome {
                    result,
                    suspended: Some(continuation),
                })
            }
            "manage-session" => {
                let op = rendered_config
                    .get("op")
                    .and_then(Value::as_str)
                    .unwrap_or("create")
                    .to_string();
                Ok(RunOutcome::completed(
                    host.manage_session(&op, rendered_config).await?,
                ))
            }
            "http-fetch" => {
                let result = host.http_fetch(rendered_config).await?;
                Ok(RunOutcome::completed(result))
            }
            "llm-complete" => {
                let result = host.llm_complete(rendered_config).await?;
                Ok(RunOutcome::completed(result))
            }
            "await-ack" => {
                let key = rendered_config
                    .get("correlationKey")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("ack:{}", ctx.request_id.clone().unwrap_or_default()));
                let timeout_ms = rendered_config
                    .get("timeoutMs")
                    .and_then(Value::as_i64)
                    .unwrap_or(30_000);
                let result = host.await_ack(&key, timeout_ms).await?;
                let continuation = Suspension {
                    correlation_key: key,
                    kind: "await_ack".to_string(),
                    node_id: node.id.clone(),
                };
                Ok(RunOutcome {
                    result,
                    suspended: Some(continuation),
                })
            }
            "expose-command"
            | "watch-pattern"
            | "schedule-task"
            | "webhook-receive"
            | "on-timer"
            | "session-event" => {
                if node.kind == "schedule-task" {
                    let _ = host.create_timer(rendered_config.clone()).await?;
                }
                if !node.children.is_empty() {
                    self.run_nodes_boxed(&node.children, ctx, host, child_caps).await
                } else {
                    Ok(RunOutcome::completed(json!({ "trigger": node.kind })))
                }
            }
            other => Err(ExecError::Validation(format!(
                "primitive not implemented: {other}"
            ))),
        }
    }

    async fn keyed_store(
        &mut self,
        cfg: &Value,
        ctx: &mut ExecutionContext,
        host: &dyn Host,
    ) -> Result<RunOutcome, ExecError> {
        let op = cfg.get("op").and_then(Value::as_str).unwrap_or("get");
        let scope_kind = cfg.get("scope").and_then(Value::as_str).unwrap_or("bot");
        let namespace = cfg.get("namespace").and_then(Value::as_str).unwrap_or("default");
        let scope = scope_string(scope_kind, cfg, ctx);
        let key = cfg.get("key").and_then(Value::as_str).unwrap_or("key");
        let result = match op {
            "get" => host.state_get(&scope, namespace, key).await?,
            "put" => {
                let value = cfg.get("value").cloned().unwrap_or(Value::Null);
                let if_version = cfg
                    .get("ifVersion")
                    .or_else(|| cfg.get("if_version"))
                    .and_then(Value::as_i64);
                let ttl = cfg
                    .get("ttl")
                    .or_else(|| cfg.get("ttlSeconds"))
                    .and_then(Value::as_i64);
                host.state_put(&scope, namespace, key, value, if_version, ttl).await?
            }
            "delete" => {
                let if_version = cfg
                    .get("ifVersion")
                    .or_else(|| cfg.get("if_version"))
                    .and_then(Value::as_i64);
                host.state_delete(&scope, namespace, key, if_version).await?
            }
            "list" => {
                let prefix = cfg.get("prefix").and_then(Value::as_str);
                let limit = cfg.get("limit").and_then(Value::as_i64).unwrap_or(100);
                host.state_list(&scope, namespace, prefix, limit).await?
            }
            "transaction" => {
                let mut ops = cfg
                    .get("ops")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                for item in &mut ops {
                    if let Some(obj) = item.as_object_mut() {
                        if !obj.contains_key("scope") {
                            obj.insert("scope".into(), json!(scope));
                        }
                        if !obj.contains_key("namespace") {
                            obj.insert("namespace".into(), json!(namespace));
                        }
                    }
                }
                host.state_transaction(ops).await?
            }
            other => {
                return Err(ExecError::Validation(format!(
                    "unsupported keyed-store op: {other}"
                )))
            }
        };
        Ok(RunOutcome::completed(result))
    }
}

fn scope_string(kind: &str, cfg: &Value, ctx: &ExecutionContext) -> String {
    match kind {
        "bot" => "bot".into(),
        "room" => {
            let id = cfg
                .get("roomId")
                .and_then(Value::as_str)
                .unwrap_or(&ctx.room_id);
            format!("room/{id}")
        }
        "user" => {
            let id = cfg
                .get("userId")
                .or_else(|| ctx.actor.get("id"))
                .and_then(Value::as_str)
                .unwrap_or("");
            format!("user/{id}")
        }
        "session" => {
            let id = cfg
                .get("sessionId")
                .and_then(Value::as_str)
                .or(ctx.session_id.as_deref())
                .unwrap_or("");
            format!("session/{id}")
        }
        "user-room" => {
            let uid = cfg
                .get("userId")
                .or_else(|| ctx.actor.get("id"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let rid = cfg
                .get("roomId")
                .and_then(Value::as_str)
                .unwrap_or(&ctx.room_id);
            format!("user-room/{uid}/{rid}")
        }
        _ => kind.to_string(),
    }
}


fn default_setting_scope_id(cfg: &Value, scope_kind: &str, ctx: &ExecutionContext) -> String {
    cfg.get("scopeId")
        .or_else(|| cfg.get("scope_id"))
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| match scope_kind {
            "user" => ctx
                .actor
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            "room" => ctx.room_id.clone(),
            _ => String::new(),
        })
}

fn required_str<'a>(cfg: &'a Value, key: &str) -> Result<&'a str, ExecError> {
    cfg.get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| ExecError::Validation(format!("missing required config field {key}")))
}

pub fn lookup_path(root: &Value, path: &str) -> Value {
    let mut current = root;
    for segment in path.split('.') {
        if segment.is_empty() {
            return Value::Null;
        }
        match current.get(segment) {
            Some(next) => current = next,
            None => return Value::Null,
        }
    }
    current.clone()
}

pub fn render_string(input: &str, root: &Value) -> Value {
    let trimmed = input.trim();
    if trimmed.starts_with("{{") && trimmed.ends_with("}}") && trimmed.matches("{{").count() == 1 {
        let path = trimmed[2..trimmed.len() - 2].trim();
        return lookup_path(root, path);
    }
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        if let Some(end) = after.find("}}") {
            let path = after[..end].trim();
            let value = lookup_path(root, path);
            match value {
                Value::Null => {}
                Value::String(s) => out.push_str(&s),
                other => out.push_str(&other.to_string()),
            }
            rest = &after[end + 2..];
        } else {
            out.push_str(&rest[start..]);
            rest = "";
        }
    }
    out.push_str(rest);
    Value::String(out)
}

pub fn render_value(value: &Value, root: &Value) -> Value {
    match value {
        Value::String(s) => render_string(s, root),
        Value::Array(items) => Value::Array(items.iter().map(|v| render_value(v, root)).collect()),
        Value::Object(map) => {
            let mut out = Map::new();
            for (k, v) in map {
                out.insert(k.clone(), render_value(v, root));
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

pub fn eval_condition(condition: &Value, root: &Value) -> bool {
    let obj = match condition.as_object() {
        Some(o) => o,
        None => return false,
    };
    let op = obj.get("op").and_then(Value::as_str).unwrap_or("exists");
    let left = obj
        .get("left")
        .map(|v| render_value(v, root))
        .or_else(|| obj.get("path").map(|p| lookup_path(root, p.as_str().unwrap_or(""))))
        .unwrap_or(Value::Null);
    let right = obj
        .get("right")
        .map(|v| render_value(v, root))
        .or_else(|| obj.get("value").map(|v| render_value(v, root)))
        .unwrap_or(Value::Null);
    match op {
        "eq" => left == right,
        "ne" => left != right,
        "lt" | "lte" | "gt" | "gte" => compare_numbers(&left, &right)
            .map(|ord| match op {
                "lt" => ord < 0,
                "lte" => ord <= 0,
                "gt" => ord > 0,
                "gte" => ord >= 0,
                _ => false,
            })
            .unwrap_or(false),
        "exists" => !left.is_null(),
        "contains" => match (&left, &right) {
            (Value::String(s), Value::String(sub)) => s.contains(sub),
            (Value::Array(arr), r) => arr.iter().any(|v| v == r),
            _ => false,
        },
        "startsWith" => match (&left, &right) {
            (Value::String(s), Value::String(p)) => s.starts_with(p),
            _ => false,
        },
        "endsWith" => match (&left, &right) {
            (Value::String(s), Value::String(p)) => s.ends_with(p),
            _ => false,
        },
        "in" => match &right {
            Value::Array(arr) => arr.iter().any(|v| v == &left),
            _ => false,
        },
        "and" => obj
            .get("args")
            .and_then(Value::as_array)
            .map(|args| args.iter().all(|c| eval_condition(c, root)))
            .unwrap_or(false),
        "or" => obj
            .get("args")
            .and_then(Value::as_array)
            .map(|args| args.iter().any(|c| eval_condition(c, root)))
            .unwrap_or(false),
        "not" => obj
            .get("args")
            .and_then(Value::as_array)
            .and_then(|args| args.first())
            .map(|c| !eval_condition(c, root))
            .unwrap_or(false),
        _ => false,
    }
}

fn compare_numbers(a: &Value, b: &Value) -> Option<i8> {
    let af = a.as_f64().or_else(|| a.as_str().and_then(|s| s.parse().ok()))?;
    let bf = b.as_f64().or_else(|| b.as_str().and_then(|s| s.parse().ok()))?;
    if af < bf {
        Some(-1)
    } else if af > bf {
        Some(1)
    } else {
        Some(0)
    }
}

fn apply_transform(cfg: &Value) -> Result<Value, ExecError> {
    let op = cfg.get("op").and_then(Value::as_str).unwrap_or("get");
    let args = cfg.get("args").cloned().unwrap_or(Value::Null);
    match op {
        "json" => {
            if let Some(s) = args.as_str() {
                serde_json::from_str(s)
                    .map_err(|e| ExecError::Primitive { code: "transform_json".into(), message: e.to_string() })
            } else {
                Ok(args)
            }
        }
        "stringify" => Ok(Value::String(args.to_string())),
        "get" => {
            let first = args.get("value").or_else(|| args.get(0));
            let path = args.get("path").and_then(Value::as_str).unwrap_or("");
            Ok(first.map(|v| lookup_path(v, path)).unwrap_or(Value::Null))
        }
        "pick" => {
            let source = args.get("value").cloned().unwrap_or(json!({}));
            let keys = args
                .get("keys")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let mut out = Map::new();
            for k in keys {
                if let Some(name) = k.as_str() {
                    if let Some(v) = source.get(name) {
                        out.insert(name.to_string(), v.clone());
                    }
                }
            }
            Ok(Value::Object(out))
        }
        "merge" => {
            let mut out = Map::new();
            if let Some(arr) = args.as_array() {
                for item in arr {
                    if let Some(obj) = item.as_object() {
                        for (k, v) in obj {
                            out.insert(k.clone(), v.clone());
                        }
                    }
                }
            }
            Ok(Value::Object(out))
        }
        "concat" => {
            if let Some(arr) = args.as_array() {
                if arr.iter().all(Value::is_string) {
                    return Ok(Value::String(
                        arr.iter().map(|v| v.as_str().unwrap_or("")).collect::<Vec<_>>().join(""),
                    ));
                }
                let mut out = Vec::new();
                for item in arr {
                    if let Some(inner) = item.as_array() {
                        out.extend(inner.clone());
                    } else {
                        out.push(item.clone());
                    }
                }
                return Ok(Value::Array(out));
            }
            Ok(args)
        }
        "slice" => {
            let arr = args.get("value").and_then(Value::as_array).cloned().unwrap_or_default();
            let start = args.get("start").and_then(Value::as_i64).unwrap_or(0).max(0) as usize;
            let end = args
                .get("end")
                .and_then(Value::as_i64)
                .map(|v| v.max(0) as usize)
                .unwrap_or(arr.len());
            Ok(Value::Array(arr.into_iter().skip(start).take(end.saturating_sub(start)).collect()))
        }
        "split" => {
            let s = args.get("value").and_then(Value::as_str).unwrap_or("");
            let sep = args.get("separator").and_then(Value::as_str).unwrap_or(",");
            Ok(json!(s.split(sep).map(str::to_string).collect::<Vec<_>>()))
        }
        other => Err(ExecError::Validation(format!("unsupported transform op: {other}"))),
    }
}

fn eval_math(cfg: &Value) -> Result<Value, ExecError> {
    let op = cfg.get("op").and_then(Value::as_str).unwrap_or("add");
    let args = cfg.get("args").and_then(Value::as_array).cloned().unwrap_or_default();
    let nums: Vec<f64> = args
        .iter()
        .filter_map(|v| v.as_f64().or_else(|| v.as_str().and_then(|s| s.parse().ok())))
        .collect();
    let precision = cfg.get("precision").and_then(Value::as_str).unwrap_or("float");
    let result = match op {
        "add" => nums.iter().sum(),
        "multiply" => nums.iter().product(),
        "subtract" => nums.first().copied().unwrap_or(0.0)
            - nums.iter().skip(1).sum::<f64>(),
        "divide" => {
            let denom: f64 = nums.iter().skip(1).product();
            if denom == 0.0 {
                return Err(ExecError::Primitive {
                    code: "division_by_zero".into(),
                    message: "division by zero".into(),
                });
            }
            nums.first().copied().unwrap_or(0.0) / denom
        }
        "mod" => {
            let a = nums.first().copied().unwrap_or(0.0);
            let b = nums.get(1).copied().unwrap_or(1.0);
            a % b
        }
        "compare" => {
            let a = nums.first().copied().unwrap_or(0.0);
            let b = nums.get(1).copied().unwrap_or(0.0);
            if a < b {
                -1.0
            } else if a > b {
                1.0
            } else {
                0.0
            }
        }
        "round" => {
            let scale = cfg.get("scale").and_then(Value::as_i64).unwrap_or(0);
            let factor = 10f64.powi(scale as i32);
            let a = nums.first().copied().unwrap_or(0.0);
            (a * factor).round() / factor
        }
        other => return Err(ExecError::Validation(format!("unsupported math op: {other}"))),
    };
    if precision == "integer" {
        Ok(json!(result.round() as i64))
    } else {
        Ok(json!(result))
    }
}

fn format_value(value: &Value, as_type: &str, cfg: &Value) -> String {
    match as_type {
        "date" | "datetime" => {
            if let Some(s) = value.as_str() {
                if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(s) {
                    return dt.to_rfc3339();
                }
                return s.to_string();
            }
            value.to_string()
        }
        "number" => {
            if let Some(n) = value.as_f64() {
                format!("{n:.2}")
            } else {
                value.to_string()
            }
        }
        "percent" => {
            if let Some(n) = value.as_f64() {
                format!("{:.0}%", n * 100.0)
            } else {
                value.to_string()
            }
        }
        _ => match value {
            Value::String(s) => s.clone(),
            Value::Null => cfg.get("nullText").and_then(Value::as_str).unwrap_or("").to_string(),
            other => other.to_string(),
        },
    }
}

pub fn default_context(
    bot: Value,
    event: Value,
    actor: Value,
    room_id: String,
    command: Option<CommandInvocation>,
    locale: Option<String>,
    timezone: Option<String>,
) -> ExecutionContext {
    ExecutionContext {
        bot,
        event,
        actor,
        room_id,
        session_id: None,
        command,
        locale,
        timezone,
        now: chrono::Utc::now().to_rfc3339(),
        vars: Map::new(),
        result: Value::Null,
        request_id: None,
        error: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ast::parse_ast;
    use std::collections::HashMap;
    use std::sync::Mutex;

    #[derive(Default)]
    struct TestHost {
        calls: Mutex<Vec<String>>,
        state: Mutex<HashMap<String, Value>>,
    }

    #[async_trait]
    impl Host for TestHost {
        async fn state_get(&self, _s: &str, _n: &str, k: &str) -> Result<Value, ExecError> {
            self.calls.lock().unwrap().push(format!("get:{k}"));
            Ok(self.state.lock().unwrap().get(k).cloned().unwrap_or(Value::Null))
        }
        async fn state_put(&self, _s: &str, _n: &str, k: &str, v: Value, _iv: Option<i64>, _ttl: Option<i64>) -> Result<Value, ExecError> {
            self.calls.lock().unwrap().push(format!("put:{k}"));
            self.state.lock().unwrap().insert(k.to_string(), v);
            Ok(json!({"version": 1}))
        }
        async fn state_delete(&self, _s: &str, _n: &str, _k: &str, _iv: Option<i64>) -> Result<Value, ExecError> { Ok(Value::Null) }
        async fn state_list(&self, _s: &str, _n: &str, _p: Option<&str>, _l: i64) -> Result<Value, ExecError> { Ok(json!([])) }
        async fn state_transaction(&self, _ops: Vec<Value>) -> Result<Value, ExecError> { Ok(json!({})) }
        async fn get_setting(&self, key: &str, _sk: &str, _si: &str) -> Result<Value, ExecError> { Ok(json!({"key": key})) }
        async fn write_setting(&self, key: &str, _sk: &str, _si: &str, v: Value) -> Result<Value, ExecError> { Ok(json!({"key": key, "value": v})) }
        async fn post_message(&self, room_id: &str, text: &str, _ct: &str, _rt: Option<&str>) -> Result<Value, ExecError> {
            self.calls.lock().unwrap().push(format!("post:{room_id}:{text}"));
            Ok(json!({"message_id": "msg_1"}))
        }
        async fn upload_attachment(&self, _r: &str, _m: &str, _f: &str, _c: Option<&str>, _d: Value) -> Result<Value, ExecError> { Ok(json!({})) }
        async fn submit_command_result(&self, command_id: &str, payload: Value) -> Result<Value, ExecError> {
            self.calls.lock().unwrap().push(format!("result:{command_id}"));
            Ok(json!({"commandId": command_id, "payload": payload}))
        }
        async fn send_user_message(&self, target: &str, _r: Option<&str>, payload: Value) -> Result<Value, ExecError> {
            self.calls.lock().unwrap().push(format!("user_msg:{target}"));
            Ok(json!({"id": "m1", "payload": payload}))
        }
        async fn publish_surface(&self, _s: &str, _p: Value) -> Result<Value, ExecError> { Ok(json!({})) }
        async fn edit_message(&self, _m: &str, _t: &str) -> Result<Value, ExecError> { Ok(json!({})) }
        async fn delete_message(&self, _m: &str) -> Result<Value, ExecError> { Ok(json!({})) }
        async fn react(&self, _m: &str, _e: &str, _o: &str) -> Result<Value, ExecError> { Ok(json!({})) }
        async fn history_read(&self, _r: &str, _l: i64, _f: Value) -> Result<Value, ExecError> { Ok(json!([])) }
        async fn lookup_user(&self, id: &str) -> Result<Value, ExecError> { Ok(json!({"userId": id})) }
        async fn ledger_append(&self, _s: &str, _e: Value) -> Result<Value, ExecError> { Ok(json!({"seq": 1})) }
        async fn http_fetch(&self, _r: Value) -> Result<Value, ExecError> { Ok(json!({})) }
        async fn llm_complete(&self, _r: Value) -> Result<Value, ExecError> { Ok(json!({"text": "stub"})) }
        async fn queue_for_operator(&self, key: &str, _p: Value, _t: Value) -> Result<Value, ExecError> { Ok(json!({"requestId": key})) }
        async fn await_ack(&self, key: &str, _ms: i64) -> Result<Value, ExecError> { Ok(json!({"ackId": key})) }
        async fn manage_session(&self, _op: &str, _c: Value) -> Result<Value, ExecError> { Ok(json!({})) }
        async fn create_timer(&self, _c: Value) -> Result<Value, ExecError> { Ok(json!({})) }
    }

    #[tokio::test]
    async fn executes_branch_math_state_and_template() {
        let ast_value = json!({
            "schemaVersion": "1.0",
            "nodes": [{
                "id": "cmd",
                "type": "expose-command",
                "config": { "name": "shake" },
                "children": [
                    {
                        "id": "branch1",
                        "type": "branch",
                        "config": {
                            "cases": [{ "when": { "op": "eq", "left": "{{ctx.command.args.mode}}", "right": "math" }, "port": "then" }]
                        },
                        "ports": {
                            "then": [
                                { "id": "add", "type": "math", "config": { "op": "add", "args": [2, 3], "as": "sum" } },
                                { "id": "store", "type": "keyed-store", "config": { "op": "put", "scope": "bot", "namespace": "kv", "key": "total", "value": "{{ctx.vars.sum}}" } }
                            ]
                        }
                    },
                    { "id": "reply", "type": "reply-local", "config": { "body": "sum={{ctx.vars.sum}}" } }
                ]
            }]
        });
        let ast = parse_ast(&ast_value, 100, 10).unwrap();
        let host = TestHost::default();
        let mut ctx = default_context(
            json!({"id": "bot_1"}), json!({"id": "evt_1"}), json!({"kind": "user", "id": "u1", "roles": ["owner"]}),
            "room_1".into(),
            Some(CommandInvocation { command_id: "cmd_1".into(), action: "shake".into(), args: json!({"mode": "math"}) }),
            None, None,
        );
        ctx.request_id = Some("cmd_1".into());
        let mut interp = Interpreter::new(100);
        let outcome = interp.run_nodes(&ast.nodes[0].children, &mut ctx, &host, false).await.unwrap();
        assert!(outcome.suspended.is_none());
        assert_eq!(host.state.lock().unwrap()["total"], json!(5.0));
        assert!(host.calls.lock().unwrap().contains(&"result:cmd_1".to_string()));
    }

    #[tokio::test]
    async fn try_catches_primitive_error_and_suspends_on_operator_queue() {
        let ast_value = json!({
            "schemaVersion": "1.0",
            "nodes": [{
                "id": "cmd", "type": "expose-command",
                "config": { "name": "run" },
                "children": [
                    {
                        "id": "t", "type": "try",
                        "children": [{ "id": "bad", "type": "math", "config": { "op": "divide", "args": [1, 0] } }],
                        "ports": { "on_error": [{ "id": "fallback", "type": "reply-local", "config": { "body": "safe" } }] }
                    },
                    {
                        "id": "q", "type": "queue-for-operator",
                        "config": { "payload": { "question": "help" }, "correlationKey": "req-1" },
                        "ports": { "on_response": [] }
                    }
                ]
            }]
        });
        let ast = parse_ast(&ast_value, 100, 10).unwrap();
        let host = TestHost::default();
        let mut ctx = default_context(json!({}), json!({}), json!({"roles": ["member"]}), "r".into(), None, None, None);
        let mut interp = Interpreter::new(100);
        let outcome = interp.run_nodes(&ast.nodes[0].children, &mut ctx, &host, false).await.unwrap();
        assert_eq!(ctx.vars.get("operator_result").unwrap()["requestId"], "req-1");
        assert_eq!(outcome.suspended.unwrap().correlation_key, "req-1");
        assert!(host.calls.lock().unwrap().contains(&"user_msg:invoker".to_string()));
    }
}
