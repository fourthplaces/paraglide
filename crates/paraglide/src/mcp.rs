#![forbid(unsafe_code)]

//! 6-tool JSON-RPC 2.0 MCP server over stdio (`paraglide mcp`).
//!
//! - Interactive / local dev mode: all 6 tools (including blocking `paraglide_wait`).
//! - Single-case worker mode (`--case <id> --epoch <n>`): mechanically disables
//!   `paraglide_list` and `paraglide_wait`, and fences every read/write to `(case_id, epoch)`.

use std::path::Path;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use crate::domain::GradePacket;
use crate::store::ParaglideStore;

#[derive(Debug, Clone)]
pub struct McpScope {
    pub pinned_case_id: Option<String>,
    pub pinned_lease_epoch: Option<u64>,
}

#[derive(Serialize)]
struct RpcResponse {
    jsonrpc: &'static str,
    id: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<Value>,
}

#[derive(Deserialize)]
struct RpcRequest {
    #[serde(default)]
    id: Value,
    method: String,
    #[serde(default)]
    params: Value,
}

pub const MCP_WAITER_TTL_SECS: u64 = 35;

/// Sibling heartbeat file marking an actively attached interactive MCP `paraglide_wait` client
/// so `paraglide dev --agent` yields and never double-edits the developer's local checkout.
pub fn mcp_waiter_heartbeat_path(db_path: &Path) -> std::path::PathBuf {
    db_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("mcp-waiter.heartbeat")
}

/// Returns `true` when an interactive MCP `paraglide_wait` client heartbeated within TTL.
pub fn is_mcp_waiter_active(db_path: &Path, now: u64) -> bool {
    let path = mcp_waiter_heartbeat_path(db_path);
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return false;
    };
    let Ok(ts) = raw.trim().parse::<u64>() else {
        return false;
    };
    now.saturating_sub(ts) <= MCP_WAITER_TTL_SECS
}

struct WaiterHeartbeatGuard {
    path: std::path::PathBuf,
}

impl WaiterHeartbeatGuard {
    fn touch(db_path: &Path) -> Self {
        let path = mcp_waiter_heartbeat_path(db_path);
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::write(&path, now_secs().to_string());
        Self { path }
    }

    fn refresh(&self) {
        let _ = std::fs::write(&self.path, now_secs().to_string());
    }
}

impl Drop for WaiterHeartbeatGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn tool_catalog(scope: &McpScope) -> Value {
    let mut tools = Vec::new();
    if scope.pinned_case_id.is_none() {
        tools.push(json!({
            "name": "paraglide_list",
            "description": "List open and queued Paraglide cases prioritized Human > E2eQa.",
            "inputSchema": {
                "type": "object",
                "properties": { "limit": { "type": "integer", "default": 20 } }
            }
        }));
        tools.push(json!({
            "name": "paraglide_wait",
            "description": "Wait up to wait_ms (max 30000) for a new local submission or reporter reply.",
            "inputSchema": {
                "type": "object",
                "properties": { "wait_ms": { "type": "integer", "default": 15000 } }
            }
        }));
    }
    tools.push(json!({
        "name": "paraglide_get",
        "description": "Fetch one case's full visual capture bundle, targets, active submissions, and entries.",
        "inputSchema": {
            "type": "object",
            "required": ["case_id"],
            "properties": { "case_id": { "type": "string" } }
        }
    }));
    tools.push(json!({
        "name": "paraglide_ask",
        "description": "Ask one concise clarifying question scoped to an active submission and release the lease.",
        "inputSchema": {
            "type": "object",
            "required": ["case_id", "lease_epoch", "submission_id", "question"],
            "properties": {
                "case_id": { "type": "string" },
                "lease_epoch": { "type": "integer" },
                "submission_id": { "type": "string" },
                "question": { "type": "string" }
            }
        }
    }));
    tools.push(json!({
        "name": "paraglide_propose",
        "description": "Mark a local dev fix applied with lease_epoch fencing.",
        "inputSchema": {
            "type": "object",
            "required": ["case_id", "lease_epoch", "summary"],
            "properties": {
                "case_id": { "type": "string" },
                "lease_epoch": { "type": "integer" },
                "summary": { "type": "string" }
            }
        }
    }));
    tools.push(json!({
        "name": "paraglide_grade",
        "description": "Record a SHA-bound blind Fractal grade sheet for a Draft PR head commit.",
        "inputSchema": {
            "type": "object",
            "required": ["case_id", "head_sha", "checks_passed", "conservative_score_over_11", "blockers", "sheet_md"],
            "properties": {
                "case_id": { "type": "string" },
                "head_sha": { "type": "string" },
                "checks_passed": { "type": "boolean" },
                "conservative_score_over_11": { "type": "number" },
                "blockers": { "type": "integer" },
                "sheet_md": { "type": "string" }
            }
        }
    }));
    json!({ "tools": tools })
}

fn check_case_scope(scope: &McpScope, requested_case_id: &str) -> Result<(), String> {
    if let Some(pinned) = &scope.pinned_case_id {
        if pinned != requested_case_id {
            return Err(format!(
                "MCP session is strictly scoped to case '{pinned}'; cannot access '{requested_case_id}'"
            ));
        }
    }
    Ok(())
}

/// Executes one MCP tool call cleanly against `db_path` (exported for direct integration testing).
pub async fn call_tool(
    db_path: &Path,
    scope: &McpScope,
    name: &str,
    args: &Value,
) -> Result<Value, String> {
    match name {
        "paraglide_list" => {
            if scope.pinned_case_id.is_some() {
                return Err("paraglide_list is disabled in single-case worker scope".into());
            }
            let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(20) as usize;
            let store = ParaglideStore::open(db_path).map_err(|e| e.to_string())?;
            let cases = store.list_cases(limit).map_err(|e| e.to_string())?;
            serde_json::to_value(cases).map_err(|e| e.to_string())
        }
        "paraglide_wait" => {
            if scope.pinned_case_id.is_some() {
                return Err("paraglide_wait is disabled in single-case worker scope".into());
            }
            let wait_ms = args
                .get("wait_ms")
                .and_then(Value::as_u64)
                .unwrap_or(15_000)
                .min(30_000);
            let deadline = Instant::now() + Duration::from_millis(wait_ms);
            let heartbeat = WaiterHeartbeatGuard::touch(db_path);
            loop {
                heartbeat.refresh();
                {
                    let mut store = ParaglideStore::open(db_path).map_err(|e| e.to_string())?;
                    if let Some(job) = store
                        .claim_next_case("mcp-local-agent", &[], 600, now_secs())
                        .map_err(|e| e.to_string())?
                    {
                        return serde_json::to_value(job).map_err(|e| e.to_string());
                    }
                }
                if Instant::now() >= deadline {
                    return Ok(json!({ "status": "idle", "claimed": null }));
                }
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
        }
        "paraglide_get" => {
            let case_id = args
                .get("case_id")
                .and_then(Value::as_str)
                .ok_or("missing case_id")?;
            check_case_scope(scope, case_id)?;
            let store = ParaglideStore::open(db_path).map_err(|e| e.to_string())?;
            let bundle = store
                .get_case_bundle(case_id)
                .map_err(|e| e.to_string())?
                .ok_or_else(|| format!("case '{case_id}' not found"))?;
            serde_json::to_value(bundle).map_err(|e| e.to_string())
        }
        "paraglide_ask" => {
            let case_id = args
                .get("case_id")
                .and_then(Value::as_str)
                .ok_or("missing case_id")?;
            check_case_scope(scope, case_id)?;
            let lease_epoch = scope
                .pinned_lease_epoch
                .or_else(|| args.get("lease_epoch").and_then(Value::as_u64))
                .ok_or("missing lease_epoch")?;
            let submission_id = args
                .get("submission_id")
                .and_then(Value::as_str)
                .ok_or("missing submission_id")?;
            let question = args
                .get("question")
                .and_then(Value::as_str)
                .ok_or("missing question")?;
            let mut store = ParaglideStore::open(db_path).map_err(|e| e.to_string())?;
            store
                .record_ask(case_id, lease_epoch, submission_id, question, now_secs())
                .map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true, "waiting_on_submission": submission_id }))
        }
        "paraglide_propose" => {
            let case_id = args
                .get("case_id")
                .and_then(Value::as_str)
                .ok_or("missing case_id")?;
            check_case_scope(scope, case_id)?;
            let lease_epoch = scope
                .pinned_lease_epoch
                .or_else(|| args.get("lease_epoch").and_then(Value::as_u64))
                .ok_or("missing lease_epoch")?;
            let summary = args
                .get("summary")
                .and_then(Value::as_str)
                .ok_or("missing summary")?;
            let mut store = ParaglideStore::open(db_path).map_err(|e| e.to_string())?;
            store
                .resolve_local(case_id, lease_epoch, None, summary, now_secs())
                .map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true, "case_id": case_id, "status": "updated_locally" }))
        }
        "paraglide_grade" => {
            let case_id = args
                .get("case_id")
                .and_then(Value::as_str)
                .ok_or("missing case_id")?;
            check_case_scope(scope, case_id)?;
            let grade = GradePacket {
                head_sha: args
                    .get("head_sha")
                    .and_then(Value::as_str)
                    .ok_or("missing head_sha")?
                    .to_string(),
                checks_passed: args
                    .get("checks_passed")
                    .and_then(Value::as_bool)
                    .ok_or("missing checks_passed")?,
                conservative_score_over_11: args
                    .get("conservative_score_over_11")
                    .and_then(Value::as_f64)
                    .ok_or("missing conservative_score_over_11")?
                    as f32,
                blockers: args
                    .get("blockers")
                    .and_then(Value::as_u64)
                    .ok_or("missing blockers")? as u32,
                sheet_md: args
                    .get("sheet_md")
                    .and_then(Value::as_str)
                    .ok_or("missing sheet_md")?
                    .to_string(),
                recorded_at: now_secs(),
            };
            let lease_epoch = scope
                .pinned_lease_epoch
                .or_else(|| args.get("lease_epoch").and_then(Value::as_u64));
            let mut store = ParaglideStore::open(db_path).map_err(|e| e.to_string())?;
            store
                .record_grade(case_id, grade, lease_epoch, now_secs())
                .map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true, "case_id": case_id }))
        }
        other => Err(format!("unknown tool '{other}'")),
    }
}

pub async fn run_stdio(db_path: &Path, scope: McpScope) -> std::io::Result<()> {
    let stdin = tokio::io::stdin();
    let mut stdout = tokio::io::stdout();
    let mut lines = BufReader::new(stdin).lines();

    while let Some(line) = lines.next_line().await? {
        if line.trim().is_empty() {
            continue;
        }
        let req: RpcRequest = match serde_json::from_str(&line) {
            Ok(r) => r,
            Err(e) => {
                let err_resp = RpcResponse {
                    jsonrpc: "2.0",
                    id: Value::Null,
                    result: None,
                    error: Some(json!({ "code": -32700, "message": e.to_string() })),
                };
                let mut out = serde_json::to_string(&err_resp).unwrap_or_default();
                out.push('\n');
                stdout.write_all(out.as_bytes()).await?;
                stdout.flush().await?;
                continue;
            }
        };

        if req.method.starts_with("notifications/") {
            continue;
        }

        let resp = match req.method.as_str() {
            "initialize" => RpcResponse {
                jsonrpc: "2.0",
                id: req.id,
                result: Some(json!({
                    "protocolVersion": "2024-11-05",
                    "capabilities": { "tools": {} },
                    "serverInfo": { "name": "paraglide", "version": env!("CARGO_PKG_VERSION") }
                })),
                error: None,
            },
            "tools/list" => RpcResponse {
                jsonrpc: "2.0",
                id: req.id,
                result: Some(tool_catalog(&scope)),
                error: None,
            },
            "tools/call" => {
                let name = req
                    .params
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let args = req.params.get("arguments").cloned().unwrap_or(json!({}));
                match call_tool(db_path, &scope, name, &args).await {
                    Ok(val) => RpcResponse {
                        jsonrpc: "2.0",
                        id: req.id,
                        result: Some(json!({
                            "content": [{ "type": "text", "text": serde_json::to_string_pretty(&val).unwrap_or_default() }]
                        })),
                        error: None,
                    },
                    Err(msg) => RpcResponse {
                        jsonrpc: "2.0",
                        id: req.id,
                        result: Some(json!({
                            "isError": true,
                            "content": [{ "type": "text", "text": msg }]
                        })),
                        error: None,
                    },
                }
            }
            _ => RpcResponse {
                jsonrpc: "2.0",
                id: req.id,
                result: None,
                error: Some(json!({ "code": -32601, "message": format!("method '{}' not found", req.method) })),
            },
        };

        let mut encoded = serde_json::to_string(&resp).unwrap_or_default();
        encoded.push('\n');
        stdout.write_all(encoded.as_bytes()).await?;
        stdout.flush().await?;
    }
    Ok(())
}
