//! Canonical primitive registry shared by the builder engine and runtime.

#[derive(Debug, Clone, Copy)]
pub struct PrimitiveSpec {
    pub id: &'static str,
    pub kind: &'static str,
    pub label: &'static str,
    pub description: &'static str,
    pub capabilities: &'static [&'static str],
    pub status: &'static str,
    pub rationale: Option<&'static str>,
    /// `None` means dynamic port names are allowed (branch cases);
    /// `Some(names)` constrains named ports, including an empty list for none.
    pub allowed_ports: Option<&'static [&'static str]>,
}

pub const PRIMITIVES: &[PrimitiveSpec] = &[
    PrimitiveSpec { id: "expose-command", kind: "trigger", label: "Expose command", description: "Declares a command/action handler.", capabilities: &["read_commands"], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "watch-pattern", kind: "trigger", label: "Watch pattern", description: "Runs when a room message matches a pattern.", capabilities: &["read_content"], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "schedule-task", kind: "trigger", label: "Schedule task", description: "Declares recurring/one-shot/interval timer.", capabilities: &["manage_schedules"], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "webhook-receive", kind: "trigger", label: "Webhook receive", description: "Handles server-hosted webhook events.", capabilities: &["receive_webhooks"], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "on-timer", kind: "trigger", label: "On timer", description: "Handles named timer events.", capabilities: &["manage_schedules"], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "session-event", kind: "trigger", label: "Session event", description: "Handles session lifecycle events.", capabilities: &["manage_sessions"], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "branch", kind: "control", label: "Branch", description: "Declarative condition branching.", capabilities: &[], status: "normative", rationale: None, allowed_ports: None },
    PrimitiveSpec { id: "interlock", kind: "control", label: "Interlock", description: "Safety gate condition.", capabilities: &[], status: "normative", rationale: None, allowed_ports: Some(&["then", "else"]) },
    PrimitiveSpec { id: "retry", kind: "control", label: "Retry", description: "Bounded retry wrapper.", capabilities: &[], status: "normative", rationale: None, allowed_ports: Some(&["on_failure"]) },
    PrimitiveSpec { id: "try", kind: "control", label: "Try", description: "Error port wrapper.", capabilities: &[], status: "normative", rationale: None, allowed_ports: Some(&["on_error"]) },
    PrimitiveSpec { id: "lock", kind: "control", label: "Lock", description: "Server-side lease lock.", capabilities: &["manage_state"], status: "normative", rationale: None, allowed_ports: Some(&["acquired", "busy"]) },
    PrimitiveSpec { id: "transform", kind: "control", label: "Transform", description: "Pure data reshaping.", capabilities: &[], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "sleep", kind: "control", label: "Sleep", description: "Short suspension up to 5 seconds.", capabilities: &[], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "keyed-store", kind: "state", label: "Keyed store", description: "Scoped state read/write/delete/list/transaction.", capabilities: &["manage_state"], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "settings-read", kind: "state", label: "Settings read", description: "Reads a declared setting.", capabilities: &["manage_state"], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "settings-write", kind: "state", label: "Settings write", description: "Writes a declared setting.", capabilities: &["manage_state"], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "math", kind: "state", label: "Math", description: "Exact arithmetic operations.", capabilities: &[], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "dedup", kind: "state", label: "Dedup", description: "Atomic seen-before check.", capabilities: &["manage_state"], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "history-read", kind: "state", label: "History read", description: "Fetches/decrypts room history from grant time.", capabilities: &["read_history"], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "format", kind: "state", label: "Format", description: "Locale-aware formatting.", capabilities: &[], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "lookup-user", kind: "state", label: "Lookup user", description: "Resolves user public info.", capabilities: &["read_metadata"], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "check-role", kind: "state", label: "Check role", description: "Evaluates signed actor roles.", capabilities: &[], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "ledger-append", kind: "state", label: "Ledger append", description: "Appends hash-chained encrypted ledger entry.", capabilities: &["manage_state"], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "post-response", kind: "action", label: "Post response", description: "Posts encrypted room message.", capabilities: &["post_message"], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "post-attachment", kind: "action", label: "Post attachment", description: "Uploads/posts encrypted attachment.", capabilities: &["post_attachment", "post_message"], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "reply-local", kind: "action", label: "Reply local", description: "Produces durable local command result.", capabilities: &["read_commands"], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "send-local", kind: "action", label: "Send local", description: "Sends local message to owner inbox.", capabilities: &["send_direct_messages"], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "send-direct-message", kind: "action", label: "Send direct message", description: "Sends encrypted DM to user.", capabilities: &["send_direct_messages"], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "publish-surface", kind: "action", label: "Publish surface", description: "Publishes encrypted surface snapshot/overlays.", capabilities: &["manage_surfaces"], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "edit-message", kind: "action", label: "Edit message", description: "Edits own bot message.", capabilities: &["edit_message", "read_content"], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "delete-message", kind: "action", label: "Delete message", description: "Deletes own bot message.", capabilities: &["delete_message", "read_content"], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "react", kind: "action", label: "React", description: "Adds/removes a reaction.", capabilities: &["post_reaction", "read_content"], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "queue-for-operator", kind: "action", label: "Queue for operator", description: "Encrypts payload to operators and suspends.", capabilities: &["use_operator_queue"], status: "normative", rationale: None, allowed_ports: Some(&["on_response", "on_timeout"]) },
    PrimitiveSpec { id: "manage-session", kind: "action", label: "Manage session", description: "Creates/joins/leaves room sessions.", capabilities: &["manage_sessions"], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "http-fetch", kind: "integration", label: "HTTP fetch", description: "Outbound HTTP through server proxy.", capabilities: &["network_http"], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "llm-complete", kind: "integration", label: "LLM complete", description: "Calls platform LLM proxy.", capabilities: &["use_llm"], status: "normative", rationale: None, allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "await-ack", kind: "integration", label: "Await ack", description: "Registers pending ack and suspends.", capabilities: &[], status: "normative", rationale: None, allowed_ports: Some(&["on_timeout", "on_received"]) },
    PrimitiveSpec { id: "threshold", kind: "control", label: "Threshold", description: "Reserved threshold watcher.", capabilities: &["manage_state", "manage_schedules"], status: "reserved", rationale: Some("Composable from schedule-task + keyed-store + branch."), allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "loop", kind: "control", label: "Loop", description: "Reserved bounded iteration.", capabilities: &[], status: "reserved", rationale: Some("Await bounds/ergonomics evidence."), allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "phase", kind: "control", label: "Phase", description: "Reserved named state machine.", capabilities: &["manage_state"], status: "reserved", rationale: Some("Composable from keyed-store + branch."), allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "state-query", kind: "state", label: "State query", description: "Reserved filtered state query.", capabilities: &["manage_state"], status: "reserved", rationale: Some("Prefix/list covers core; query grammar needs design."), allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "generate", kind: "state", label: "Generate", description: "Reserved deterministic generator.", capabilities: &[], status: "reserved", rationale: Some("Needs registered generator catalog."), allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "compute", kind: "integration", label: "Compute", description: "Reserved solver/compute service.", capabilities: &[], status: "reserved", rationale: Some("Needs hosted sandbox compute service."), allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "oauth-token", kind: "integration", label: "OAuth token", description: "Reserved OAuth provider flow/token refresh helper.", capabilities: &[], status: "reserved", rationale: Some("Requires provider policy and token handling design."), allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "calendar-check", kind: "state", label: "Calendar check", description: "Reserved market/business calendar lookup.", capabilities: &[], status: "reserved", rationale: Some("Requires server calendar registry."), allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "multi-source-reconcile", kind: "integration", label: "Multi-source reconcile", description: "Reserved multi-source fetch/compare policy.", capabilities: &["network_http"], status: "reserved", rationale: Some("Composable via http-fetch/branch; needs policy/backpressure design."), allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "stream-subscribe", kind: "integration", label: "Stream subscribe", description: "Reserved streaming telemetry/event subscription.", capabilities: &[], status: "reserved", rationale: Some("Requires stream transport and backpressure design."), allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "device-command", kind: "integration", label: "Device command", description: "Deferred IoT device command primitive.", capabilities: &[], status: "deferred", rationale: Some("Device actor/ownership/scope model is reserved; outside v1 domain."), allowed_ports: Some(&[]) },
    PrimitiveSpec { id: "device-telemetry", kind: "integration", label: "Device telemetry", description: "Deferred IoT device telemetry primitive.", capabilities: &[], status: "deferred", rationale: Some("Device actor/ownership/scope model is reserved; outside v1 domain."), allowed_ports: Some(&[]) },
];

pub fn spec_for(id: &str) -> Option<&'static PrimitiveSpec> {
    PRIMITIVES.iter().find(|p| p.id == id)
}

pub fn is_reserved(id: &str) -> bool {
    spec_for(id)
        .map(|p| p.status != "normative")
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn registry_ids_are_unique_and_statuses_are_valid() {
        let mut ids = HashSet::new();
        for spec in PRIMITIVES {
            assert!(ids.insert(spec.id), "duplicate primitive {}", spec.id);
            assert!(matches!(spec.status, "normative" | "reserved" | "deferred"));
            if spec.status != "normative" {
                assert!(spec.rationale.is_some(), "{} missing rationale", spec.id);
            }
            if spec.kind == "trigger" {
                assert_eq!(spec.allowed_ports, Some(&[][..]));
            }
        }
        assert_eq!(PRIMITIVES.iter().filter(|p| p.status == "normative").count(), 37);
        assert_eq!(PRIMITIVES.iter().filter(|p| p.status == "reserved").count(), 10);
        assert_eq!(PRIMITIVES.iter().filter(|p| p.status == "deferred").count(), 2);
    }
}
