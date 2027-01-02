use crate::catalog::{primitive_entries, PRIMITIVES};
use bot_proto::schema::{validate, SchemaKind};
use serde_json::{json, Value};

#[derive(Debug, Clone, serde::Serialize)]
pub struct ValidationError {
    pub code: String,
    pub path: String,
    pub message: String,
}

#[derive(Debug, Default, serde::Serialize)]
pub struct ValidationResult {
    pub valid: bool,
    pub errors: Vec<ValidationError>,
}

impl ValidationResult {
    fn from_errors(errors: Vec<ValidationError>) -> Self {
        Self {
            valid: errors.is_empty(),
            errors,
        }
    }
    pub fn err(code: &str, path: &str, message: impl Into<String>) -> ValidationError {
        ValidationError {
            code: code.to_string(),
            path: path.to_string(),
            message: message.into(),
        }
    }
}

pub fn closure(capabilities: &[String]) -> Result<Vec<String>, ValidationError> {
    let mut out = std::collections::BTreeSet::new();
    for cap in capabilities {
        let mut current = Some(cap.as_str());
        while let Some(c) = current {
            let dep = match c {
                "read_history" => Some("read_content"),
                "post_attachment" => Some("post_message"),
                "post_reaction" | "edit_message" | "delete_message" => Some("read_content"),
                "send_direct_messages" | "use_operator_queue" => Some("read_commands"),
                _ => None,
            };
            if !out.insert(c.to_string()) {
                break;
            }
            current = dep;
        }
    }
    Ok(out.into_iter().collect())
}

fn walk_primitive_instance(value: &Value, errors: &mut Vec<ValidationError>, path: &str) {
    let Some(obj) = value.as_object() else {
        errors.push(ValidationResult::err("invalid_primitive_instance", path, "primitive instance must be an object"));
        return;
    };
    let Some(ty) = obj.get("type").and_then(Value::as_str) else {
        errors.push(ValidationResult::err("missing_primitive_type", path, "primitive instance missing type"));
        return;
    };
    match PRIMITIVES.iter().find(|p| p.id == ty) {
        None => errors.push(ValidationResult::err(
            "unknown_primitive",
            path,
            format!("primitive {ty} is not in the pinned catalog"),
        )),
        Some(p) if p.status != "normative" => errors.push(ValidationResult::err(
            "non_normative_primitive",
            path,
            format!("primitive {ty} is {} and cannot appear in a deployable composition", p.status),
        )),
        Some(p) => {
            let config = obj.get("config").cloned().unwrap_or_else(|| json!({}));
            if let Err(issues) = bot_proto::primitives::validate_config(ty, &config) {
                for issue in issues {
                    errors.push(ValidationResult::err(
                        issue.code,
                        &format!("{path}.config{}", issue.path),
                        issue.message,
                    ));
                }
            }
            if ty == "watch-pattern" {
                if let Some(pattern) = config.get("pattern").and_then(Value::as_str) {
                    if let Some(regex_body) = pattern.strip_prefix("re:") {
                        let blocked = ["\\1", "\\2", "\\3", "\\k<", "(?=", "(?!", "(?<=", "(?<!"]
                            .iter()
                            .any(|marker| regex_body.contains(marker));
                        let compiled = !blocked
                            && regex::RegexBuilder::new(regex_body)
                                .size_limit(1_000_000)
                                .dfa_size_limit(1_000_000)
                                .build()
                                .is_ok();
                        if !compiled {
                            errors.push(ValidationResult::err(
                                "invalid_watch_pattern",
                                &format!("{path}.config.pattern"),
                                "watch-pattern re: expression is invalid or exceeds regex bounds",
                            ));
                        }
                    }
                }
            }
            let child_count = obj
                .get("children")
                .and_then(Value::as_array)
                .map(Vec::len)
                .unwrap_or(0);
            if let Err(issue) = bot_proto::primitives::validate_children(p, child_count) {
                errors.push(ValidationResult::err(
                    issue.code,
                    &format!("{path}.children"),
                    issue.message,
                ));
            }
            if let Some(ports) = obj.get("ports").and_then(Value::as_object) {
                if let Some(allowed) = p.allowed_ports {
                    for name in ports.keys() {
                        if !allowed.contains(&name.as_str()) {
                            errors.push(ValidationResult::err(
                                "port_not_allowed",
                                &format!("{path}.ports.{name}"),
                                format!("port {name} is not allowed for {ty}"),
                            ));
                        }
                    }
                }
            }
        }
    }
    if let Some(children) = obj.get("children").and_then(Value::as_array) {
        for (i, child) in children.iter().enumerate() {
            walk_primitive_instance(child, errors, &format!("{path}.children[{i}]"));
        }
    }
    if let Some(ports) = obj.get("ports").and_then(Value::as_object) {
        for (port, list) in ports {
            if let Some(arr) = list.as_array() {
                for (i, child) in arr.iter().enumerate() {
                    walk_primitive_instance(child, errors, &format!("{path}.ports.{port}[{i}]"));
                }
            } else {
                errors.push(ValidationResult::err(
                    "invalid_port",
                    &format!("{path}.ports.{port}"),
                    "port must be an array of primitives",
                ));
            }
        }
    }
}

fn walk_recipe_handlers(recipe: &Value, errors: &mut Vec<ValidationError>) {
    if let Some(handlers) = recipe.get("handlers").and_then(Value::as_object) {
        for (name, handler) in handlers {
            walk_primitive_instance(handler, errors, &format!("/handlers/{name}"));
        }
    }
    if let Some(commands) = recipe.get("commands").and_then(Value::as_object) {
        for (name, handler) in commands {
            walk_primitive_instance(handler, errors, &format!("/commands/{name}"));
        }
    }
    if let Some(triggers) = recipe.get("triggers").and_then(Value::as_array) {
        for (i, handler) in triggers.iter().enumerate() {
            walk_primitive_instance(handler, errors, &format!("/triggers[{i}]"));
        }
    }
}

fn collect_required(value: &Value, out: &mut Vec<String>) {
    let Some(obj) = value.as_object() else { return };
    if let Some(ty) = obj.get("type").and_then(Value::as_str) {
        if let Some(p) = PRIMITIVES.iter().find(|p| p.id == ty) {
            for c in p.capabilities {
                if !out.iter().any(|x| x == c) {
                    out.push((*c).to_string());
                }
            }
        }
    }
    if let Some(children) = obj.get("children").and_then(Value::as_array) {
        for child in children {
            collect_required(child, out);
        }
    }
    if let Some(ports) = obj.get("ports").and_then(Value::as_object) {
        for list in ports.values() {
            if let Some(arr) = list.as_array() {
                for child in arr {
                    collect_required(child, out);
                }
            }
        }
    }
}

fn required_capabilities(value: &Value, out: &mut Vec<String>) {
    if let Some(handlers) = value.as_object() {
        for handler in handlers.values() {
            collect_required(handler, out);
        }
    } else if let Some(triggers) = value.as_array() {
        for handler in triggers {
            collect_required(handler, out);
        }
    }
}


fn collect_exposed_commands(value: &Value, out: &mut Vec<String>) {
    let Some(obj) = value.as_object() else { return };
    if obj.get("type").and_then(Value::as_str) == Some("expose-command") {
        if let Some(name) = obj
            .get("config")
            .and_then(|config| config.get("name"))
            .and_then(Value::as_str)
        {
            if !out.iter().any(|existing| existing == name) {
                out.push(name.to_string());
            }
        }
    }
    if let Some(children) = obj.get("children").and_then(Value::as_array) {
        for child in children {
            collect_exposed_commands(child, out);
        }
    }
    if let Some(ports) = obj.get("ports").and_then(Value::as_object) {
        for list in ports.values() {
            if let Some(items) = list.as_array() {
                for child in items {
                    collect_exposed_commands(child, out);
                }
            }
        }
    }
}

fn ui_template_allowed_attrs(tag: &str) -> &'static [&'static str] {
    match tag {
        "ui-button" => &["action", "label", "variant", "disabled", "loading", "type"],
        "ui-input" => &[
            "action", "value", "type", "placeholder", "name", "label", "autocomplete",
            "maxlength", "error", "invalid", "required", "disabled", "readonly", "hint",
            "showpasswordlabel", "hidepasswordlabel", "describedbyextra",
        ],
        "ui-textarea" => &["action", "value", "placeholder", "rows", "disabled", "label", "name"],
        "ui-select" => &["action", "options", "value", "placeholder", "disabled", "label", "name"],
        "ui-switch" => &["action", "checked", "label", "disabled", "name"],
        "ui-slider" => &["action", "min", "max", "step", "value", "label", "disabled", "name"],
        "ui-card" => &["variant", "padding"],
        "ui-stack" => &["direction", "gap", "align", "justify"],
        "ui-text" => &["token", "variant", "size", "weight", "tone"],
        "ui-icon" => &["name", "size", "tone", "variant", "label"],
        "ui-image" => &["src", "alt", "ratio", "fit"],
        "ui-divider" => &["label", "orientation"],
        "ui-badge" => &["label", "variant", "tone"],
        "ui-avatar" => &["userid", "user-id", "initials", "label", "src", "alt", "size"],
        "ui-progress" => &["value", "max", "label"],
        _ => &[],
    }
}

fn validate_ui_template_actions(recipe: &Value, errors: &mut Vec<ValidationError>) {
    let Some(ui) = recipe.get("ui") else { return };
    let Some(template) = ui.get("template") else { return };
    if ui.get("mode").and_then(Value::as_str).unwrap_or("none") != "generated" {
        errors.push(ValidationResult::err(
            "ui_template_requires_generated_mode",
            "/ui/template",
            "ui.template requires ui.mode=generated",
        ));
    }
    let mut commands = Vec::new();
    if let Some(handlers) = recipe.get("handlers").and_then(Value::as_object) {
        for handler in handlers.values() {
            collect_exposed_commands(handler, &mut commands);
        }
    }
    if let Some(command_handlers) = recipe.get("commands").and_then(Value::as_object) {
        for handler in command_handlers.values() {
            collect_exposed_commands(handler, &mut commands);
        }
    }
    fn walk(nodes: Option<&Vec<Value>>, commands: &[String], errors: &mut Vec<ValidationError>) {
        let Some(nodes) = nodes else { return };
        for node in nodes {
            let tag = node.get("tag").and_then(Value::as_str).unwrap_or("");
            if tag.starts_with("ui-") {
                let allowed = ui_template_allowed_attrs(tag);
                if let Some(attrs) = node.get("attrs").and_then(Value::as_object) {
                    for name in attrs.keys() {
                        let lower = name.to_ascii_lowercase();
                        let global_permitted = matches!(lower.as_str(), "class" | "id" | "title")
                            || lower.starts_with("aria-")
                            || lower.starts_with("data-");
                        if lower.starts_with("on") || lower == "style" || lower == "slot" || lower == "is" {
                            errors.push(ValidationResult::err(
                                "ui_template_banned_attribute",
                                "/ui/template",
                                format!("attribute '{}' is not allowed in a UI template", name),
                            ));
                        } else if !global_permitted
                            && !allowed.iter().any(|allowed_name| *allowed_name == lower)
                        {
                            errors.push(ValidationResult::err(
                                "ui_template_unknown_attribute",
                                "/ui/template",
                                format!("attribute '{}' is not allowed on <{}>", name, tag),
                            ));
                        }
                    }
                }
                if let Some(action) = node
                    .get("attrs")
                    .and_then(|attrs| attrs.get("action"))
                    .and_then(Value::as_str)
                {
                    if !commands.iter().any(|name| name == action) {
                        errors.push(ValidationResult::err(
                            "ui_action_undeclared",
                            "/ui/template",
                            format!("template action {action} is not exposed by any command"),
                        ));
                    }
                }
            } else if let Some(attrs) = node.get("attrs").and_then(Value::as_object) {
                for name in attrs.keys() {
                    let lower = name.to_ascii_lowercase();
                    if lower.starts_with("on") || lower == "style" || lower == "slot" || lower == "is" {
                        errors.push(ValidationResult::err(
                            "ui_template_banned_attribute",
                            "/ui/template",
                            format!("attribute '{}' is not allowed in a UI template", name),
                        ));
                    } else if !matches!(lower.as_str(), "class" | "id" | "title")
                        && !lower.starts_with("aria-")
                        && !lower.starts_with("data-")
                    {
                        errors.push(ValidationResult::err(
                            "ui_template_unknown_attribute",
                            "/ui/template",
                            format!("attribute '{}' is not allowed on <{}>", name, tag),
                        ));
                    }
                }
            }
            walk(node.get("children").and_then(Value::as_array), commands, errors);
        }
    }
    walk(template.get("nodes").and_then(Value::as_array), &commands, errors);
}

fn validate_recipe_roots(recipe: &Value, errors: &mut Vec<ValidationError>) {
    let kind_of = |value: &Value| -> Option<String> {
        let obj = value.as_object()?;
        let kind = obj.get("type").and_then(Value::as_str)?;
        Some(kind.to_string())
    };
    if let Some(handlers) = recipe.get("handlers").and_then(Value::as_object) {
        for (name, handler) in handlers {
            if let Some(kind) = kind_of(handler) {
                let is_trigger = bot_proto::primitives::spec_for(&kind)
                    .map(|spec| spec.kind == "trigger")
                    .unwrap_or(false);
                if !is_trigger {
                    errors.push(ValidationResult::err(
                        "handler_not_trigger_root",
                        &format!("/handlers/{name}"),
                        format!("handler {name} must be a trigger primitive, got {kind}"),
                    ));
                }
            }
        }
    }
    if let Some(commands) = recipe.get("commands").and_then(Value::as_object) {
        for (name, command) in commands {
            if let Some(kind) = kind_of(command) {
                if kind != "expose-command" {
                    errors.push(ValidationResult::err(
                        "command_not_expose_command",
                        &format!("/commands/{name}"),
                        format!("command {name} must be expose-command, got {kind}"),
                    ));
                }
            }
        }
    }
    if let Some(triggers) = recipe.get("triggers").and_then(Value::as_array) {
        for (index, trigger) in triggers.iter().enumerate() {
            if let Some(kind) = kind_of(trigger) {
                let is_trigger = bot_proto::primitives::spec_for(&kind)
                    .map(|spec| spec.kind == "trigger")
                    .unwrap_or(false);
                if !is_trigger {
                    errors.push(ValidationResult::err(
                        "trigger_not_trigger_root",
                        &format!("/triggers[{index}]"),
                        format!("trigger {index} must be a trigger primitive, got {kind}"),
                    ));
                }
            }
        }
    }
}

pub fn validate_recipe(recipe: &Value) -> ValidationResult {
    let mut errors = Vec::new();
    if let Err(e) = validate(SchemaKind::Recipe, recipe) {
        errors.push(ValidationResult::err("schema_invalid", "/", e.to_string()));
        return ValidationResult::from_errors(errors);
    }
    walk_recipe_handlers(recipe, &mut errors);
    validate_recipe_roots(recipe, &mut errors);
    let mut needed = Vec::new();
    if let Some(handlers) = recipe.get("handlers") {
        required_capabilities(handlers, &mut needed);
    }
    if let Some(commands) = recipe.get("commands") {
        required_capabilities(commands, &mut needed);
    }
    if let Some(triggers) = recipe.get("triggers") {
        required_capabilities(triggers, &mut needed);
    }
    if let Some(ui) = recipe.get("ui") {
        if ui.get("mode").and_then(Value::as_str) == Some("generated") {
            // Generated UI needs action/emit capability ceiling; commands already cover.
        }
    }
    let declared: Vec<String> = recipe
        .get("capabilities")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(Value::as_str).map(str::to_string).collect())
        .unwrap_or_default();
    let closed = match closure(&declared) {
        Ok(c) => c,
        Err(e) => {
            errors.push(e);
            Vec::new()
        }
    };
    for cap in closed.iter().chain(needed.iter()) {
        if !declared.contains(cap) {
            errors.push(ValidationResult::err(
                "capability_ceiling_missing",
                "/capabilities",
                format!("recipe capabilities must include {cap}"),
            ));
        }
    }
    validate_ui_template_actions(recipe, &mut errors);
    if recipe.get("kind").and_then(Value::as_str) == Some("operated") && recipe.get("operatorPolicy").is_none() {
        errors.push(ValidationResult::err(
            "operator_policy_required",
            "/operatorPolicy",
            "operated recipes must declare operatorPolicy",
        ));
    }
    ValidationResult::from_errors(errors)
}

pub fn validate_ast(ast: &Value, max_nodes: usize, max_depth: usize) -> ValidationResult {
    let mut errors = Vec::new();
    if let Err(e) = validate(SchemaKind::BotAst, ast) {
        errors.push(ValidationResult::err("schema_invalid", "/", e.to_string()));
        return ValidationResult::from_errors(errors);
    }
    if let Err(e) = bot_runtime::ast::parse_ast(ast, max_nodes, max_depth) {
        errors.push(ValidationResult::err("ast_invalid", "/", e.to_string()));
    }
    ValidationResult::from_errors(errors)
}

pub fn validate_manifest(manifest: &Value) -> ValidationResult {
    let mut errors = Vec::new();
    if let Err(e) = validate(SchemaKind::CapsuleManifest, manifest) {
        errors.push(ValidationResult::err("schema_invalid", "/", e.to_string()));
    }
    ValidationResult::from_errors(errors)
}

fn ui_static_tag_allowed(tag: &str) -> bool {
    matches!(
        tag,
        "div"
            | "span"
            | "p"
            | "section"
            | "header"
            | "footer"
            | "ul"
            | "li"
            | "label"
            | "ui-button"
            | "ui-input"
            | "ui-textarea"
            | "ui-select"
            | "ui-switch"
            | "ui-slider"
            | "ui-card"
            | "ui-stack"
            | "ui-text"
            | "ui-icon"
            | "ui-image"
            | "ui-divider"
            | "ui-badge"
            | "ui-avatar"
            | "ui-progress"
    )
}

fn find_ui_tag_end(source: &str, start: usize) -> Option<usize> {
    let bytes = source.as_bytes();
    let mut quote: Option<u8> = None;
    let mut index = start;
    while index < bytes.len() {
        let byte = bytes[index];
        if let Some(active) = quote {
            if byte == b'\\' {
                index += 2;
                continue;
            }
            if byte == active {
                quote = None;
            }
        } else if byte == b'"' || byte == b'\'' {
            quote = Some(byte);
        } else if byte == b'>' {
            return Some(index);
        }
        index += 1;
    }
    None
}

fn validate_ui_template_markup(body: &str, errors: &mut Vec<ValidationError>) {
    let bytes = body.as_bytes();
    let mut index = 0usize;
    while index < bytes.len() {
        if bytes[index] != b'<' {
            index += 1;
            continue;
        }
        if body[index..].starts_with("<!--") {
            if let Some(end) = body[index + 4..].find("-->") {
                index += 4 + end + 3;
            } else {
                break;
            }
            continue;
        }
        let Some(end) = find_ui_tag_end(body, index + 1) else {
            errors.push(ValidationResult::err(
                "invalid_template",
                "/ui/template",
                "unterminated tag in UI template",
            ));
            break;
        };
        let raw = &body[index + 1..end];
        if let Some(closing) = raw.strip_prefix('/') {
            if closing.trim().is_empty() {
                errors.push(ValidationResult::err(
                    "invalid_template",
                    "/ui/template",
                    "empty closing tag in UI template",
                ));
            }
            index = end + 1;
            continue;
        }
        let raw = raw.trim();
        let name_end = raw
            .char_indices()
            .find(|(_, c)| c.is_whitespace() || *c == '/' || *c == '>')
            .map(|(idx, _)| idx)
            .unwrap_or(raw.len());
        let tag = raw[..name_end].to_ascii_lowercase();
        if tag.is_empty() {
            errors.push(ValidationResult::err(
                "invalid_template",
                "/ui/template",
                "missing tag name in UI template",
            ));
            index = end + 1;
            continue;
        }
        let allowed_tag = ui_static_tag_allowed(&tag);
        if !allowed_tag {
            errors.push(ValidationResult::err(
                "unsupported_tag",
                "/ui/template",
                format!("tag <{tag}> is not allowed in generated Capsule UI"),
            ));
        }
        let mut rest = &raw[name_end..];
        loop {
            rest = rest.trim_start();
            if rest.is_empty() || rest == "/" {
                break;
            }
            if let Some(stripped) = rest.strip_prefix('/') {
                rest = stripped;
                continue;
            }
            let attr_end = rest
                .char_indices()
                .find(|(_, c)| c.is_whitespace() || *c == '=' || *c == '/')
                .map(|(idx, _)| idx)
                .unwrap_or(rest.len());
            if attr_end == 0 {
                // Avoid stalling on malformed punctuation such as a stray quote.
                rest = &rest[1..];
                continue;
            }
            let attr = rest[..attr_end].to_ascii_lowercase();
            rest = &rest[attr_end..];
            rest = rest.trim_start();
            if let Some(after_eq) = rest.strip_prefix('=') {
                rest = after_eq.trim_start();
                if let Some(quote) = rest.chars().next().filter(|c| *c == '"' || *c == '\'') {
                    let quote_len = quote.len_utf8();
                    rest = &rest[quote_len..];
                    if let Some(close) = rest.find(quote) {
                        rest = &rest[close + quote_len..];
                    } else {
                        rest = "";
                    }
                } else {
                    let value_end = rest
                        .find(|c: char| c.is_whitespace())
                        .unwrap_or(rest.len());
                    rest = &rest[value_end..];
                }
            }
            if attr.starts_with("on") {
                errors.push(ValidationResult::err(
                    "banned_attribute",
                    "/ui/template",
                    format!("inline event handler attribute '{attr}' is not allowed"),
                ));
                continue;
            }
            if attr == "style" {
                errors.push(ValidationResult::err(
                    "banned_attribute",
                    "/ui/template",
                    "inline style attributes are not allowed",
                ));
                continue;
            }
            if attr == "slot" || attr == "is" {
                errors.push(ValidationResult::err(
                    "unsupported_attribute",
                    "/ui/template",
                    format!("attribute '{attr}' is not supported on Capsule UI"),
                ));
                continue;
            }
            let global_permitted = matches!(attr.as_str(), "class" | "id" | "title")
                || attr.starts_with("aria-")
                || attr.starts_with("data-");
            let permitted = global_permitted
                || (tag.starts_with("ui-")
                    && ui_template_allowed_attrs(&tag).iter().any(|allowed| *allowed == attr));
            if !permitted {
                errors.push(ValidationResult::err(
                    "unsupported_attribute",
                    "/ui/template",
                    format!("attribute '{attr}' is not allowed on <{tag}>"),
                ));
            }
        }
        index = end + 1;
    }
}

fn validate_ui_static(source: &str, max_bytes: usize) -> Vec<ValidationError> {
    let mut errors = Vec::new();
    if source.len() > max_bytes {
        errors.push(ValidationResult::err(
            "ui_too_large",
            "/ui/source",
            format!("UI source exceeds {max_bytes} bytes"),
        ));
    }
    let trimmed = source.trim();
    if !trimmed.starts_with("<template") || !trimmed.contains("</template>") {
        errors.push(ValidationResult::err(
            "missing_template",
            "/ui/source",
            "Coralite component must include a root <template>",
        ));
    }
    let lower = source.to_ascii_lowercase();
    let banned = [
        "fetch(",
        "xmlhttprequest",
        "eval(",
        "new function",
        "innerhtml",
        "outerhtml",
        "document.",
        "window.",
        "globalthis",
        "localstorage",
        "sessionstorage",
        "indexeddb",
        "websocket",
        "import(",
        "require(",
        "<script src",
        "onclick=",
        "onerror=",
        "onload=",
        "javascript:",
        "@import",
        "url(http",
        "url(https",
        "import ",
    ];
    for token in banned {
        if lower.contains(token) {
            errors.push(ValidationResult::err(
                "banned_ui_pattern",
                "/ui/source",
                format!("forbidden API/pattern in generated UI: {token}"),
            ));
        }
    }
    let template = source
        .find("<template")
        .and_then(|start| source[start..].find('>').map(|gt| start + gt + 1));
    let template_end = source.find("</template>");
    if let (Some(start), Some(end)) = (template, template_end) {
        if start <= end {
            let body = &source[start..end];
            validate_ui_template_markup(body, &mut errors);
            let mut rest = body;
            while let Some(open) = rest.find("{{") {
                let after = &rest[open + 2..];
                let close = match after.find("}}") {
                    Some(c) => c,
                    None => {
                        errors.push(ValidationResult::err(
                            "invalid_template_token",
                            "/ui/template",
                            "unclosed {{ token }} in template",
                        ));
                        break;
                    }
                };
                let token = after[..close].trim();
                if token.is_empty()
                    || !token
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || c == '_')
                {
                    errors.push(ValidationResult::err(
                        "invalid_template_token",
                        "/ui/template",
                        format!("template placeholders must be flat tokens, got {{{{{token}}}}}"),
                    ));
                }
                rest = &after[close + 2..];
            }
        }
    }
    errors
}

pub fn validate_ui_source(source: &str, max_bytes: usize) -> ValidationResult {
    ValidationResult::from_errors(validate_ui_static(source, max_bytes))
}

pub fn validate_request(body: &Value, max_ui_bytes: usize) -> (ValidationResult, Value) {
    let mut errors = Vec::new();
    if let Some(recipe) = body.get("recipe") {
        let r = validate_recipe(recipe);
        if !r.valid {
            errors.extend(r.errors);
        }
    }
    if let Some(ast) = body.get("ast") {
        let r = validate_ast(ast, 500, 32);
        if !r.valid {
            errors.extend(r.errors);
        }
    }
    if let Some(manifest) = body.get("manifest") {
        let r = validate_manifest(manifest);
        if !r.valid {
            errors.extend(r.errors);
        }
    }
    if let Some(src) = body.get("uiSource").and_then(Value::as_str) {
        let r = validate_ui_source(src, max_ui_bytes);
        if !r.valid {
            errors.extend(r.errors);
        }
    }
    if let Some(primitive) = body.get("primitive") {
        match validate(SchemaKind::Primitive, primitive) {
            Ok(_) => {
                if let Some(id) = primitive.get("id").and_then(Value::as_str) {
                    if !primitive_entries().iter().any(|p| p["id"] == id) {
                        errors.push(ValidationResult::err(
                            "unknown_primitive",
                            "/primitive/id",
                            format!("primitive {id} not in catalog"),
                        ));
                    }
                }
            }
            Err(e) => errors.push(ValidationResult::err("schema_invalid", "/primitive", e.to_string())),
        }
    }
    if body.get("recipe").is_none()
        && body.get("ast").is_none()
        && body.get("manifest").is_none()
        && body.get("uiSource").is_none()
        && body.get("primitive").is_none()
    {
        errors.push(ValidationResult::err(
            "empty_validation_request",
            "/",
            "provide at least one of recipe, ast, manifest, uiSource, primitive",
        ));
    }
    let mut required: Vec<String> = Vec::new();
    if let Some(recipe) = body.get("recipe") {
        if let Some(handlers) = recipe.get("handlers") {
            required_capabilities(handlers, &mut required);
        }
        if let Some(commands) = recipe.get("commands") {
            required_capabilities(commands, &mut required);
        }
        if let Some(triggers) = recipe.get("triggers") {
            required_capabilities(triggers, &mut required);
        }
    }
    if let Some(ast) = body.get("ast") {
        if let Some(nodes) = ast.get("nodes").and_then(Value::as_array) {
            for node in nodes {
                collect_required(node, &mut required);
            }
        }
    }
    if let Some(manifest) = body.get("manifest") {
        if let Some(caps) = manifest.get("capabilities").and_then(Value::as_array) {
            for cap in caps.iter().filter_map(Value::as_str) {
                if !required.iter().any(|c| c == cap) {
                    required.push(cap.to_string());
                }
            }
        }
    }
    required.sort();
    required.dedup();
    (
        ValidationResult::from_errors(errors),
        json!({ "requiredCapabilities": required }),
    )
}



#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recipe_validation_rejects_disallowed_primitive_ports() {
        let recipe = json!({
            "schemaVersion": "1.0",
            "id": "port-test",
            "version": "1.0.0",
            "label": "Port test",
            "description": "Rejects invalid primitive ports.",
            "kind": "pure",
            "target": "capsule",
            "capabilities": ["read_commands"],
            "handlers": {
                "run": {
                    "type": "expose-command",
                    "config": { "name": "run" },
                    "children": [{
                        "id": "gate",
                        "type": "interlock",
                        "config": { "require": { "op": "exists", "path": "ctx.event" } },
                        "ports": {
                            "bogus": [{ "id": "reply", "type": "reply-local", "config": { "body": "x" } }]
                        }
                    }]
                }
            }
        });
        let result = validate_recipe(&recipe);
        assert!(!result.valid);
        assert!(result.errors.iter().any(|e| e.code == "port_not_allowed"));
    }

    #[test]
    fn recipe_validation_rejects_invalid_config_and_children_policy() {
        let recipe = json!({
            "schemaVersion": "1.0",
            "id": "config-test",
            "version": "1.0.0",
            "label": "Config test",
            "description": "Rejects invalid primitive config and children.",
            "kind": "pure",
            "target": "capsule",
            "capabilities": ["read_commands"],
            "handlers": {
                "run": {
                    "type": "expose-command",
                    "config": { "name": "run" },
                    "children": [
                        {
                            "id": "bad-config",
                            "type": "math",
                            "config": { "op": "root" }
                        },
                        {
                            "id": "bad-child",
                            "type": "sleep",
                            "config": { "durationMs": 1 },
                            "children": [
                                { "id": "nested", "type": "reply-local", "config": { "body": "x" } }
                            ]
                        },
                        {
                            "id": "needs-body",
                            "type": "retry",
                            "config": { "maxAttempts": 1 }
                        }
                    ]
                }
            }
        });
        let result = validate_recipe(&recipe);
        assert!(!result.valid);
        for code in ["config_invalid", "children_not_allowed", "children_too_few"] {
            assert!(
                result.errors.iter().any(|error| error.code == code),
                "missing {code}: {:?}",
                result.errors
            );
        }
    }

    #[test]
    fn recipe_validation_conforms_to_all_normative_primitive_configs() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../bot-proto/fixtures/primitive-configs.json"
        ))
        .expect("primitive conformance fixture JSON");
        let mut handlers = serde_json::Map::new();
        let mut nested = Vec::new();
        for case in fixture["cases"].as_array().expect("cases array") {
            let id = case["id"].as_str().expect("case id");
            let mut instance = json!({
                "type": id,
                "config": case["config"]
            });
            if case.get("body").and_then(Value::as_bool).unwrap_or(false) {
                instance["children"] = json!([
                    { "id": format!("body-{id}"), "type": "reply-local", "config": { "body": "x" } }
                ]);
            }
            let is_trigger = bot_proto::primitives::spec_for(id)
                .map(|spec| spec.kind == "trigger")
                .unwrap_or(false);
            if is_trigger {
                handlers.insert(id.to_string(), instance);
            } else {
                nested.push(instance);
            }
        }
        let mut wrapper = json!({
            "id": "conformance-run",
            "type": "expose-command",
            "config": { "name": "run", "description": "Run conformance children", "argsSchema": {"type": "object"} },
            "children": nested
        });
        if handlers.contains_key("expose-command") {
            wrapper["id"] = json!("conformance-wrapper");
            handlers.insert("conformance-run".to_string(), wrapper);
        } else {
            handlers.insert("conformance-run".to_string(), wrapper);
        }
        let recipe = json!({
            "schemaVersion": "1.0",
            "id": "conformance",
            "version": "1.0.0",
            "label": "Conformance",
            "description": "Exercises every normative primitive config schema.",
            "kind": "pure",
            "target": "capsule",
            "capabilities": [
                "read_commands", "read_metadata", "read_content", "read_history",
                "post_message", "post_attachment", "post_reaction", "edit_message",
                "delete_message", "manage_state", "manage_schedules", "network_http",
                "receive_webhooks", "manage_surfaces", "manage_sessions",
                "send_direct_messages", "use_llm", "use_operator_queue"
            ],
            "handlers": handlers
        });
        let result = validate_recipe(&recipe);
        assert!(result.valid, "conformance recipe invalid: {:?}", result.errors);
    }

    #[test]
    fn shared_capsule_ui_validation_fixtures() {
        let raw = include_str!("../../../../packages/app/tests/fixtures/capsule-ui-validation.json");
        let doc: Value = serde_json::from_str(raw).expect("fixture JSON parses");
        for case in doc["cases"].as_array().expect("cases array") {
            let name = case["name"].as_str().unwrap_or("unnamed");
            let source = case["source"].as_str().expect("source");
            let expected_valid = case["valid"].as_bool().expect("valid bool");
            let result = validate_ui_source(source, 1024 * 1024);
            assert_eq!(result.valid, expected_valid, "fixture {name}: {:?}", result.errors);
            if let Some(codes) = case["expectedCodes"].as_array() {
                for code in codes {
                    let code = code.as_str().expect("expected code string");
                    assert!(
                        result.errors.iter().any(|error| error.code == code),
                        "fixture {name}: expected error code {code}, got {:?}",
                        result.errors
                    );
                }
            }
        }
    }

    #[test]
    fn command_map_primitive_capabilities_are_included_in_ceiling_and_validation() {
        let mut recipe = json!({
            "schemaVersion": "1.0",
            "id": "command-cap-test",
            "version": "1.0.0",
            "label": "Command capability test",
            "description": "Checks commands map capability closure.",
            "kind": "pure",
            "target": "capsule",
            "capabilities": ["read_commands"],
            "handlers": {},
            "commands": {
                "respond": {
                    "id": "respond",
                    "type": "expose-command",
                    "config": {"name": "respond", "description": "Respond", "argsSchema": {"type": "object"}},
                    "children": [{
                        "id": "post",
                        "type": "post-response",
                        "config": {"text": "hello"}
                    }]
                }
            }
        });
        let invalid = validate_recipe(&recipe);
        assert!(!invalid.valid);
        assert!(
            invalid.errors.iter().any(|error| error.code == "capability_ceiling_missing"
                && error.message.contains("post_message")),
            "{:?}",
            invalid.errors
        );

        recipe["capabilities"] = json!(["read_commands", "post_message"]);
        let valid = validate_recipe(&recipe);
        assert!(valid.valid, "{:?}", valid.errors);

        let (request_result, capabilities) =
            validate_request(&json!({"recipe": recipe}), 262_144);
        assert!(request_result.valid, "{:?}", request_result.errors);
        assert!(
            capabilities["requiredCapabilities"]
                .as_array()
                .unwrap()
                .iter()
                .any(|cap| cap == "read_commands"),
            "{capabilities}"
        );
        assert!(
            capabilities["requiredCapabilities"]
                .as_array()
                .unwrap()
                .iter()
                .any(|cap| cap == "post_message"),
            "{capabilities}"
        );
    }

    #[test]
    fn recipe_root_validation_rejects_wrong_primitive_roots() {
        let base_recipe = json!({
            "schemaVersion": "1.0",
            "id": "root-test",
            "version": "1.0.0",
            "label": "Root test",
            "description": "Checks trigger/command roots.",
            "kind": "pure",
            "target": "capsule",
            "capabilities": ["read_commands", "read_metadata"],
            "handlers": {},
            "commands": {},
            "triggers": []
        });
        let mut invalid = base_recipe.clone();
        invalid["handlers"]["bad"] = json!({"id": "bad", "type": "branch", "config": {}});
        invalid["commands"]["bad"] = json!({"id": "badcmd", "type": "reply-local", "config": {"body": "x"}});
        invalid["triggers"] = json!([{"id": "badt", "type": "math", "config": {"op": "sum", "args": [1]}}]);
        let result = validate_recipe(&invalid);
        assert!(!result.valid);
        for code in [
            "handler_not_trigger_root",
            "command_not_expose_command",
            "trigger_not_trigger_root",
        ] {
            assert!(
                result.errors.iter().any(|error| error.code == code),
                "missing {code}: {:?}",
                result.errors
            );
        }

        let mut valid = base_recipe;
        valid["handlers"]["watch"] = json!({"id": "watch", "type": "room-event", "config": {"events": ["member_added"]}, "children": [
            {"id": "reply", "type": "reply-local", "config": {"body": "Welcome"}}
        ]});
        valid["commands"]["ping"] = json!({"id": "ping", "type": "expose-command", "config": {"name": "ping"}, "children": [
            {"id": "pong", "type": "reply-local", "config": {"body": "pong"}}
        ]});
        valid["triggers"] = json!([{"id": "topic", "type": "room-event", "config": {"events": ["topic_changed"]}, "children": []}]);
        let ok = validate_recipe(&valid);
        assert!(ok.valid, "{:?}", ok.errors);
    }
}
