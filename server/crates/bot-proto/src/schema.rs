//! JSON Schema validation for the bot platform contracts.

use jsonschema::Validator;
use serde_json::Value;
use std::sync::OnceLock;

/// The canonical schema set embedded in this crate.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SchemaKind {
    CapsuleManifest,
    BotAst,
    StatePayload,
    CommandPayload,
    CommandResult,
    CapsuleEvent,
    AssetSlot,
    Recipe,
    Primitive,
}

impl SchemaKind {
    pub const ALL: [SchemaKind; 9] = [
        SchemaKind::CapsuleManifest,
        SchemaKind::BotAst,
        SchemaKind::StatePayload,
        SchemaKind::CommandPayload,
        SchemaKind::CommandResult,
        SchemaKind::CapsuleEvent,
        SchemaKind::AssetSlot,
        SchemaKind::Recipe,
        SchemaKind::Primitive,
    ];

    pub fn name(self) -> &'static str {
        match self {
            SchemaKind::CapsuleManifest => "capsule-manifest",
            SchemaKind::BotAst => "bot-ast",
            SchemaKind::StatePayload => "state-payload",
            SchemaKind::CommandPayload => "command-payload",
            SchemaKind::CommandResult => "command-result",
            SchemaKind::CapsuleEvent => "capsule-event",
            SchemaKind::AssetSlot => "asset-slot",
            SchemaKind::Recipe => "recipe",
            SchemaKind::Primitive => "primitive",
        }
    }

    pub fn source(self) -> &'static str {
        match self {
            SchemaKind::CapsuleManifest => include_str!("../schemas/capsule-manifest.schema.json"),
            SchemaKind::BotAst => include_str!("../schemas/bot-ast.schema.json"),
            SchemaKind::StatePayload => include_str!("../schemas/state-payload.schema.json"),
            SchemaKind::CommandPayload => include_str!("../schemas/command-payload.schema.json"),
            SchemaKind::CommandResult => include_str!("../schemas/command-result.schema.json"),
            SchemaKind::CapsuleEvent => include_str!("../schemas/capsule-event.schema.json"),
            SchemaKind::AssetSlot => include_str!("../schemas/asset-slot.schema.json"),
            SchemaKind::Recipe => include_str!("../schemas/recipe.schema.json"),
            SchemaKind::Primitive => include_str!("../schemas/primitive.schema.json"),
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum SchemaError {
    #[error("invalid schema {schema}: {message}")]
    InvalidSchema { schema: &'static str, message: String },
    #[error("schema validation failed for {schema}: {message}")]
    Validation { schema: &'static str, message: String },
}

static VALIDATORS: OnceLock<[Result<Validator, String>; 9]> = OnceLock::new();

fn validators() -> &'static [Result<Validator, String>; 9] {
    VALIDATORS.get_or_init(|| {
        let docs: Vec<Value> = SchemaKind::ALL
            .iter()
            .map(|kind| {
                serde_json::from_str::<Value>(kind.source())
                    .map_err(|e| format!("failed to parse schema JSON: {e}"))
            })
            .collect::<Result<Vec<_>, _>>()
            .unwrap_or_else(|_| Vec::new());
        if docs.len() != SchemaKind::ALL.len() {
            return std::array::from_fn(|_| Err("failed to parse embedded schemas".to_string()));
        }
        let built: Vec<Result<Validator, String>> = SchemaKind::ALL
            .iter()
            .enumerate()
            .map(|(i, kind)| {
                let mut options = jsonschema::options();
                for (j, doc) in docs.iter().enumerate() {
                    if i == j {
                        continue;
                    }
                    let id = doc
                        .get("$id")
                        .and_then(Value::as_str)
                        .ok_or_else(|| "schema missing $id".to_string())?;
                    let resource = jsonschema::Resource::from_contents(doc.clone())
                        .map_err(|e| format!("invalid schema resource {id}: {e}"))?;
                    options = options.with_resource(id.to_string(), resource);
                }
                options
                    .build(&docs[i])
                    .map_err(|e| format!("{}: {e}", kind.name()))
            })
            .collect();
        built
            .try_into()
            .unwrap_or_else(|_| std::array::from_fn(|_| Err("validator set incomplete".to_string())))
    })
}

fn index(kind: SchemaKind) -> usize {
    match kind {
        SchemaKind::CapsuleManifest => 0,
        SchemaKind::BotAst => 1,
        SchemaKind::StatePayload => 2,
        SchemaKind::CommandPayload => 3,
        SchemaKind::CommandResult => 4,
        SchemaKind::CapsuleEvent => 5,
        SchemaKind::AssetSlot => 6,
        SchemaKind::Recipe => 7,
        SchemaKind::Primitive => 8,
    }
}

/// Validate a JSON value against one of the embedded schemas.
pub fn validate(kind: SchemaKind, value: &Value) -> Result<(), SchemaError> {
    let validator = match &validators()[index(kind)] {
        Ok(v) => v,
        Err(message) => {
            return Err(SchemaError::InvalidSchema {
                schema: kind.name(),
                message: message.clone(),
            })
        }
    };
    if let Some(first) = validator.iter_errors(value).next() {
        return Err(SchemaError::Validation {
            schema: kind.name(),
            message: format!("{} at {}", first, first.instance_path),
        });
    }
    Ok(())
}

/// Parse a JSON string and validate it against a schema.
pub fn validate_str(kind: SchemaKind, json: &str) -> Result<Value, SchemaError> {
    let value: Value = serde_json::from_str(json).map_err(|e| SchemaError::Validation {
        schema: kind.name(),
        message: format!("invalid JSON: {e}"),
    })?;
    validate(kind, &value)?;
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn all_embedded_schemas_compile() {
        for kind in SchemaKind::ALL {
            assert!(validators()[index(kind)].is_ok(), "schema {} should compile", kind.name());
        }
    }

    #[test]
    fn validates_command_payload_and_rejects_unknown_fields() {
        let ok = json!({ "action": "shake", "args": { "question": "will it rain?" } });
        validate(SchemaKind::CommandPayload, &ok).unwrap();
        let bad = json!({ "action": "shake", "unknown": true });
        assert!(validate(SchemaKind::CommandPayload, &bad).is_err());
    }

    #[test]
    fn validates_capsule_event_required_fields() {
        let event = json!({
            "schemaVersion": "1.0",
            "capsuleId": "cap_1",
            "capsuleVersion": "1.0.0",
            "action": "feed",
            "args": { "amount": 1 }
        });
        validate(SchemaKind::CapsuleEvent, &event).unwrap();
        let invalid = json!({ "schemaVersion": "1.0", "capsuleId": "cap_1" });
        assert!(validate(SchemaKind::CapsuleEvent, &invalid).is_err());
    }

    #[test]
    fn validates_minimal_capsule_manifest() {
        let manifest = json!({
            "schemaVersion": "1.0",
            "capsuleId": "cap_1",
            "version": "1.0.0",
            "name": "Magic 8 Ball",
            "handle": "magic-8-ball",
            "minRuntimeVersion": "0.1.0",
            "minCatalogVersion": "1.0",
            "capabilities": ["read_commands"],
            "bot": {
                "encrypted": {
                    "alg": "x25519-hkdf-sha256-aes256gcm",
                    "info": "bot-capsule-config-v1",
                    "ephemeralPubkey": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
                    "nonce": "AAAAAAAAAAAAAAAA",
                    "ciphertext": "ciphertext"
                }
            },
            "ui": {
                "componentTag": "x-magic-8-ball",
                "source": "<template id=\"x-magic-8-ball\"></template>"
            },
            "actions": [],
            "assetSlots": [],
            "visibility": "private"
        });
        validate(SchemaKind::CapsuleManifest, &manifest).unwrap();
    }
}


/// Shared schema fixtures used across server/runtime/engine tests.
pub mod fixtures {
    use super::SchemaKind;

    pub struct Fixture {
        pub name: &'static str,
        pub kind: SchemaKind,
        pub json: &'static str,
    }

    pub const VALID: &[Fixture] = &[
        Fixture { name: "command-payload", kind: SchemaKind::CommandPayload, json: include_str!("../fixtures/schema/valid/command-payload.json") },
        Fixture { name: "command-result", kind: SchemaKind::CommandResult, json: include_str!("../fixtures/schema/valid/command-result.json") },
        Fixture { name: "state-payload", kind: SchemaKind::StatePayload, json: include_str!("../fixtures/schema/valid/state-payload.json") },
        Fixture { name: "asset-slot", kind: SchemaKind::AssetSlot, json: include_str!("../fixtures/schema/valid/asset-slot.json") },
        Fixture { name: "capsule-event", kind: SchemaKind::CapsuleEvent, json: include_str!("../fixtures/schema/valid/capsule-event.json") },
        Fixture { name: "bot-ast", kind: SchemaKind::BotAst, json: include_str!("../fixtures/schema/valid/bot-ast.json") },
        Fixture { name: "primitive", kind: SchemaKind::Primitive, json: include_str!("../fixtures/schema/valid/primitive.json") },
        Fixture { name: "recipe", kind: SchemaKind::Recipe, json: include_str!("../fixtures/schema/valid/recipe.json") },
        Fixture { name: "capsule-manifest", kind: SchemaKind::CapsuleManifest, json: include_str!("../fixtures/schema/valid/capsule-manifest.json") },
    ];

    pub const INVALID: &[Fixture] = &[
        Fixture { name: "command-payload", kind: SchemaKind::CommandPayload, json: include_str!("../fixtures/schema/invalid/command-payload.json") },
        Fixture { name: "command-result", kind: SchemaKind::CommandResult, json: include_str!("../fixtures/schema/invalid/command-result.json") },
        Fixture { name: "state-payload", kind: SchemaKind::StatePayload, json: include_str!("../fixtures/schema/invalid/state-payload.json") },
        Fixture { name: "asset-slot", kind: SchemaKind::AssetSlot, json: include_str!("../fixtures/schema/invalid/asset-slot.json") },
        Fixture { name: "capsule-event", kind: SchemaKind::CapsuleEvent, json: include_str!("../fixtures/schema/invalid/capsule-event.json") },
        Fixture { name: "bot-ast", kind: SchemaKind::BotAst, json: include_str!("../fixtures/schema/invalid/bot-ast.json") },
        Fixture { name: "primitive", kind: SchemaKind::Primitive, json: include_str!("../fixtures/schema/invalid/primitive.json") },
        Fixture { name: "recipe", kind: SchemaKind::Recipe, json: include_str!("../fixtures/schema/invalid/recipe.json") },
        Fixture { name: "capsule-manifest", kind: SchemaKind::CapsuleManifest, json: include_str!("../fixtures/schema/invalid/capsule-manifest.json") },
    ];

    #[cfg(test)]
    mod tests {
        use super::*;
        use crate::schema::validate_str;

        #[test]
        fn shared_valid_fixtures_validate() {
            for fixture in VALID {
                validate_str(fixture.kind, fixture.json)
                    .unwrap_or_else(|e| panic!("valid fixture {} rejected: {e}", fixture.name));
            }
        }

        #[test]
        fn shared_invalid_fixtures_are_rejected() {
            for fixture in INVALID {
                assert!(
                    validate_str(fixture.kind, fixture.json).is_err(),
                    "invalid fixture {} should be rejected",
                    fixture.name
                );
            }
        }
    }
}
