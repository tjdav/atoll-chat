use serde_json::{json, Value};

#[derive(Debug, Clone, Copy)]
pub struct PrimitiveEntry {
    pub id: &'static str,
    pub kind: &'static str,
    pub label: &'static str,
    pub description: &'static str,
    pub capabilities: &'static [&'static str],
    pub status: &'static str,
    pub rationale: Option<&'static str>,
}

pub const PRIMITIVES: &[PrimitiveEntry] = &[
    PrimitiveEntry { id: "expose-command", kind: "trigger", label: "Expose command", description: "Declares a command/action handler.", capabilities: &["read_commands"], status: "normative", rationale: None },
    PrimitiveEntry { id: "watch-pattern", kind: "trigger", label: "Watch pattern", description: "Runs when a room message matches a pattern.", capabilities: &["read_content"], status: "normative", rationale: None },
    PrimitiveEntry { id: "schedule-task", kind: "trigger", label: "Schedule task", description: "Declares recurring/one-shot/interval timer.", capabilities: &["manage_schedules"], status: "normative", rationale: None },
    PrimitiveEntry { id: "webhook-receive", kind: "trigger", label: "Webhook receive", description: "Handles server-hosted webhook events.", capabilities: &["receive_webhooks"], status: "normative", rationale: None },
    PrimitiveEntry { id: "on-timer", kind: "trigger", label: "On timer", description: "Handles named timer events.", capabilities: &["manage_schedules"], status: "normative", rationale: None },
    PrimitiveEntry { id: "session-event", kind: "trigger", label: "Session event", description: "Handles session lifecycle events.", capabilities: &["manage_sessions"], status: "normative", rationale: None },
    PrimitiveEntry { id: "branch", kind: "control", label: "Branch", description: "Declarative condition branching.", capabilities: &[], status: "normative", rationale: None },
    PrimitiveEntry { id: "interlock", kind: "control", label: "Interlock", description: "Safety gate condition.", capabilities: &[], status: "normative", rationale: None },
    PrimitiveEntry { id: "retry", kind: "control", label: "Retry", description: "Bounded retry wrapper.", capabilities: &[], status: "normative", rationale: None },
    PrimitiveEntry { id: "try", kind: "control", label: "Try", description: "Error port wrapper.", capabilities: &[], status: "normative", rationale: None },
    PrimitiveEntry { id: "lock", kind: "control", label: "Lock", description: "Server-side lease lock.", capabilities: &["manage_state"], status: "normative", rationale: None },
    PrimitiveEntry { id: "transform", kind: "control", label: "Transform", description: "Pure data reshaping.", capabilities: &[], status: "normative", rationale: None },
    PrimitiveEntry { id: "sleep", kind: "control", label: "Sleep", description: "Short suspension up to 5 seconds.", capabilities: &[], status: "normative", rationale: None },
    PrimitiveEntry { id: "keyed-store", kind: "state", label: "Keyed store", description: "Scoped state read/write/delete/list/transaction.", capabilities: &["manage_state"], status: "normative", rationale: None },
    PrimitiveEntry { id: "settings-read", kind: "state", label: "Settings read", description: "Reads a declared setting.", capabilities: &["manage_state"], status: "normative", rationale: None },
    PrimitiveEntry { id: "settings-write", kind: "state", label: "Settings write", description: "Writes a declared setting.", capabilities: &["manage_state"], status: "normative", rationale: None },
    PrimitiveEntry { id: "math", kind: "state", label: "Math", description: "Exact arithmetic operations.", capabilities: &[], status: "normative", rationale: None },
    PrimitiveEntry { id: "dedup", kind: "state", label: "Dedup", description: "Atomic seen-before check.", capabilities: &["manage_state"], status: "normative", rationale: None },
    PrimitiveEntry { id: "history-read", kind: "state", label: "History read", description: "Fetches/decrypts room history from grant time.", capabilities: &["read_history"], status: "normative", rationale: None },
    PrimitiveEntry { id: "format", kind: "state", label: "Format", description: "Locale-aware formatting.", capabilities: &[], status: "normative", rationale: None },
    PrimitiveEntry { id: "lookup-user", kind: "state", label: "Lookup user", description: "Resolves user public info.", capabilities: &["read_metadata"], status: "normative", rationale: None },
    PrimitiveEntry { id: "check-role", kind: "state", label: "Check role", description: "Evaluates signed actor roles.", capabilities: &[], status: "normative", rationale: None },
    PrimitiveEntry { id: "ledger-append", kind: "state", label: "Ledger append", description: "Appends hash-chained encrypted ledger entry.", capabilities: &["manage_state"], status: "normative", rationale: None },
    PrimitiveEntry { id: "post-response", kind: "action", label: "Post response", description: "Posts encrypted room message.", capabilities: &["post_message"], status: "normative", rationale: None },
    PrimitiveEntry { id: "post-attachment", kind: "action", label: "Post attachment", description: "Uploads/posts encrypted attachment.", capabilities: &["post_attachment", "post_message"], status: "normative", rationale: None },
    PrimitiveEntry { id: "reply-local", kind: "action", label: "Reply local", description: "Produces durable local command result.", capabilities: &["read_commands"], status: "normative", rationale: None },
    PrimitiveEntry { id: "send-local", kind: "action", label: "Send local", description: "Sends local message to owner inbox.", capabilities: &["send_direct_messages"], status: "normative", rationale: None },
    PrimitiveEntry { id: "send-direct-message", kind: "action", label: "Send direct message", description: "Sends encrypted DM to user.", capabilities: &["send_direct_messages"], status: "normative", rationale: None },
    PrimitiveEntry { id: "publish-surface", kind: "action", label: "Publish surface", description: "Publishes encrypted surface snapshot/overlays.", capabilities: &["manage_surfaces"], status: "normative", rationale: None },
    PrimitiveEntry { id: "edit-message", kind: "action", label: "Edit message", description: "Edits own bot message.", capabilities: &["edit_message", "read_content"], status: "normative", rationale: None },
    PrimitiveEntry { id: "delete-message", kind: "action", label: "Delete message", description: "Deletes own bot message.", capabilities: &["delete_message", "read_content"], status: "normative", rationale: None },
    PrimitiveEntry { id: "react", kind: "action", label: "React", description: "Adds/removes a reaction.", capabilities: &["post_reaction", "read_content"], status: "normative", rationale: None },
    PrimitiveEntry { id: "queue-for-operator", kind: "action", label: "Queue for operator", description: "Encrypts payload to operators and suspends.", capabilities: &["use_operator_queue"], status: "normative", rationale: None },
    PrimitiveEntry { id: "manage-session", kind: "action", label: "Manage session", description: "Creates/joins/leaves room sessions.", capabilities: &["manage_sessions"], status: "normative", rationale: None },
    PrimitiveEntry { id: "http-fetch", kind: "integration", label: "HTTP fetch", description: "Outbound HTTP through server proxy.", capabilities: &["network_http"], status: "normative", rationale: None },
    PrimitiveEntry { id: "llm-complete", kind: "integration", label: "LLM complete", description: "Calls platform LLM proxy.", capabilities: &["use_llm"], status: "normative", rationale: None },
    PrimitiveEntry { id: "await-ack", kind: "integration", label: "Await ack", description: "Registers pending ack and suspends.", capabilities: &[], status: "normative", rationale: None },
    PrimitiveEntry { id: "threshold", kind: "control", label: "Threshold", description: "Reserved threshold watcher.", capabilities: &["manage_state", "manage_schedules"], status: "reserved", rationale: Some("Composable from schedule-task + keyed-store + branch.") },
    PrimitiveEntry { id: "loop", kind: "control", label: "Loop", description: "Reserved bounded iteration.", capabilities: &[], status: "reserved", rationale: Some("Await bounds/ergonomics evidence.") },
    PrimitiveEntry { id: "phase", kind: "control", label: "Phase", description: "Reserved named state machine.", capabilities: &["manage_state"], status: "reserved", rationale: Some("Composable from keyed-store + branch.") },
    PrimitiveEntry { id: "state-query", kind: "state", label: "State query", description: "Reserved filtered state query.", capabilities: &["manage_state"], status: "reserved", rationale: Some("Prefix/list covers core; query grammar needs design.") },
    PrimitiveEntry { id: "generate", kind: "state", label: "Generate", description: "Reserved deterministic generator.", capabilities: &[], status: "reserved", rationale: Some("Needs registered generator catalog.") },
    PrimitiveEntry { id: "compute", kind: "integration", label: "Compute", description: "Reserved solver/compute service.", capabilities: &[], status: "reserved", rationale: Some("Needs hosted sandbox compute service.") },
    PrimitiveEntry { id: "oauth-token", kind: "integration", label: "OAuth token", description: "Reserved OAuth provider flow/token refresh helper.", capabilities: &[], status: "reserved", rationale: Some("Requires provider policy and token handling design.") },
    PrimitiveEntry { id: "calendar-check", kind: "state", label: "Calendar check", description: "Reserved market/business calendar lookup.", capabilities: &[], status: "reserved", rationale: Some("Requires server calendar registry.") },
    PrimitiveEntry { id: "multi-source-reconcile", kind: "integration", label: "Multi-source reconcile", description: "Reserved multi-source fetch/compare policy.", capabilities: &["network_http"], status: "reserved", rationale: Some("Composable via http-fetch/branch; needs policy/backpressure design.") },
    PrimitiveEntry { id: "stream-subscribe", kind: "integration", label: "Stream subscribe", description: "Reserved streaming telemetry/event subscription.", capabilities: &[], status: "reserved", rationale: Some("Requires stream transport and backpressure design.") },
    PrimitiveEntry { id: "device-command", kind: "integration", label: "Device command", description: "Deferred IoT device command primitive.", capabilities: &[], status: "deferred", rationale: Some("Device actor/ownership/scope model is reserved; outside v1 domain.") },
    PrimitiveEntry { id: "device-telemetry", kind: "integration", label: "Device telemetry", description: "Deferred IoT device telemetry primitive.", capabilities: &[], status: "deferred", rationale: Some("Device actor/ownership/scope model is reserved; outside v1 domain.") },
];

pub fn recipe_library() -> Vec<Value> {
    vec![magic_8_ball(), echo_command(), echo_operator()]
}

pub fn magic_8_ball() -> Value {
    json!({
        "schemaVersion": "1.0",
        "id": "magic-8-ball",
        "version": "1.0.0",
        "label": "Magic 8-Ball",
        "description": "Answers yes/no and fortune questions with a classic Magic 8-Ball response.",
        "category": "fun",
        "tags": ["fortune", "decision", "fun"],
        "intents": [
            "magic 8 ball",
            "should i do this",
            "will it rain tomorrow",
            "ask the fortune teller",
            "yes or no answer"
        ],
        "kind": "pure",
        "target": "capsule",
        "minRuntimeVersion": "0.1.0",
        "minCatalogVersion": "1.0",
        "capabilities": ["read_commands"],
        "slots": [
            { "name": "openingLine", "type": "string", "question": "Optional opening line before the answer", "required": false, "default": "" }
        ],
        "handlers": {
            "shake": {
                "type": "expose-command",
                "config": { "name": "shake", "description": "Ask the Magic 8-Ball a question", "argsSchema": { "type": "object", "properties": { "question": { "type": "string" } } } },
                "children": [
                    {
                        "type": "reply-local",
                        "config": {
                            "resultType": "text",
                            "body": "Magic 8-Ball says: It is certain."
                        }
                    }
                ]
            }
        },
        "ui": {
            "mode": "generated",
            "surfaces": [{ "id": "main", "kind": "modal", "scope": "room", "slot": "main", "label": "Magic 8-Ball" }],
            "prompt": "A compact Magic 8-Ball panel with an Ask button that emits the shake action."
        },
        "constraints": ["Classic Magic 8-Ball answers only; no network or LLM calls."]
    })
}

pub fn echo_command() -> Value {
    json!({
        "schemaVersion": "1.0",
        "id": "echo-command",
        "version": "1.0.0",
        "label": "Echo Command",
        "description": "Repeats the text supplied to its slash command.",
        "category": "utility",
        "tags": ["echo", "utility"],
        "intents": ["echo a message", "repeat after me", "say this back to me", "copy my text"],
        "kind": "pure",
        "target": "capsule",
        "minRuntimeVersion": "0.1.0",
        "minCatalogVersion": "1.0",
        "capabilities": ["read_commands"],
        "handlers": {
            "echo": {
                "type": "expose-command",
                "config": { "name": "echo", "description": "Echo text", "argsSchema": { "type": "object", "required": ["text"], "properties": { "text": { "type": "string" } } } },
                "children": [
                    {
                        "type": "reply-local",
                        "config": { "resultType": "text", "body": "{{ctx.command.args.text}}" }
                    }
                ]
            }
        },
        "ui": { "mode": "none" }
    })
}

pub fn echo_operator() -> Value {
    json!({
        "schemaVersion": "1.0",
        "id": "echo-operator",
        "version": "1.0.0",
        "label": "Echo Operator",
        "description": "Routes a question to bound human operators and returns the first response.",
        "category": "support",
        "tags": ["operator", "human", "support"],
        "intents": ["talk to a human operator", "ask support for help", "escalate to a person", "human help please"],
        "kind": "operated",
        "target": "capsule",
        "minRuntimeVersion": "0.1.0",
        "minCatalogVersion": "1.0",
        "capabilities": ["read_commands", "use_operator_queue"],
        "operatorPolicy": { "timeout": "never", "routing": "shared" },
        "handlers": {
            "ask": {
                "type": "expose-command",
                "config": { "name": "ask", "description": "Ask a human operator", "argsSchema": { "type": "object", "properties": { "question": { "type": "string" } } } },
                "children": [
                    {
                        "type": "queue-for-operator",
                        "config": { "payload": { "question": "{{ctx.command.args.question}}" }, "timeout": "never" },
                        "ports": {
                            "on_response": [
                                {
                                    "type": "reply-local",
                                    "config": { "resultType": "text", "body": "{{ctx.vars.operator_response.body}}" }
                                }
                            ],
                            "on_timeout": [
                                { "type": "reply-local", "config": { "resultType": "text", "body": "No operator responded in time." } }
                            ]
                        }
                    }
                ]
            }
        },
        "ui": { "mode": "none" }
    })
}

pub fn primitive_entries() -> Vec<Value> {
    PRIMITIVES
        .iter()
        .map(|p| {
            let mut value = json!({
                "schemaVersion": "1.0",
                "id": p.id,
                "version": "1.0.0",
                "status": p.status,
                "kind": p.kind,
                "label": p.label,
                "description": p.description,
                "capabilities": p.capabilities,
                "configSchema": { "type": "object" }
            });
            if let Some(r) = p.rationale {
                value["rationale"] = json!(r);
                value["reservedSeam"] = json!(format!("primitive:{}", p.id));
            }
            value
        })
        .collect()
}

pub fn catalog_json(
    version: &str,
    engine_version: &str,
    capabilities_filter: Option<&[String]>,
    kind_filter: Option<&str>,
) -> Value {
    let primitives: Vec<Value> = primitive_entries()
        .into_iter()
        .filter(|p| {
            kind_filter.map(|k| p["kind"] == k).unwrap_or(true)
        })
        .filter(|p| {
            capabilities_filter
                .map(|caps| {
                    p["capabilities"]
                        .as_array()
                        .map(|arr| arr.iter().any(|c| caps.iter().any(|x| x == c.as_str().unwrap_or(""))))
                        .unwrap_or(false)
                })
                .unwrap_or(true)
        })
        .collect();
    let recipes: Vec<Value> = recipe_library()
        .into_iter()
        .map(recipe_metadata)
        .filter(|r| {
            capabilities_filter
                .map(|caps| {
                    r["capabilities"]
                        .as_array()
                        .map(|arr| arr.iter().all(|c| caps.iter().any(|x| x == c.as_str().unwrap_or(""))))
                        .unwrap_or(true)
                })
                .unwrap_or(true)
        })
        .collect();
    json!({
        "catalogVersion": version,
        "engineVersion": engine_version,
        "primitives": primitives,
        "recipes": recipes
    })
}

pub fn recipe_metadata(recipe: Value) -> Value {
    json!({
        "id": recipe["id"],
        "version": recipe["version"],
        "label": recipe["label"],
        "description": recipe["description"],
        "kind": recipe["kind"],
        "category": recipe["category"],
        "tags": recipe["tags"],
        "capabilities": recipe["capabilities"],
        "slots": recipe["slots"],
        "operatorPolicy": recipe["operatorPolicy"],
        "ui": recipe["ui"]
    })
}
