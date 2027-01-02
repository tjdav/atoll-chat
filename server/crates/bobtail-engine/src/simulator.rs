use crate::error::EngineError;
use async_trait::async_trait;
use bot_runtime::ast::parse_ast;
use bot_runtime::interpreter::{default_context, CommandInvocation, ExecError, Host, Interpreter};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

#[derive(Clone)]
struct StoredState {
    value: Value,
    version: u64,
}

#[derive(Default)]
struct DryRunHost {
    effects: Mutex<Vec<Value>>,
    state: Mutex<HashMap<String, StoredState>>,
    state_ops: Mutex<Vec<Value>>,
    settings: Mutex<HashMap<String, Value>>,
    locks: Mutex<HashSet<String>>,
    deduped: Mutex<HashSet<String>>,
}

fn version_from(op: &Value) -> Option<i64> {
    op.get("ifVersion")
        .or_else(|| op.get("if_version"))
        .and_then(Value::as_i64)
}

fn state_conflict(key: &str, expected: i64, actual: u64) -> ExecError {
    ExecError::Primitive {
        code: "state_version_conflict".into(),
        message: format!(
            "state version conflict for {key}: expected {expected}, current {actual}"
        ),
    }
}

fn host_err(message: &str) -> ExecError {
    ExecError::Primitive {
        code: "dry_run_unsupported".into(),
        message: message.to_string(),
    }
}

#[async_trait]
impl Host for DryRunHost {
    async fn state_get(&self, scope: &str, namespace: &str, key: &str) -> Result<Value, ExecError> {
        let full = format!("{scope}/{namespace}/{key}");
        Ok(self
            .state
            .lock()
            .unwrap()
            .get(&full)
            .map(|entry| entry.value.clone())
            .unwrap_or(Value::Null))
    }
    async fn state_put(
        &self,
        scope: &str,
        namespace: &str,
        key: &str,
        value: Value,
        if_version: Option<i64>,
        _ttl_seconds: Option<i64>,
    ) -> Result<Value, ExecError> {
        let full = format!("{scope}/{namespace}/{key}");
        let mut state = self.state.lock().unwrap();
        let current = state.get(&full).map(|entry| entry.version).unwrap_or(0);
        if let Some(expected) = if_version {
            if expected < 0 || expected as u64 != current {
                return Err(state_conflict(&full, expected, current));
            }
        }
        let version = current + 1;
        state.insert(
            full.clone(),
            StoredState {
                value: value.clone(),
                version,
            },
        );
        drop(state);
        self.state_ops.lock().unwrap().push(json!({
            "op": "put",
            "key": full,
            "value": value,
            "version": version
        }));
        Ok(json!({ "version": version }))
    }
    async fn state_delete(
        &self,
        scope: &str,
        namespace: &str,
        key: &str,
        if_version: Option<i64>,
    ) -> Result<Value, ExecError> {
        let full = format!("{scope}/{namespace}/{key}");
        let mut state = self.state.lock().unwrap();
        let current = state.get(&full).map(|entry| entry.version).unwrap_or(0);
        if let Some(expected) = if_version {
            if expected < 0 || expected as u64 != current {
                return Err(state_conflict(&full, expected, current));
            }
        }
        let deleted = state.remove(&full).is_some();
        drop(state);
        self.state_ops.lock().unwrap().push(json!({
            "op": "delete",
            "key": full,
            "deleted": deleted
        }));
        Ok(json!({ "deleted": deleted }))
    }
    async fn state_list(
        &self,
        scope: &str,
        namespace: &str,
        prefix: Option<&str>,
        limit: i64,
    ) -> Result<Value, ExecError> {
        let base = format!("{scope}/{namespace}/");
        let limit = limit.max(0) as usize;
        let state = self.state.lock().unwrap();
        let mut entries: Vec<(String, Value, u64)> = state
            .iter()
            .filter_map(|(full, entry)| {
                let key = full.strip_prefix(&base)?;
                if let Some(prefix) = prefix {
                    if !key.starts_with(prefix) {
                        return None;
                    }
                }
                Some((key.to_string(), entry.value.clone(), entry.version))
            })
            .collect();
        entries.sort_by(|a, b| a.0.cmp(&b.0));
        entries.truncate(limit);
        Ok(Value::Array(
            entries
                .into_iter()
                .map(|(key, value, version)| {
                    json!({ "key": key, "value": value, "version": version })
                })
                .collect(),
        ))
    }
    async fn state_transaction(&self, ops: Vec<Value>) -> Result<Value, ExecError> {
        if ops.is_empty() || ops.len() > 100 {
            return Err(ExecError::Validation(
                "state-transaction requires 1..=100 operations".into(),
            ));
        }
        let mut state = self.state.lock().unwrap();
        let snapshot = state.clone();
        let mut results = Vec::new();
        for op in &ops {
            let op_name = op.get("op").and_then(Value::as_str).unwrap_or("");
            let scope = op.get("scope").and_then(Value::as_str).unwrap_or("");
            let namespace = op.get("namespace").and_then(Value::as_str).unwrap_or("default");
            let key = op.get("key").and_then(Value::as_str).unwrap_or("");
            if scope.is_empty() || key.is_empty() {
                *state = snapshot;
                return Err(ExecError::Validation(
                    "state-transaction operation requires scope and key".into(),
                ));
            }
            let full = format!("{scope}/{namespace}/{key}");
            let current = state.get(&full).map(|entry| entry.version).unwrap_or(0);
            if let Some(expected) = version_from(op) {
                if expected < 0 || expected as u64 != current {
                    *state = snapshot;
                    return Err(state_conflict(&full, expected, current));
                }
            }
            match op_name {
                "put" => {
                    let value = op.get("value").cloned().unwrap_or(Value::Null);
                    let version = current + 1;
                    state.insert(
                        full,
                        StoredState {
                            value,
                            version,
                        },
                    );
                    results.push(json!({
                        "key": key,
                        "namespace": namespace,
                        "version": version
                    }));
                }
                "delete" => {
                    state.remove(&full);
                    results.push(json!({
                        "key": key,
                        "namespace": namespace,
                        "deleted": true
                    }));
                }
                _ => {
                    *state = snapshot;
                    return Err(ExecError::Validation(
                        "state-transaction supports put/delete only".into(),
                    ));
                }
            }
        }
        drop(state);
        self.state_ops
            .lock()
            .unwrap()
            .push(json!({ "op": "transaction", "ops": ops, "results": results.clone() }));
        Ok(json!({ "results": results }))
    }
    async fn get_setting(&self, key: &str, scope_kind: &str, _scope_id: &str) -> Result<Value, ExecError> {
        Ok(self
            .settings
            .lock()
            .unwrap()
            .get(&format!("{scope_kind}:{key}"))
            .cloned()
            .unwrap_or(Value::Null))
    }
    async fn write_setting(&self, key: &str, scope_kind: &str, _scope_id: &str, value: Value) -> Result<Value, ExecError> {
        self.settings
            .lock()
            .unwrap()
            .insert(format!("{scope_kind}:{key}"), value.clone());
        self.effects
            .lock()
            .unwrap()
            .push(json!({"type":"setting_write","key":key,"value":value}));
        Ok(json!({"ok": true}))
    }
    async fn post_message(&self, room_id: &str, text: &str, ct: &str, rt: Option<&str>) -> Result<Value, ExecError> {
        self.effects.lock().unwrap().push(json!({
            "type": "room_message",
            "roomId": room_id,
            "text": text,
            "contentType": ct,
            "replyTo": rt
        }));
        Ok(json!({"messageId":"preview_msg"}))
    }
    async fn upload_attachment(&self, _r: &str, _m: &str, _f: &str, _c: Option<&str>, _d: Value) -> Result<Value, ExecError> {
        Err(host_err("attachment upload is not executed in dry-run"))
    }
    async fn submit_command_result(&self, command_id: &str, payload: Value) -> Result<Value, ExecError> {
        self.effects.lock().unwrap().push(json!({
            "type":"command_result","commandId":command_id,"payload":payload
        }));
        Ok(json!({"commandId": command_id}))
    }
    async fn send_user_message(&self, target: &str, recipient: Option<&str>, payload: Value) -> Result<Value, ExecError> {
        self.effects.lock().unwrap().push(json!({
            "type":"user_message","target":target,"recipient":recipient,"payload":payload
        }));
        Ok(json!({"messageId":"preview_user_message"}))
    }
    async fn publish_surface(&self, surface_id: &str, payload: Value) -> Result<Value, ExecError> {
        self.effects.lock().unwrap().push(json!({
            "type":"surface","surfaceId":surface_id,"payload":payload
        }));
        Ok(json!({"surfaceId": surface_id}))
    }
    async fn edit_message(&self, message_id: &str, text: &str) -> Result<Value, ExecError> {
        self.effects.lock().unwrap().push(json!({"type":"edit_message","messageId":message_id,"text":text}));
        Ok(json!({"ok": true}))
    }
    async fn delete_message(&self, message_id: &str) -> Result<Value, ExecError> {
        self.effects.lock().unwrap().push(json!({"type":"delete_message","messageId":message_id}));
        Ok(json!({"ok": true}))
    }
    async fn react(&self, message_id: &str, emoji: &str, op: &str) -> Result<Value, ExecError> {
        self.effects.lock().unwrap().push(json!({"type":"reaction","messageId":message_id,"emoji":emoji,"op":op}));
        Ok(json!({"ok": true}))
    }
    async fn history_read(&self, room_id: &str, limit: i64, filters: Value) -> Result<Value, ExecError> {
        self.effects.lock().unwrap().push(json!({
            "type": "history_read_skipped",
            "roomId": room_id,
            "limit": limit,
            "filters": filters
        }));
        Ok(json!([]))
    }
    async fn lookup_user(&self, id: &str) -> Result<Value, ExecError> {
        Ok(json!({
            "userId": id,
            "displayName": Value::Null,
            "roles": [],
            "isBot": false
        }))
    }
    async fn ledger_append(&self, stream_id: &str, entry: Value) -> Result<Value, ExecError> {
        self.effects.lock().unwrap().push(json!({"type":"ledger_append","streamId":stream_id,"entry":entry}));
        Ok(json!({"seq": 1}))
    }
    async fn http_fetch(&self, request: Value) -> Result<Value, ExecError> {
        let url = request.get("url").cloned().unwrap_or(Value::Null);
        self.effects.lock().unwrap().push(json!({
            "type": "http_fetch_skipped",
            "url": url
        }));
        Ok(json!({"status": 0, "body": {}}))
    }
    async fn llm_complete(&self, request: Value) -> Result<Value, ExecError> {
        self.effects.lock().unwrap().push(json!({
            "type": "llm_call_skipped",
            "prompt": request.get("prompt").cloned().unwrap_or(Value::Null)
        }));
        Ok(json!({
            "text": "(dry-run response)",
            "model": "dry-run",
            "provider": "dry-run",
            "usage": {}
        }))
    }
    async fn queue_for_operator(&self, key: &str, payload: Value, _timeout: Value) -> Result<Value, ExecError> {
        self.effects.lock().unwrap().push(json!({"type":"operator_queue","requestId":key,"payload":payload}));
        Ok(json!({"requestId": key}))
    }
    async fn await_ack(&self, key: &str, _ms: i64) -> Result<Value, ExecError> {
        self.effects.lock().unwrap().push(json!({"type":"await_ack","correlationKey":key}));
        Ok(json!({"ackId": key}))
    }
    async fn manage_session(&self, op: &str, config: Value) -> Result<Value, ExecError> {
        self.effects.lock().unwrap().push(json!({"type":"session","op":op,"config":config}));
        Ok(json!({"sessionId":"preview_session"}))
    }
    async fn create_timer(&self, config: Value) -> Result<Value, ExecError> {
        self.effects.lock().unwrap().push(json!({"type":"timer","config":config}));
        Ok(json!({"timerId":"preview_timer"}))
    }
    async fn acquire_lock(&self, key: &str, _ttl_ms: i64) -> Result<bool, ExecError> {
        Ok(self.locks.lock().unwrap().insert(key.to_string()))
    }
    async fn dedup(&self, key: &str, _ttl_seconds: i64) -> Result<bool, ExecError> {
        Ok(self.deduped.lock().unwrap().insert(key.to_string()))
    }
}

pub async fn simulate_ast(request: &Value) -> Result<Value, EngineError> {
    if request.get("ast").is_none() {
        if let Some(recipe) = request.get("composition").and_then(|c| c.get("recipe")) {
            let ast_value = crate::compiler::build_ast(recipe)?;
            let mut wrapped = request.clone();
            wrapped["ast"] = ast_value;
            if let Some(slots) = request.get("composition").and_then(|c| c.get("slots")) {
                if wrapped.get("args").is_none() {
                    wrapped["args"] = slots.clone();
                }
            }
            return Box::pin(simulate_ast(&wrapped)).await;
        }
    }
    let ast_value = request
        .get("ast")
        .ok_or_else(|| EngineError::Validation("preview requires ast".into()))?;
    let ast = parse_ast(ast_value, 500, 32).map_err(|e| EngineError::Validation(e.to_string()))?;
    let requested_command = request
        .get("command")
        .and_then(Value::as_str)
        .map(str::to_string);
    let args = request.get("args").cloned().unwrap_or_else(|| json!({}));
    let mut selected = None;
    for node in &ast.nodes {
        if node.kind != "expose-command" {
            continue;
        }
        let name = node.config.get("name").and_then(Value::as_str).unwrap_or("");
        if requested_command.as_deref() == Some(name) || requested_command.is_none() {
            selected = Some((name.to_string(), node.children.clone()));
            break;
        }
    }
    if selected.is_none() && requested_command.is_none() {
        if let Some(node) = ast.nodes.first() {
            let name = node
                .config
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or(&node.kind)
                .to_string();
            selected = Some((name, node.children.clone()));
        }
    }
    let Some((trigger_name, nodes)) = selected else {
        return Err(EngineError::Validation(
            "no matching expose-command trigger".into(),
        ));
    };
    let is_command = ast.nodes.iter().any(|node| {
        node.kind == "expose-command"
            && (requested_command.as_deref().is_none()
                || node.config.get("name").and_then(Value::as_str)
                    == requested_command.as_deref())
    });
    let host = DryRunHost::default();
    if let Some(settings) = request
        .get("composition")
        .and_then(|composition| composition.get("recipe"))
        .and_then(|recipe| recipe.get("settings"))
        .and_then(Value::as_array)
    {
        let mut defaults = host.settings.lock().unwrap();
        for setting in settings {
            let key = setting.get("key").and_then(Value::as_str);
            let scope = setting.get("scope").and_then(Value::as_str);
            if let (Some(key), Some(scope), Some(default)) = (key, scope, setting.get("default")) {
                defaults.insert(format!("{scope}:{key}"), default.clone());
            }
        }
    }
    let mut ctx = default_context(
        json!({"id":"bot_preview","version":"preview"}),
        if is_command {
            json!({"id":"evt_preview","type":"bot.command_invoked","payload":{"commandId":"preview_cmd"}})
        } else {
            json!({
                "id": "evt_preview",
                "type": "room.message",
                "payload": {
                    "roomId": "preview_room",
                    "messageId": "preview_message",
                    "senderType": "user",
                    "senderId": "preview_user",
                    "contentType": "application",
                    "text": "preview"
                }
            })
        },
        json!({"kind":"user","id":"preview_user","roles":["owner"],"chain":[]}),
        "preview_room".into(),
        if is_command {
            Some(CommandInvocation {
                command_id: "preview_cmd".into(),
                action: trigger_name.clone(),
                args,
            })
        } else {
            None
        },
        request.get("locale").and_then(Value::as_str).map(str::to_string),
        Some("UTC".into()),
    );
    ctx.request_id = Some("preview_cmd".into());
    let mut interpreter = Interpreter::new(1000);
    let outcome = interpreter
        .run_nodes(&nodes, &mut ctx, &host, false)
        .await
        .map_err(|e| EngineError::Validation(e.to_string()))?;
    Ok(json!({
        "kind": "preview",
        "synthetic": true,
        "sideEffects": false,
        "trigger": trigger_name,
        "result": outcome.result,
        "suspended": outcome.suspended,
        "effects": host.effects.lock().unwrap().clone(),
        "stateDiffs": host.state_ops.lock().unwrap().clone()
    }))
}
