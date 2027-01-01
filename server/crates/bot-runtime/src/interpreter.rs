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
    #[serde(default)]
    pub granted_capabilities: Option<Vec<String>>,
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
            if let Some(granted) = &ctx.granted_capabilities {
                for cap in spec.capabilities {
                    if !granted.iter().any(|scope| scope == cap) {
                        return Err(ExecError::CapabilityDenied(format!(
                            "{cap} not granted in this room"
                        )));
                    }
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
            "random" => Ok(RunOutcome::completed(eval_random(&rendered_config)?)),
            "threshold" => {
                let value = numeric_f64(rendered_config.get("value"), 0.0)?;
                let threshold = numeric_f64(rendered_config.get("threshold"), 0.0)?;
                let hysteresis = numeric_f64(rendered_config.get("hysteresis"), 0.0)?;
                let reset_below = match rendered_config.get("resetBelow") {
                    Some(Value::Null) | None => None,
                    Some(v) => Some(numeric_f64(Some(v), 0.0)?),
                };
                let scope_kind = rendered_config.get("scope").and_then(Value::as_str).unwrap_or("bot");
                let scope = scope_string(scope_kind, &rendered_config, ctx);
                let namespace = rendered_config.get("namespace").and_then(Value::as_str).unwrap_or("thresholds");
                let key = rendered_config.get("key").and_then(Value::as_str).unwrap_or("threshold");
                let previous = host.state_get(&scope, namespace, key).await?.as_bool().unwrap_or(false);
                let triggered = if reset_below.map(|r| value <= r).unwrap_or(false) {
                    false
                } else if previous {
                    value >= threshold - hysteresis
                } else {
                    value >= threshold
                };
                host.state_put(&scope, namespace, key, json!(triggered), None, None).await?;
                Ok(RunOutcome::completed(json!({
                    "triggered": triggered,
                    "previous": previous,
                    "value": value,
                    "threshold": threshold
                })))
            }
            "loop" => {
                let count = numeric_i64(rendered_config.get("maxIterations"), 1)?;
                if !(1..=100).contains(&count) {
                    return Err(ExecError::Validation("loop maxIterations must be 1..=100".into()));
                }
                let mut last = Value::Null;
                for index in 0..count {
                    ctx.vars.insert("index".into(), json!(index));
                    let outcome = self.run_nodes_boxed(&node.children, ctx, host, child_caps).await?;
                    last = outcome.result;
                    if outcome.suspended.is_some() {
                        return Ok(RunOutcome { result: last, suspended: outcome.suspended });
                    }
                }
                Ok(RunOutcome::completed(json!({"iterations": count, "result": last})))
            }
            "phase" => {
                let scope_kind = rendered_config.get("scope").and_then(Value::as_str).unwrap_or("bot");
                let scope = scope_string(scope_kind, &rendered_config, ctx);
                let namespace = rendered_config.get("namespace").and_then(Value::as_str).unwrap_or("phases");
                let key = rendered_config.get("key").and_then(Value::as_str).unwrap_or("phase");
                let initial = rendered_config.get("initial").and_then(Value::as_str).unwrap_or("start");
                let current = host
                    .state_get(&scope, namespace, key)
                    .await?
                    .as_str()
                    .unwrap_or(initial)
                    .to_string();
                let next = if let Some(target) = rendered_config.get("value").and_then(Value::as_str) {
                    target.to_string()
                } else if let Some(event) = rendered_config.get("event").and_then(Value::as_str) {
                    rendered_config
                        .get("transitions")
                        .and_then(|t| t.get(&current))
                        .and_then(|t| t.get(event))
                        .and_then(Value::as_str)
                        .unwrap_or(&current)
                        .to_string()
                } else {
                    current.clone()
                };
                let changed = next != current;
                if changed {
                    host.state_put(&scope, namespace, key, json!(next), None, None).await?;
                }
                Ok(RunOutcome::completed(json!({
                    "phase": next,
                    "previous": current,
                    "changed": changed
                })))
            }
            "state-query" => {
                let scope_kind = rendered_config.get("scope").and_then(Value::as_str).unwrap_or("bot");
                let scope = scope_string(scope_kind, &rendered_config, ctx);
                let namespace = rendered_config
                    .get("namespace")
                    .and_then(Value::as_str)
                    .ok_or_else(|| ExecError::Validation("state-query missing namespace".into()))?;
                let prefix = rendered_config.get("prefix").and_then(Value::as_str);
                let limit = numeric_i64(rendered_config.get("limit"), 100)?.clamp(1, 500);
                let listed = host.state_list(&scope, namespace, prefix, limit).await?;
                let filter = rendered_config.get("filter").and_then(Value::as_object);
                let mut out = Vec::new();
                if let Some(items) = listed.as_array() {
                    for item in items {
                        if let Some(filter) = filter {
                            let value = item.get("value");
                            let matches = filter.iter().all(|(key, expected)| {
                                value
                                    .and_then(|v| v.get(key))
                                    .map(|actual| actual == expected)
                                    .unwrap_or(false)
                            });
                            if !matches {
                                continue;
                            }
                        }
                        out.push(item.clone());
                        if out.len() >= limit as usize {
                            break;
                        }
                    }
                }
                Ok(RunOutcome::completed(Value::Array(out)))
            }
            "generate" => {
                let op = rendered_config.get("op").and_then(Value::as_str).unwrap_or("integer");
                let seed = rendered_config
                    .get("seed")
                    .map(|v| match v {
                        Value::String(s) => s.clone(),
                        other => other.to_string(),
                    })
                    .unwrap_or_default();
                let hash = deterministic_hash(&seed);
                match op {
                    "integer" => {
                        let min = numeric_i64(rendered_config.get("min"), 0)?;
                        let max = numeric_i64(rendered_config.get("max"), 1)?;
                        if min > max {
                            return Err(ExecError::Primitive {
                                code: "generate_invalid_range".into(),
                                message: "generate integer min must be <= max".into(),
                            });
                        }
                        let span = (max as i128 - min as i128 + 1) as u128;
                        let value = min as i128 + (hash as u128 % span) as i128;
                        Ok(RunOutcome::completed(json!(value as i64)))
                    }
                    "pick" => {
                        let items = rendered_config
                            .get("items")
                            .and_then(Value::as_array)
                            .filter(|items| !items.is_empty())
                            .ok_or_else(|| ExecError::Primitive {
                                code: "generate_invalid_items".into(),
                                message: "generate pick requires a non-empty items array".into(),
                            })?;
                        Ok(RunOutcome::completed(items[(hash as usize) % items.len()].clone()))
                    }
                    other => Err(ExecError::Validation(format!("unsupported generate op: {other}"))),
                }
            }
            "compute" => {
                let op = rendered_config.get("op").and_then(Value::as_str).unwrap_or("sum");
                let args = rendered_config
                    .get("args")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let mut numbers = Vec::new();
                for arg in &args {
                    numbers.push(numeric_f64(Some(arg), 0.0)?);
                }
                let result = match op {
                    "sum" => numbers.iter().sum::<f64>(),
                    "min" => numbers.iter().copied().fold(f64::INFINITY, f64::min),
                    "max" => numbers.iter().copied().fold(f64::NEG_INFINITY, f64::max),
                    "average" => {
                        if numbers.is_empty() { 0.0 } else { numbers.iter().sum::<f64>() / numbers.len() as f64 }
                    }
                    other => return Err(ExecError::Validation(format!("unsupported compute op: {other}"))),
                };
                Ok(RunOutcome::completed(json!(result)))
            }
            "oauth-token" => {
                let key = rendered_config
                    .get("settingKey")
                    .and_then(Value::as_str)
                    .ok_or_else(|| ExecError::Validation("oauth-token missing settingKey".into()))?;
                let scope_kind = rendered_config.get("scope").and_then(Value::as_str).unwrap_or("bot");
                let scope_id = rendered_config.get("scopeId").and_then(Value::as_str).unwrap_or("");
                let token = host.get_setting(key, scope_kind, scope_id).await?;
                if token.is_null() {
                    return Err(ExecError::Primitive {
                        code: "oauth_token_unavailable".into(),
                        message: "oauth token setting is not configured".into(),
                    });
                }
                Ok(RunOutcome::completed(json!({
                    "provider": rendered_config.get("provider"),
                    "accessToken": token
                })))
            }
            "calendar-check" => {
                use chrono::Datelike;
                let date_text = rendered_config
                    .get("date")
                    .and_then(Value::as_str)
                    .ok_or_else(|| ExecError::Validation("calendar-check missing date".into()))?;
                let date = chrono::NaiveDate::parse_from_str(date_text, "%Y-%m-%d")
                    .or_else(|_| chrono::DateTime::parse_from_rfc3339(date_text).map(|dt| dt.date_naive()))
                    .map_err(|_| ExecError::Validation("calendar-check date must be YYYY-MM-DD or RFC3339".into()))?;
                let weekend_days: Vec<u32> = rendered_config
                    .get("weekendDays")
                    .and_then(Value::as_array)
                    .map(|days| days.iter().filter_map(Value::as_u64).map(|d| d as u32).collect())
                    .unwrap_or_else(|| vec![5, 6]);
                let holidays: Vec<String> = rendered_config
                    .get("holidays")
                    .and_then(Value::as_array)
                    .map(|days| days.iter().filter_map(Value::as_str).map(str::to_string).collect())
                    .unwrap_or_default();
                let weekday = date.weekday().num_days_from_monday();
                let iso = date.format("%Y-%m-%d").to_string();
                let is_business = !weekend_days.contains(&weekday) && !holidays.iter().any(|h| h == &iso);
                Ok(RunOutcome::completed(json!({
                    "date": iso,
                    "weekday": weekday,
                    "isBusinessDay": is_business
                })))
            }
            "multi-source-reconcile" => {
                let urls = rendered_config
                    .get("urls")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                if urls.is_empty() {
                    return Err(ExecError::Validation("multi-source-reconcile requires urls".into()));
                }
                let method = rendered_config.get("method").and_then(Value::as_str).unwrap_or("GET");
                let mut bodies = Vec::new();
                let mut results = Vec::new();
                for url in urls {
                    let response = host
                        .http_fetch(json!({"url": url, "method": method, "responseType": "json"}))
                        .await?;
                    bodies.push(response.get("body").cloned().unwrap_or(Value::Null));
                    results.push(response);
                }
                let first = bodies.first().cloned().unwrap_or(Value::Null);
                let agree = bodies.iter().all(|body| body == &first);
                Ok(RunOutcome::completed(json!({
                    "agree": agree,
                    "count": results.len(),
                    "results": results
                })))
            }
            "stream-subscribe" => {
                let stream_id = rendered_config
                    .get("streamId")
                    .and_then(Value::as_str)
                    .ok_or_else(|| ExecError::Validation("stream-subscribe missing streamId".into()))?;
                Ok(RunOutcome::completed(json!({
                    "streamId": stream_id,
                    "subscribed": true,
                    "filter": rendered_config.get("filter").cloned().unwrap_or(Value::Null)
                })))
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
                let formatted = format_value(
                    &value,
                    as_type,
                    &rendered_config,
                    ctx.locale.as_deref(),
                    ctx.timezone.as_deref(),
                )?;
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
                    match role {
                        "owner" => s == "owner",
                        "admin" => matches!(s, "owner" | "admin"),
                        "member" => !s.is_empty(),
                        _ => s == role,
                    }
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
            | "session-event"
            | "room-event" => {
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

const MAX_MATH_SCALE: u32 = 12;
const MAX_DECIMAL_INPUT_SCALE: u32 = 18;

#[derive(Debug, Clone, Copy)]
struct Decimal {
    mantissa: i128,
    scale: u32,
}

fn math_error(code: &str, message: impl Into<String>) -> ExecError {
    ExecError::Primitive {
        code: code.to_string(),
        message: message.into(),
    }
}

fn pow10_i128(exp: u32) -> Result<i128, ExecError> {
    if exp > MAX_DECIMAL_INPUT_SCALE + MAX_MATH_SCALE {
        return Err(math_error("math_overflow", "decimal magnitude too large"));
    }
    10i128
        .checked_pow(exp)
        .ok_or_else(|| math_error("math_overflow", "decimal magnitude too large"))
}

fn parse_decimal_str(input: &str) -> Result<Decimal, ExecError> {
    let raw = input.trim();
    if raw.is_empty() {
        return Err(math_error("math_invalid_number", "empty numeric value"));
    }
    let (mantissa_part, exponent) = match raw.find(['e', 'E']) {
        Some(index) => {
            let exp: i32 = raw[index + 1..]
                .parse()
                .map_err(|_| math_error("math_invalid_number", format!("invalid numeric value {raw}")))?;
            (&raw[..index], exp)
        }
        None => (raw, 0i32),
    };
    let (negative, unsigned) = match mantissa_part.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, mantissa_part.strip_prefix('+').unwrap_or(mantissa_part)),
    };
    let mut digits = String::new();
    let mut frac_digits = 0u32;
    let mut seen_dot = false;
    for ch in unsigned.chars() {
        if ch == '.' {
            if seen_dot {
                return Err(math_error(
                    "math_invalid_number",
                    format!("invalid numeric value {raw}"),
                ));
            }
            seen_dot = true;
        } else if ch.is_ascii_digit() {
            digits.push(ch);
            if seen_dot {
                frac_digits = frac_digits
                    .checked_add(1)
                    .ok_or_else(|| math_error("math_overflow", "numeric value too precise"))?;
            }
        } else {
            return Err(math_error(
                "math_invalid_number",
                format!("invalid numeric value {raw}"),
            ));
        }
    }
    if digits.is_empty() {
        return Err(math_error(
            "math_invalid_number",
            format!("invalid numeric value {raw}"),
        ));
    }
    let mut mantissa: i128 = digits
        .parse()
        .map_err(|_| math_error("math_overflow", "numeric value too large"))?;
    if negative {
        mantissa = -mantissa;
    }
    let net_exp = exponent as i64 - frac_digits as i64;
    if net_exp >= 0 {
        let shift = net_exp as u32;
        if shift > MAX_DECIMAL_INPUT_SCALE {
            return Err(math_error("math_overflow", "numeric value too large"));
        }
        mantissa = mantissa
            .checked_mul(pow10_i128(shift)?)
            .ok_or_else(|| math_error("math_overflow", "numeric value too large"))?;
        Ok(Decimal { mantissa, scale: 0 })
    } else {
        let scale = (-net_exp) as u32;
        if scale > MAX_DECIMAL_INPUT_SCALE {
            return Err(math_error("math_overflow", "numeric value too precise"));
        }
        Ok(Decimal { mantissa, scale })
    }
}

fn parse_decimal_arg(value: &Value) -> Result<Decimal, ExecError> {
    match value {
        Value::Number(number) => parse_decimal_str(&number.to_string()),
        Value::String(text) => parse_decimal_str(text),
        _ => Err(math_error(
            "math_invalid_number",
            "math arguments must be numbers or numeric strings",
        )),
    }
}

fn div_round_half_away(numerator: i128, denominator: i128) -> Result<i128, ExecError> {
    if denominator == 0 {
        return Err(math_error("division_by_zero", "division by zero"));
    }
    let negative = (numerator < 0) ^ (denominator < 0);
    let n = numerator.unsigned_abs();
    let d = denominator.unsigned_abs();
    let rounded = (n + d / 2) / d;
    let signed = i128::try_from(rounded)
        .map_err(|_| math_error("math_overflow", "math result out of range"))?;
    Ok(if negative { -signed } else { signed })
}

fn resize_decimal(value: Decimal, target_scale: u32) -> Result<Decimal, ExecError> {
    if value.scale == target_scale {
        return Ok(value);
    }
    if value.scale < target_scale {
        let factor = pow10_i128(target_scale - value.scale)?;
        let mantissa = value
            .mantissa
            .checked_mul(factor)
            .ok_or_else(|| math_error("math_overflow", "math result out of range"))?;
        Ok(Decimal {
            mantissa,
            scale: target_scale,
        })
    } else {
        let factor = pow10_i128(value.scale - target_scale)?;
        Ok(Decimal {
            mantissa: div_round_half_away(value.mantissa, factor)?,
            scale: target_scale,
        })
    }
}

fn decimal_to_value(value: Decimal) -> Result<Value, ExecError> {
    if value.scale == 0 {
        if let Ok(integer) = i64::try_from(value.mantissa) {
            return Ok(json!(integer));
        }
    }
    let divisor = pow10_i128(value.scale)? as f64;
    let number = value.mantissa as f64 / divisor;
    serde_json::Number::from_f64(number)
        .map(Value::Number)
        .ok_or_else(|| math_error("math_overflow", "math result out of range"))
}

fn eval_math_integer(op: &str, args: &[Value]) -> Result<Value, ExecError> {
    eval_math_decimal(op, args, Some(0))
}

fn eval_math_decimal(op: &str, args: &[Value], scale: Option<i64>) -> Result<Value, ExecError> {
    let configured_scale = match scale {
        Some(value) if (0..=MAX_MATH_SCALE as i64).contains(&value) => value as u32,
        Some(_) => {
            return Err(ExecError::Validation(
                "math scale must be between 0 and 12".into(),
            ))
        }
        None => {
            if op == "round" {
                0
            } else {
                2
            }
        }
    };
    let parsed: Vec<Decimal> = args
        .iter()
        .map(parse_decimal_arg)
        .collect::<Result<_, _>>()?;
    match op {
        "add" | "subtract" => {
            let work_scale = parsed
                .iter()
                .map(|value| value.scale)
                .max()
                .unwrap_or(0)
                .max(configured_scale);
            let mut total = 0i128;
            for (index, value) in parsed.iter().enumerate() {
                let scaled = resize_decimal(*value, work_scale)?;
                if op == "add" || index == 0 {
                    total = total.checked_add(scaled.mantissa).ok_or_else(|| {
                        math_error("math_overflow", "math result out of range")
                    })?;
                } else {
                    total = total.checked_sub(scaled.mantissa).ok_or_else(|| {
                        math_error("math_overflow", "math result out of range")
                    })?;
                }
            }
            decimal_to_value(resize_decimal(
                Decimal {
                    mantissa: total,
                    scale: work_scale,
                },
                configured_scale,
            )?)
        }
        "multiply" => {
            let mut mantissa = 1i128;
            let mut total_scale = 0u32;
            for value in parsed {
                mantissa = mantissa
                    .checked_mul(value.mantissa)
                    .ok_or_else(|| math_error("math_overflow", "math result out of range"))?;
                total_scale = total_scale
                    .checked_add(value.scale)
                    .filter(|scale| *scale <= MAX_DECIMAL_INPUT_SCALE)
                    .ok_or_else(|| math_error("math_overflow", "numeric value too precise"))?;
            }
            decimal_to_value(resize_decimal(
                Decimal {
                    mantissa,
                    scale: total_scale,
                },
                configured_scale,
            )?)
        }
        "divide" => {
            let numerator = parsed.first().copied().unwrap_or(Decimal {
                mantissa: 0,
                scale: 0,
            });
            let mut denominator = Decimal {
                mantissa: 1,
                scale: 0,
            };
            for value in parsed.iter().skip(1) {
                denominator.mantissa = denominator
                    .mantissa
                    .checked_mul(value.mantissa)
                    .ok_or_else(|| math_error("math_overflow", "math result out of range"))?;
                denominator.scale = denominator
                    .scale
                    .checked_add(value.scale)
                    .filter(|scale| *scale <= MAX_DECIMAL_INPUT_SCALE)
                    .ok_or_else(|| math_error("math_overflow", "numeric value too precise"))?;
            }
            if denominator.mantissa == 0 {
                return Err(math_error("division_by_zero", "division by zero"));
            }
            let shift = configured_scale as i64 + denominator.scale as i64
                - numerator.scale as i64;
            let (mut top, bottom) = (numerator.mantissa, denominator.mantissa);
            if shift >= 0 {
                top = top
                    .checked_mul(pow10_i128(shift as u32)?)
                    .ok_or_else(|| math_error("math_overflow", "math result out of range"))?;
            } else {
                let bottom_scale = (-shift) as u32;
                if bottom_scale > MAX_DECIMAL_INPUT_SCALE + MAX_MATH_SCALE {
                    return Err(math_error("math_overflow", "math result out of range"));
                }
                // denominator = bottom * 10^bottom_scale
                let scaled_bottom = bottom
                    .checked_mul(pow10_i128(bottom_scale)?)
                    .ok_or_else(|| math_error("math_overflow", "math result out of range"))?;
                return decimal_to_value(Decimal {
                    mantissa: div_round_half_away(top, scaled_bottom)?,
                    scale: configured_scale,
                });
            }
            decimal_to_value(Decimal {
                mantissa: div_round_half_away(top, bottom)?,
                scale: configured_scale,
            })
        }
        "mod" => {
            let numerator = parsed.first().copied().unwrap_or(Decimal {
                mantissa: 0,
                scale: 0,
            });
            let denominator = parsed.get(1).copied().unwrap_or(Decimal {
                mantissa: 1,
                scale: 0,
            });
            if denominator.mantissa == 0 {
                return Err(math_error("division_by_zero", "modulo by zero"));
            }
            let work_scale = numerator.scale.max(denominator.scale);
            let top = resize_decimal(numerator, work_scale)?;
            let bottom = resize_decimal(denominator, work_scale)?;
            decimal_to_value(resize_decimal(
                Decimal {
                    mantissa: top.mantissa % bottom.mantissa,
                    scale: work_scale,
                },
                configured_scale,
            )?)
        }
        "compare" => {
            let left = parsed.first().copied().unwrap_or(Decimal {
                mantissa: 0,
                scale: 0,
            });
            let right = parsed.get(1).copied().unwrap_or(Decimal {
                mantissa: 0,
                scale: 0,
            });
            let work_scale = left.scale.max(right.scale);
            let l = resize_decimal(left, work_scale)?.mantissa;
            let r = resize_decimal(right, work_scale)?.mantissa;
            Ok(json!(if l < r { -1 } else if l > r { 1 } else { 0 }))
        }
        "round" => {
            let value = parsed.first().copied().unwrap_or(Decimal {
                mantissa: 0,
                scale: 0,
            });
            decimal_to_value(resize_decimal(value, configured_scale)?)
        }
        other => Err(ExecError::Validation(format!("unsupported math op: {other}"))),
    }
}

fn eval_math_float(op: &str, args: &[Value], cfg: &Value) -> Result<Value, ExecError> {
    let nums: Vec<f64> = args
        .iter()
        .filter_map(|v| v.as_f64().or_else(|| v.as_str().and_then(|s| s.parse().ok())))
        .collect();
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
    Ok(json!(result))
}

fn numeric_i64(value: Option<&Value>, default: i64) -> Result<i64, ExecError> {
    match value {
        None | Some(Value::Null) => Ok(default),
        Some(Value::Number(number)) => number
            .as_i64()
            .ok_or_else(|| math_error("math_invalid_number", "expected an integer")),
        Some(Value::String(text)) => text
            .trim()
            .parse::<i64>()
            .map_err(|_| math_error("math_invalid_number", "expected an integer")),
        _ => Err(math_error("math_invalid_number", "expected an integer")),
    }
}

fn numeric_f64(value: Option<&Value>, default: f64) -> Result<f64, ExecError> {
    match value {
        None | Some(Value::Null) => Ok(default),
        Some(Value::Number(number)) => number
            .as_f64()
            .filter(|number| number.is_finite())
            .ok_or_else(|| math_error("math_invalid_number", "expected a finite number")),
        Some(Value::String(text)) => text
            .trim()
            .parse::<f64>()
            .ok()
            .filter(|number| number.is_finite())
            .ok_or_else(|| math_error("math_invalid_number", "expected a finite number")),
        _ => Err(math_error("math_invalid_number", "expected a finite number")),
    }
}

fn deterministic_hash(input: &str) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in input.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn eval_random(cfg: &Value) -> Result<Value, ExecError> {
    use rand::Rng;
    let op = cfg.get("op").and_then(Value::as_str).unwrap_or("integer");
    let mut rng = rand::rngs::OsRng;
    match op {
        "integer" => {
            let min = numeric_i64(cfg.get("min"), 0)?;
            let max = numeric_i64(cfg.get("max"), 1)?;
            if min > max {
                return Err(ExecError::Primitive {
                    code: "random_invalid_range".into(),
                    message: "random integer min must be <= max".into(),
                });
            }
            Ok(json!(rng.gen_range(min..=max)))
        }
        "float" => {
            let min = numeric_f64(cfg.get("min"), 0.0)?;
            let max = numeric_f64(cfg.get("max"), 1.0)?;
            if min > max {
                return Err(ExecError::Primitive {
                    code: "random_invalid_range".into(),
                    message: "random float min must be <= max".into(),
                });
            }
            if min == max {
                return Ok(json!(min));
            }
            Ok(json!(rng.gen_range(min..max)))
        }
        "boolean" => Ok(json!(rng.gen::<bool>())),
        "pick" => {
            let items = cfg
                .get("items")
                .and_then(Value::as_array)
                .ok_or_else(|| ExecError::Primitive {
                    code: "random_invalid_items".into(),
                    message: "random pick requires a non-empty items array".into(),
                })?;
            if items.is_empty() {
                return Err(ExecError::Primitive {
                    code: "random_invalid_items".into(),
                    message: "random pick requires a non-empty items array".into(),
                });
            }
            let index = rng.gen_range(0..items.len());
            Ok(items[index].clone())
        }
        other => Err(ExecError::Validation(format!(
            "unsupported random op: {other}"
        ))),
    }
}

fn eval_math(cfg: &Value) -> Result<Value, ExecError> {
    let op = cfg.get("op").and_then(Value::as_str).unwrap_or("add");
    let args = cfg
        .get("args")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let precision = cfg.get("precision").and_then(Value::as_str).unwrap_or("float");
    match precision {
        "integer" => eval_math_integer(op, &args),
        "decimal" => eval_math_decimal(op, &args, cfg.get("scale").and_then(Value::as_i64)),
        "float" => eval_math_float(op, &args, cfg),
        other => Err(ExecError::Validation(format!(
            "unsupported math precision: {other}"
        ))),
    }
}

fn parse_datetime_value(value: &Value) -> Option<chrono::DateTime<chrono::Utc>> {
    use chrono::{NaiveDate, NaiveDateTime, TimeZone, Utc};
    match value {
        Value::String(text) => {
            if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(text) {
                return Some(dt.with_timezone(&Utc));
            }
            if let Ok(naive) = NaiveDateTime::parse_from_str(text, "%Y-%m-%dT%H:%M:%S") {
                return Some(Utc.from_utc_datetime(&naive));
            }
            if let Ok(naive) = NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M:%S") {
                return Some(Utc.from_utc_datetime(&naive));
            }
            if let Ok(date) = NaiveDate::parse_from_str(text, "%Y-%m-%d") {
                return Some(Utc.from_utc_datetime(&date.and_hms_opt(0, 0, 0)?));
            }
            None
        }
        Value::Number(number) => number
            .as_i64()
            .and_then(|millis| Utc.timestamp_millis_opt(millis).single()),
        _ => None,
    }
}

fn locale_language(locale: &str) -> String {
    locale
        .trim()
        .split(['-', '_'])
        .next()
        .unwrap_or("en")
        .to_ascii_lowercase()
}

fn locale_uses_comma(language: &str) -> bool {
    matches!(
        language,
        "fr" | "de" | "es" | "it" | "pt" | "nl" | "ru" | "pl" | "sv" | "no" | "da" | "fi"
    )
}

fn month_name(language: &str, month: u32, short: bool) -> String {
    let index = (month.clamp(1, 12) - 1) as usize;
    let names: [&str; 12] = if language == "fr" {
        if short {
            [
                "janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.",
                "oct.", "nov.", "déc.",
            ]
        } else {
            [
                "janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août",
                "septembre", "octobre", "novembre", "décembre",
            ]
        }
    } else if short {
        [
            "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov",
            "Dec",
        ]
    } else {
        [
            "January", "February", "March", "April", "May", "June", "July", "August",
            "September", "October", "November", "December",
        ]
    };
    names[index].to_string()
}

fn group_integer_digits(integer: &str, separator: char) -> String {
    let mut grouped = String::new();
    let len = integer.len();
    for (index, ch) in integer.chars().enumerate() {
        if index > 0 && (len - index) % 3 == 0 {
            grouped.push(separator);
        }
        grouped.push(ch);
    }
    grouped
}

fn format_number_digits(
    number: f64,
    language: &str,
    minimum_digits: u32,
    maximum_digits: u32,
) -> String {
    if !number.is_finite() {
        return number.to_string();
    }
    let (decimal_separator, group_separator) = if locale_uses_comma(language) {
        (',', '\u{202f}')
    } else {
        ('.', ',')
    };
    let negative = number < 0.0;
    let raw = format!("{:.*}", maximum_digits as usize, number.abs());
    let (integer_part, fraction_part) = raw.split_once('.').unwrap_or((raw.as_str(), ""));
    let mut fraction = fraction_part.to_string();
    while fraction.len() > minimum_digits as usize && fraction.ends_with('0') {
        fraction.pop();
    }
    let mut out = String::new();
    if negative && number.abs() != 0.0 {
        out.push('-');
    }
    out.push_str(&group_integer_digits(integer_part, group_separator));
    if !fraction.is_empty() {
        out.push(decimal_separator);
        out.push_str(&fraction);
    }
    out
}

fn option_u32(cfg: &Value, key: &str, max: u32) -> Option<u32> {
    cfg.get("options")
        .and_then(|options| options.get(key))
        .and_then(Value::as_u64)
        .map(|value| (value as u32).min(max))
}

fn fraction_digits(cfg: &Value, default_digits: u32) -> (u32, u32) {
    let max_specified = option_u32(cfg, "maximumFractionDigits", 20);
    let maximum = max_specified.unwrap_or(default_digits);
    let minimum = option_u32(cfg, "minimumFractionDigits", maximum)
        .unwrap_or(if max_specified.is_some() { 0 } else { default_digits })
        .min(maximum);
    (minimum, maximum)
}

fn numeric_value(value: &Value) -> Option<f64> {
    match value {
        Value::Number(number) => number.as_f64(),
        Value::String(text) => text.trim().parse::<f64>().ok(),
        _ => None,
    }
}

fn format_date_value(
    value: &Value,
    cfg: &Value,
    language: &str,
    timezone: &str,
) -> Result<String, ExecError> {
    use chrono::Datelike;
    let Some(utc) = parse_datetime_value(value) else {
        return Ok(match value {
            Value::String(text) => text.clone(),
            other => other.to_string(),
        });
    };
    let tz: chrono_tz::Tz = timezone.parse().map_err(|_| ExecError::Primitive {
        code: "format_invalid_timezone".into(),
        message: format!("invalid timezone: {timezone}"),
    })?;
    let dt = utc.with_timezone(&tz);
    let style = cfg
        .get("options")
        .and_then(|options| options.get("dateStyle"))
        .and_then(Value::as_str)
        .unwrap_or("medium");
    if style == "short" {
        return Ok(if language == "en" {
            format!("{:02}/{:02}/{:04}", dt.month(), dt.day(), dt.year())
        } else {
            format!("{:02}/{:02}/{:04}", dt.day(), dt.month(), dt.year())
        });
    }
    let short_month = style != "long" && style != "full";
    let month = month_name(language, dt.month(), short_month);
    Ok(match language {
        "fr" => format!("{} {} {}", dt.day(), month, dt.year()),
        _ => format!("{} {}, {}", month, dt.day(), dt.year()),
    })
}

fn format_time_value(
    value: &Value,
    cfg: &Value,
    timezone: &str,
) -> Result<String, ExecError> {
    use chrono::Timelike;
    let Some(utc) = parse_datetime_value(value) else {
        return Ok(match value {
            Value::String(text) => text.clone(),
            other => other.to_string(),
        });
    };
    let tz: chrono_tz::Tz = timezone.parse().map_err(|_| ExecError::Primitive {
        code: "format_invalid_timezone".into(),
        message: format!("invalid timezone: {timezone}"),
    })?;
    let dt = utc.with_timezone(&tz);
    let style = cfg
        .get("options")
        .and_then(|options| options.get("timeStyle"))
        .and_then(Value::as_str)
        .unwrap_or("medium");
    if style == "short" {
        Ok(format!("{:02}:{:02}", dt.hour(), dt.minute()))
    } else {
        Ok(format!(
            "{:02}:{:02}:{:02}",
            dt.hour(),
            dt.minute(),
            dt.second()
        ))
    }
}

fn format_value(
    value: &Value,
    as_type: &str,
    cfg: &Value,
    context_locale: Option<&str>,
    context_timezone: Option<&str>,
) -> Result<String, ExecError> {
    if value.is_null() {
        return Ok(cfg
            .get("nullText")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string());
    }
    let locale = cfg
        .get("locale")
        .and_then(Value::as_str)
        .or(context_locale)
        .unwrap_or("en");
    let language = locale_language(locale);
    let timezone = cfg
        .get("timezone")
        .and_then(Value::as_str)
        .or(context_timezone)
        .unwrap_or("UTC");
    match as_type {
        "date" => format_date_value(value, cfg, &language, timezone),
        "datetime" => {
            let date = format_date_value(value, cfg, &language, timezone)?;
            let time = format_time_value(value, cfg, timezone)?;
            Ok(format!("{date}, {time}"))
        }
        "time" => format_time_value(value, cfg, timezone),
        "number" => {
            let Some(number) = numeric_value(value) else {
                return Ok(match value {
                    Value::String(text) => text.clone(),
                    other => other.to_string(),
                });
            };
            let (min_digits, max_digits) = fraction_digits(cfg, 2);
            Ok(format_number_digits(
                number, &language, min_digits, max_digits,
            ))
        }
        "currency" => {
            let Some(number) = numeric_value(value) else {
                return Ok(match value {
                    Value::String(text) => text.clone(),
                    other => other.to_string(),
                });
            };
            let code = cfg
                .get("options")
                .and_then(|options| options.get("currency"))
                .and_then(Value::as_str)
                .unwrap_or("USD")
                .to_ascii_uppercase();
            let symbol = match code.as_str() {
                "USD" => "$".to_string(),
                "EUR" => "€".to_string(),
                "GBP" => "£".to_string(),
                "JPY" => "¥".to_string(),
                "CAD" => "CA$".to_string(),
                "AUD" => "A$".to_string(),
                other => other.to_string(),
            };
            let (min_digits, max_digits) = fraction_digits(cfg, 2);
            let amount = format_number_digits(number, &language, min_digits, max_digits);
            if locale_uses_comma(&language) {
                Ok(format!("{amount} {symbol}"))
            } else {
                Ok(format!("{symbol}{amount}"))
            }
        }
        "percent" => {
            let Some(number) = numeric_value(value) else {
                return Ok(match value {
                    Value::String(text) => text.clone(),
                    other => other.to_string(),
                });
            };
            let (min_digits, max_digits) = fraction_digits(cfg, 0);
            let percent = format_number_digits(
                number * 100.0,
                &language,
                min_digits,
                max_digits,
            );
            if locale_uses_comma(&language) {
                Ok(format!("{percent} %"))
            } else {
                Ok(format!("{percent}%"))
            }
        }
        "list" => {
            let items: Vec<String> = match value {
                Value::Array(items) => items
                    .iter()
                    .map(|item| match item {
                        Value::String(text) => text.clone(),
                        other => other.to_string(),
                    })
                    .collect(),
                Value::String(text) => vec![text.clone()],
                other => return Ok(other.to_string()),
            };
            let conjunction = cfg
                .get("options")
                .and_then(|options| options.get("type"))
                .and_then(Value::as_str)
                .unwrap_or("conjunction")
                == "conjunction";
            let (and_word, or_word) = match language.as_str() {
                "fr" => ("et", "ou"),
                "de" => ("und", "oder"),
                "es" => ("y", "o"),
                _ => ("and", "or"),
            };
            let joiner = if conjunction { and_word } else { or_word };
            match items.len() {
                0 => Ok(String::new()),
                1 => Ok(items[0].clone()),
                2 => Ok(format!("{} {} {}", items[0], joiner, items[1])),
                len => {
                    let head = items[..len - 1].join(", ");
                    if language == "en" {
                        Ok(format!("{}, {} {}", head, joiner, items[len - 1]))
                    } else {
                        Ok(format!("{} {} {}", head, joiner, items[len - 1]))
                    }
                }
            }
        }
        _ => Ok(match value {
            Value::String(text) => text.clone(),
            other => other.to_string(),
        }),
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
        granted_capabilities: None,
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
        async fn state_list(&self, _s: &str, _n: &str, prefix: Option<&str>, limit: i64) -> Result<Value, ExecError> {
            let state = self.state.lock().unwrap();
            let mut entries: Vec<Value> = state
                .iter()
                .filter(|(key, _)| prefix.map(|p| key.starts_with(p)).unwrap_or(true))
                .map(|(key, value)| json!({"key": key, "value": value, "version": 1}))
                .collect();
            entries.sort_by(|a, b| a["key"].as_str().cmp(&b["key"].as_str()));
            entries.truncate(limit.max(0) as usize);
            Ok(Value::Array(entries))
        }
        async fn state_transaction(&self, _ops: Vec<Value>) -> Result<Value, ExecError> { Ok(json!({})) }
        async fn get_setting(&self, key: &str, _sk: &str, _si: &str) -> Result<Value, ExecError> {
            Ok(self.state.lock().unwrap().get(key).cloned().unwrap_or(Value::Null))
        }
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
        async fn http_fetch(&self, request: Value) -> Result<Value, ExecError> {
            self.calls.lock().unwrap().push(format!("http:{}", request["url"]));
            Ok(json!({"status": 200, "body": request["url"]}))
        }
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

    #[test]
    fn math_supports_exact_decimal_and_integer_precision() {
        let decimal_add = eval_math(&json!({
            "op": "add",
            "args": ["0.1", "0.2"],
            "precision": "decimal"
        }))
        .unwrap();
        assert_eq!(decimal_add.as_f64().unwrap(), 0.3);

        let decimal_multiply = eval_math(&json!({
            "op": "multiply",
            "args": ["0.10", "0.20"],
            "precision": "decimal"
        }))
        .unwrap();
        assert_eq!(decimal_multiply.as_f64().unwrap(), 0.02);

        let decimal_divide = eval_math(&json!({
            "op": "divide",
            "args": [1, 3],
            "precision": "decimal",
            "scale": 2
        }))
        .unwrap();
        assert_eq!(decimal_divide.as_f64().unwrap(), 0.33);

        let decimal_round = eval_math(&json!({
            "op": "round",
            "args": ["1.235"],
            "precision": "decimal",
            "scale": 2
        }))
        .unwrap();
        assert_eq!(decimal_round.as_f64().unwrap(), 1.24);

        let decimal_compare = eval_math(&json!({
            "op": "compare",
            "args": ["0.001", "0.002"],
            "precision": "decimal"
        }))
        .unwrap();
        assert_eq!(decimal_compare, json!(-1));

        let integer_add = eval_math(&json!({
            "op": "add",
            "args": [2, 3],
            "precision": "integer"
        }))
        .unwrap();
        assert_eq!(integer_add, json!(5));

        let integer_divide = eval_math(&json!({
            "op": "divide",
            "args": [5, 2],
            "precision": "integer"
        }))
        .unwrap();
        assert_eq!(integer_divide, json!(3));

        let integer_rounded = eval_math(&json!({
            "op": "add",
            "args": ["1.4", "1.4"],
            "precision": "integer"
        }))
        .unwrap();
        assert_eq!(integer_rounded, json!(3));

        let invalid = eval_math(&json!({
            "op": "add",
            "args": ["not-a-number"],
            "precision": "decimal"
        }))
        .unwrap_err();
        assert!(invalid.to_string().contains("math_invalid_number"), "{invalid}");

        let div_zero = eval_math(&json!({
            "op": "divide",
            "args": [1, 0],
            "precision": "decimal"
        }))
        .unwrap_err();
        assert!(div_zero.to_string().contains("division_by_zero"), "{div_zero}");

        let float_default = eval_math(&json!({
            "op": "add",
            "args": [2, 3]
        }))
        .unwrap();
        assert_eq!(float_default, json!(5.0));
    }

    #[test]
    fn random_supports_integer_float_boolean_and_pick() {
        for _ in 0..32 {
            let value = eval_random(&json!({"op": "integer", "min": 3, "max": 5})).unwrap();
            let number = value.as_i64().unwrap();
            assert!((3..=5).contains(&number));
        }
        assert_eq!(
            eval_random(&json!({"op": "integer", "min": 7, "max": 7})).unwrap(),
            json!(7)
        );
        for _ in 0..16 {
            let value = eval_random(&json!({"op": "float", "min": 0.5, "max": 1.5})).unwrap();
            let number = value.as_f64().unwrap();
            assert!((0.5..1.5).contains(&number));
        }
        assert!(eval_random(&json!({"op": "boolean"})).unwrap().is_boolean());
        for _ in 0..16 {
            let value = eval_random(&json!({
                "op": "pick",
                "items": ["a", "b", "c"]
            }))
            .unwrap();
            assert!(["a", "b", "c"].contains(&value.as_str().unwrap()));
        }
        assert!(eval_random(&json!({"op": "integer", "min": 5, "max": 1})).is_err());
        assert!(eval_random(&json!({"op": "pick", "items": []})).is_err());
    }

    #[tokio::test]
    async fn format_uses_execution_context_locale_and_timezone() {
        let ast_value = json!({
            "schemaVersion": "1.0",
            "nodes": [{
                "id": "cmd",
                "type": "expose-command",
                "config": { "name": "when" },
                "children": [
                    {
                        "id": "fmt",
                        "type": "format",
                        "config": {
                            "value": "2027-01-01T00:30:00Z",
                            "asType": "date",
                            "as": "formatted"
                        }
                    },
                    {
                        "id": "reply",
                        "type": "reply-local",
                        "config": { "body": "{{ctx.vars.formatted}}" }
                    }
                ]
            }]
        });
        let ast = parse_ast(&ast_value, 100, 10).unwrap();
        let host = TestHost::default();
        let mut ctx = default_context(
            json!({}),
            json!({}),
            json!({"roles": ["member"]}),
            "r".into(),
            None,
            Some("fr-FR".into()),
            Some("UTC".into()),
        );
        let mut interp = Interpreter::new(100);
        interp
            .run_nodes(&ast.nodes[0].children, &mut ctx, &host, false)
            .await
            .unwrap();
        assert_eq!(ctx.vars["formatted"], json!("1 janv. 2027"));
    }

    #[test]
    fn format_supports_locale_numbers_currency_percent_and_lists() {
        let en_number = format_value(&json!(1234567.89), "number", &json!({}), Some("en-US"), None).unwrap();
        assert_eq!(en_number, "1,234,567.89");
        let fr_number = format_value(&json!(1234567.89), "number", &json!({}), Some("fr-FR"), None).unwrap();
        assert_eq!(fr_number, "1\u{202f}234\u{202f}567,89");

        let fr_currency = format_value(
            &json!(1234.5),
            "currency",
            &json!({"options": {"currency": "EUR"}}),
            Some("fr-FR"),
            None,
        )
        .unwrap();
        assert_eq!(fr_currency, "1\u{202f}234,50 €");

        let en_percent = format_value(&json!(0.126), "percent", &json!({}), Some("en-US"), None).unwrap();
        assert_eq!(en_percent, "13%");

        let en_list = format_value(
            &json!(["a", "b", "c"]),
            "list",
            &json!({}),
            Some("en-US"),
            None,
        )
        .unwrap();
        assert_eq!(en_list, "a, b, and c");
        let fr_list = format_value(
            &json!(["a", "b", "c"]),
            "list",
            &json!({}),
            Some("fr-FR"),
            None,
        )
        .unwrap();
        assert_eq!(fr_list, "a, b et c");
    }

    #[test]
    fn format_supports_timezone_and_locale_dates_times() {
        let value = json!("2027-01-01T00:30:00Z");
        let date = format_value(
            &value,
            "date",
            &json!({"timezone": "America/New_York"}),
            Some("en-US"),
            None,
        )
        .unwrap();
        assert_eq!(date, "Dec 31, 2026");
        let time = format_value(
            &value,
            "time",
            &json!({"timezone": "America/New_York"}),
            Some("en-US"),
            None,
        )
        .unwrap();
        assert_eq!(time, "19:30:00");
        let datetime = format_value(
            &value,
            "datetime",
            &json!({"timezone": "America/New_York"}),
            Some("en-US"),
            None,
        )
        .unwrap();
        assert_eq!(datetime, "Dec 31, 2026, 19:30:00");
        let fr_date = format_value(
            &value,
            "date",
            &json!({"timezone": "UTC"}),
            Some("fr-FR"),
            None,
        )
        .unwrap();
        assert_eq!(fr_date, "1 janv. 2027");
        let invalid = format_value(
            &value,
            "date",
            &json!({"timezone": "Not/AZone"}),
            Some("en-US"),
            None,
        );
        assert!(invalid.is_err());
    }
    #[tokio::test]
    async fn enforces_granted_capabilities_before_primitive_execution() {
        let ast_value = json!({
            "schemaVersion": "1.0",
            "nodes": [{
                "id": "cmd",
                "type": "expose-command",
                "config": { "name": "save" },
                "children": [{
                    "id": "store",
                    "type": "keyed-store",
                    "config": {
                        "op": "put",
                        "scope": "bot",
                        "namespace": "kv",
                        "key": "k",
                        "value": "v"
                    }
                }]
            }]
        });
        let ast = parse_ast(&ast_value, 100, 10).unwrap();
        let host = TestHost::default();
        let mut ctx = default_context(
            json!({}),
            json!({}),
            json!({"roles": ["member"]}),
            "r".into(),
            None,
            None,
            None,
        );
        ctx.granted_capabilities = Some(vec!["read_commands".into()]);
        let mut interp = Interpreter::new(100);
        let denied = interp
            .run_nodes(&ast.nodes[0].children, &mut ctx, &host, false)
            .await
            .unwrap_err();
        assert!(matches!(denied, ExecError::CapabilityDenied(_)), "{denied}");

        ctx.granted_capabilities = Some(vec!["read_commands".into(), "manage_state".into()]);
        interp
            .run_nodes(&ast.nodes[0].children, &mut ctx, &host, false)
            .await
            .unwrap();
        assert_eq!(host.state.lock().unwrap().get("k"), Some(&json!("v")));
    }


    async fn run_command_children(children: Value, host: &TestHost, vars: &mut Value) -> Result<RunOutcome, ExecError> {
        let ast_value = json!({
            "schemaVersion": "1.0",
            "nodes": [{
                "id": "cmd",
                "type": "expose-command",
                "config": {"name": "run"},
                "children": children
            }]
        });
        let ast = parse_ast(&ast_value, 200, 16).expect("ast parses");
        let mut ctx = default_context(
            json!({}),
            json!({}),
            json!({"id": "u1", "roles": ["owner"]}),
            "room_1".into(),
            None,
            None,
            None,
        );
        for (key, value) in vars.as_object().cloned().unwrap_or_default() {
            ctx.vars.insert(key, value);
        }
        let mut interp = Interpreter::new(500);
        interp.run_nodes(&ast.nodes[0].children, &mut ctx, host, false).await
    }

    #[tokio::test]
    async fn promoted_primitives_execute_deterministically() {
        let host = TestHost::default();

        // Threshold hysteresis + reset.
        let mut vars = json!({});
        let outcome = run_command_children(json!([
            {"id": "t1", "type": "threshold", "config": {"value": 9, "threshold": 8, "hysteresis": 2, "resetBelow": 5, "key": "metric"}},
            {"id": "t2", "type": "threshold", "config": {"value": 6, "threshold": 8, "hysteresis": 2, "resetBelow": 5, "key": "metric"}},
            {"id": "t3", "type": "threshold", "config": {"value": 5, "threshold": 8, "hysteresis": 2, "resetBelow": 5, "key": "metric"}}
        ]), &host, &mut vars).await.unwrap();
        assert_eq!(outcome.result["triggered"], false);
        assert_eq!(host.state.lock().unwrap()["metric"], json!(false));

        // Loop bound + child execution.
        let outcome = run_command_children(json!([
            {"id": "loop", "type": "loop", "config": {"maxIterations": 3}, "children": [
                {"id": "avg", "type": "compute", "config": {"op": "average", "args": [2, 4, 6]}}
            ]}
        ]), &host, &mut vars).await.unwrap();
        assert_eq!(outcome.result, json!({"iterations": 3, "result": 4.0}));

        // Phase state machine transitions.
        let outcome = run_command_children(json!([
            {"id": "p1", "type": "phase", "config": {"key": "game", "initial": "idle", "event": "boot", "transitions": {"idle": {"boot": "running"}}}},
            {"id": "p2", "type": "phase", "config": {"key": "game", "initial": "idle", "event": "stop", "transitions": {"running": {"stop": "done"}}}}
        ]), &host, &mut vars).await.unwrap();
        assert_eq!(outcome.result, json!({"phase": "done", "previous": "running", "changed": true}));
        assert_eq!(host.state.lock().unwrap()["game"], json!("done"));

        // State query prefix + filter + limit.
        host.state.lock().unwrap().insert("alpha".into(), json!({"status": "ok", "n": 1}));
        host.state.lock().unwrap().insert("beta".into(), json!({"status": "skip", "n": 2}));
        host.state.lock().unwrap().insert("alpine".into(), json!({"status": "ok", "n": 3}));
        let outcome = run_command_children(json!([
            {"id": "query", "type": "state-query", "config": {"scope": "bot", "namespace": "main", "prefix": "al", "filter": {"status": "ok"}, "limit": 1}}
        ]), &host, &mut vars).await.unwrap();
        assert_eq!(outcome.result.as_array().unwrap().len(), 1);
        assert_eq!(outcome.result[0]["key"], "alpha");

        // Seeded generate is stable and bounded.
        let a = run_command_children(json!([
            {"id": "gen", "type": "generate", "config": {"op": "integer", "seed": "seed-1", "min": 1, "max": 10}}
        ]), &host, &mut vars).await.unwrap().result;
        let b = run_command_children(json!([
            {"id": "gen", "type": "generate", "config": {"op": "integer", "seed": "seed-1", "min": 1, "max": 10}}
        ]), &host, &mut vars).await.unwrap().result;
        assert_eq!(a, b);
        assert!((1..=10).contains(&a.as_i64().unwrap()));
        let pick = run_command_children(json!([
            {"id": "gen", "type": "generate", "config": {"op": "pick", "seed": "seed-2", "items": ["x", "y", "z"]}}
        ]), &host, &mut vars).await.unwrap().result;
        assert!(["x", "y", "z"].contains(&pick.as_str().unwrap()));

        // Compute aggregates.
        for (op, expected) in [("sum", 6.0), ("min", 1.0), ("max", 3.0), ("average", 2.0)] {
            let result = run_command_children(json!([
                {"id": "calc", "type": "compute", "config": {"op": op, "args": [1, 2, 3]}}
            ]), &host, &mut vars).await.unwrap().result;
            assert_eq!(result.as_f64().unwrap(), expected, "compute {op}");
        }

        // OAuth token reads stored setting and fails clearly when absent.
        let mut oauth_vars = json!({});
        let missing = run_command_children(json!([
            {"id": "oauth", "type": "oauth-token", "config": {"settingKey": "provider_token", "provider": "github", "scope": "bot"}}
        ]), &host, &mut oauth_vars).await;
        assert!(missing.is_err());
        host.state.lock().unwrap().insert("provider_token".into(), json!("tok-123"));
        let outcome = run_command_children(json!([
            {"id": "oauth", "type": "oauth-token", "config": {"settingKey": "provider_token", "provider": "github", "scope": "bot"}}
        ]), &host, &mut oauth_vars).await.unwrap();
        assert_eq!(outcome.result["accessToken"], "tok-123");

        // Calendar checks weekday/weekend/holiday rules.
        let business = run_command_children(json!([
            {"id": "cal", "type": "calendar-check", "config": {"date": "2027-01-04", "holidays": ["2027-01-01"]}}
        ]), &host, &mut vars).await.unwrap().result;
        assert_eq!(business, json!({"date": "2027-01-04", "weekday": 0, "isBusinessDay": true}));
        let holiday = run_command_children(json!([
            {"id": "cal", "type": "calendar-check", "config": {"date": "2027-01-01", "holidays": ["2027-01-01"]}}
        ]), &host, &mut vars).await.unwrap().result;
        assert_eq!(holiday["isBusinessDay"], false);
        let weekend = run_command_children(json!([
            {"id": "cal", "type": "calendar-check", "config": {"date": "2027-01-02"}}
        ]), &host, &mut vars).await.unwrap().result;
        assert_eq!(weekend["isBusinessDay"], false);

        // Multi-source reconcile reports disagreement with request URLs.
        let reconcile = run_command_children(json!([
            {"id": "reconcile", "type": "multi-source-reconcile", "config": {"urls": ["https://a.example/data", "https://b.example/data"]}}
        ]), &host, &mut vars).await.unwrap().result;
        assert_eq!(reconcile["agree"], false);
        assert_eq!(reconcile["count"], 2);
        assert_eq!(reconcile["results"][0]["body"], "https://a.example/data");

        // Stream subscription returns a stable registration record.
        let stream = run_command_children(json!([
            {"id": "stream", "type": "stream-subscribe", "config": {"streamId": "updates", "filter": {"room": "room_1"}}}
        ]), &host, &mut vars).await.unwrap().result;
        assert_eq!(stream["streamId"], "updates");
        assert_eq!(stream["subscribed"], true);
        assert_eq!(stream["filter"]["room"], "room_1");
    }
}
