#![forbid(unsafe_code)]

//! Hardened zero-LLM HTTP server for transparent local `paraglide dev`
//! (with strict loopback + per-run Bearer auth + background local auto-dispatch).
//!
//! Security guarantees:
//! - Zero wildcard `Access-Control-Allow-Origin: *`.
//! - Rejects non-loopback `Host` headers and cross-site browser requests in `dev`.
//! - Requires a per-run Bearer token on every reporter and runner route (except `/healthz`).
//! - Never trusts unsigned `x-paraglide-role` headers.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::process::Command;
use tokio::sync::Notify;

use crate::domain::{
    BuildAvailability, DomainError, GradePacket, PrincipalId, ReporterRole, ReporterSource,
    SubmissionDraft,
};
use crate::store::{AuthContext, ParaglideStore, StoreError};

#[derive(Clone)]
pub struct HubState {
    pub store: Arc<Mutex<ParaglideStore>>,
    pub wake: Arc<Notify>,
    pub bearer_token: String,
    pub runner_token: String,
    /// Optional HMAC-SHA256 signing secret required for non-local `paraglide serve` (staging/prod).
    pub signing_secret: Option<String>,
    pub allowed_origins: Vec<String>,
    pub local_mode: bool,
    pub workdir: PathBuf,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SignedTokenClaims {
    pub issuer: String,
    pub host_id: String,
    pub subject: String,
    pub source: ReporterSource,
    pub role: ReporterRole,
    pub exp: u64,
}

fn hmac_sha256_hex(secret: &[u8], message: &[u8]) -> String {
    const BLOCK: usize = 64;
    let mut key_block = [0u8; BLOCK];
    if secret.len() > BLOCK {
        let hashed = Sha256::digest(secret);
        key_block[..hashed.len()].copy_from_slice(&hashed);
    } else {
        key_block[..secret.len()].copy_from_slice(secret);
    }
    let mut ipad = [0x36u8; BLOCK];
    let mut opad = [0x5cu8; BLOCK];
    for i in 0..BLOCK {
        ipad[i] ^= key_block[i];
        opad[i] ^= key_block[i];
    }
    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(message);
    let inner_digest = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner_digest);
    hex::encode(outer.finalize())
}

/// Mints a signed `pgtok_v1.<hex_claims>.<hex_hmac_sha256>` token for staging/production hosts.
pub fn mint_signed_token(secret: &str, claims: &SignedTokenClaims) -> Result<String, String> {
    if secret.len() < 16 {
        return Err("signing secret must be at least 16 bytes".into());
    }
    let claims_json = serde_json::to_vec(claims).map_err(|e| e.to_string())?;
    let payload_hex = hex::encode(&claims_json);
    let sig = hmac_sha256_hex(secret.as_bytes(), payload_hex.as_bytes());
    Ok(format!("pgtok_v1.{payload_hex}.{sig}"))
}

/// Verifies a signed `pgtok_v1.<hex_claims>.<hex_hmac_sha256>` token in constant time.
pub fn verify_signed_token(
    secret: &str,
    token: &str,
    now: u64,
) -> Result<SignedTokenClaims, StatusCode> {
    let mut parts = token.split('.');
    let prefix = parts.next().ok_or(StatusCode::UNAUTHORIZED)?;
    let payload_hex = parts.next().ok_or(StatusCode::UNAUTHORIZED)?;
    let supplied_sig = parts.next().ok_or(StatusCode::UNAUTHORIZED)?;
    if prefix != "pgtok_v1" || parts.next().is_some() {
        return Err(StatusCode::UNAUTHORIZED);
    }
    let expected_sig = hmac_sha256_hex(secret.as_bytes(), payload_hex.as_bytes());
    if !constant_time_eq(supplied_sig, &expected_sig) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    let bytes = hex::decode(payload_hex).map_err(|_| StatusCode::UNAUTHORIZED)?;
    let claims: SignedTokenClaims =
        serde_json::from_slice(&bytes).map_err(|_| StatusCode::UNAUTHORIZED)?;
    if claims.exp <= now {
        return Err(StatusCode::UNAUTHORIZED);
    }
    Ok(claims)
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn is_loopback_host(host: &str) -> bool {
    let h = host.trim().to_ascii_lowercase();
    let without_port = if h.starts_with('[') {
        h.find(']').map(|i| &h[..=i]).unwrap_or(&h)
    } else {
        h.split(':').next().unwrap_or(&h)
    };
    matches!(without_port, "localhost" | "127.0.0.1" | "[::1]")
}

fn validate_request_origin(state: &HubState, headers: &HeaderMap) -> Result<Option<String>, StatusCode> {
    if state.local_mode {
        if let Some(host) = headers.get("host").and_then(|v| v.to_str().ok()) {
            if !is_loopback_host(host) {
                return Err(StatusCode::FORBIDDEN);
            }
        }
    }
    if let Some(sfs) = headers.get("sec-fetch-site").and_then(|v| v.to_str().ok()) {
        let lower = sfs.trim().to_ascii_lowercase();
        if !matches!(lower.as_str(), "same-origin" | "same-site" | "none") {
            return Err(StatusCode::FORBIDDEN);
        }
    }
    if let Some(origin) = headers.get("origin").and_then(|v| v.to_str().ok()) {
        if state.allowed_origins.iter().any(|allowed| allowed == origin) {
            return Ok(Some(origin.to_string()));
        }
        return Err(StatusCode::FORBIDDEN);
    }
    Ok(None)
}

fn extract_bearer(headers: &HeaderMap) -> Option<&str> {
    headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|raw| raw.strip_prefix("Bearer "))
        .map(str::trim)
}

fn authenticate_reporter(
    state: &HubState,
    headers: &HeaderMap,
) -> Result<(AuthContext, Option<String>), StatusCode> {
    let allowed_origin = validate_request_origin(state, headers)?;
    let supplied = extract_bearer(headers).ok_or(StatusCode::UNAUTHORIZED)?;

    // Staging & Production (`local_mode == false`): strictly require HMAC-SHA256 signed host token.
    if !state.local_mode {
        let secret = state
            .signing_secret
            .as_deref()
            .filter(|s| s.len() >= 16)
            .ok_or(StatusCode::NOT_IMPLEMENTED)?;
        let claims = verify_signed_token(secret, supplied, now_secs())?;
        return Ok((
            AuthContext {
                principal: PrincipalId::new(claims.issuer, claims.host_id, claims.subject),
                source: claims.source,
                role: claims.role,
            },
            allowed_origin,
        ));
    }

    // Local dev mode: accept either per-run loopback Bearer token OR signed token if secret set.
    if constant_time_eq(supplied, &state.bearer_token) {
        return Ok((
            AuthContext {
                principal: PrincipalId::new("local", "localhost", "local-dev"),
                source: ReporterSource::Human,
                role: ReporterRole::Team,
            },
            allowed_origin,
        ));
    }
    if let Some(secret) = state.signing_secret.as_deref().filter(|s| s.len() >= 16) {
        if let Ok(claims) = verify_signed_token(secret, supplied, now_secs()) {
            return Ok((
                AuthContext {
                    principal: PrincipalId::new(claims.issuer, claims.host_id, claims.subject),
                    source: claims.source,
                    role: claims.role,
                },
                allowed_origin,
            ));
        }
    }
    Err(StatusCode::UNAUTHORIZED)
}

fn authenticate_runner(state: &HubState, headers: &HeaderMap) -> Result<(), StatusCode> {
    let _ = validate_request_origin(state, headers)?;
    let supplied = extract_bearer(headers).ok_or(StatusCode::UNAUTHORIZED)?;
    if !constant_time_eq(supplied, &state.runner_token) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    Ok(())
}

fn apply_cors(mut resp: Response, origin: Option<String>) -> Response {
    if let Some(o) = origin {
        if let Ok(val) = HeaderValue::from_str(&o) {
            let h = resp.headers_mut();
            h.insert("access-control-allow-origin", val);
            h.insert("vary", HeaderValue::from_static("Origin"));
            h.insert(
                "access-control-allow-methods",
                HeaderValue::from_static("GET, PUT, POST, DELETE, OPTIONS"),
            );
            h.insert(
                "access-control-allow-headers",
                HeaderValue::from_static("content-type, authorization"),
            );
        }
    }
    resp
}

fn map_store_error(err: StoreError) -> Response {
    let status = match &err {
        StoreError::Domain(DomainError::Unauthorized(_)) => StatusCode::FORBIDDEN,
        StoreError::Domain(DomainError::NotFound(_)) => StatusCode::NOT_FOUND,
        StoreError::Domain(DomainError::IdempotencyConflict(_))
        | StoreError::Domain(DomainError::BlobConflict(_))
        | StoreError::Domain(DomainError::StaleLeaseEpoch { .. })
        | StoreError::Domain(DomainError::NoActiveLease(_))
        | StoreError::Domain(DomainError::HumanOverrideActive(_)) => StatusCode::CONFLICT,
        StoreError::Domain(_) => StatusCode::BAD_REQUEST,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    };
    (status, Json(serde_json::json!({ "error": err.to_string() }))).into_response()
}

async fn handle_options(State(state): State<HubState>, headers: HeaderMap) -> Response {
    match validate_request_origin(&state, &headers) {
        Ok(origin) => apply_cors(StatusCode::NO_CONTENT.into_response(), origin),
        Err(code) => code.into_response(),
    }
}

async fn healthz(State(state): State<HubState>, headers: HeaderMap) -> Response {
    let origin = validate_request_origin(&state, &headers).ok().flatten();
    apply_cors(
        Json(serde_json::json!({
            "ok": true,
            "mode": if state.local_mode { "local-dev" } else { "hub" }
        }))
        .into_response(),
        origin,
    )
}

async fn put_submission(
    State(state): State<HubState>,
    Path(submission_id): Path<String>,
    headers: HeaderMap,
    Json(mut draft): Json<SubmissionDraft>,
) -> Response {
    let (auth, origin) = match authenticate_reporter(&state, &headers) {
        Ok(v) => v,
        Err(code) => return code.into_response(),
    };
    draft.submission_id = submission_id;
    let res = {
        let mut store = state.store.lock().expect("store lock");
        store.upsert_submission(&auth, draft, now_secs())
    };
    match res {
        Ok(sub) => {
            state.wake.notify_one();
            apply_cors((StatusCode::OK, Json(sub)).into_response(), origin)
        }
        Err(e) => apply_cors(map_store_error(e), origin),
    }
}

async fn list_submissions(State(state): State<HubState>, headers: HeaderMap) -> Response {
    let (auth, origin) = match authenticate_reporter(&state, &headers) {
        Ok(v) => v,
        Err(code) => return code.into_response(),
    };
    let res = {
        let store = state.store.lock().expect("store lock");
        store.project_for_principal(&auth, now_secs(), |_| BuildAvailability::Unknown)
    };
    match res {
        Ok(views) => apply_cors(Json(views).into_response(), origin),
        Err(e) => apply_cors(map_store_error(e), origin),
    }
}

#[derive(Deserialize)]
struct ReplyPayload {
    text: String,
}

async fn post_reply(
    State(state): State<HubState>,
    Path(submission_id): Path<String>,
    headers: HeaderMap,
    Json(payload): Json<ReplyPayload>,
) -> Response {
    let (auth, origin) = match authenticate_reporter(&state, &headers) {
        Ok(v) => v,
        Err(code) => return code.into_response(),
    };
    let res = {
        let mut store = state.store.lock().expect("store lock");
        store.reply_to_submission(&auth, &submission_id, &payload.text, now_secs())
    };
    match res {
        Ok(()) => {
            state.wake.notify_one();
            apply_cors(StatusCode::NO_CONTENT.into_response(), origin)
        }
        Err(e) => apply_cors(map_store_error(e), origin),
    }
}

async fn delete_submission(
    State(state): State<HubState>,
    Path(submission_id): Path<String>,
    headers: HeaderMap,
) -> Response {
    let (auth, origin) = match authenticate_reporter(&state, &headers) {
        Ok(v) => v,
        Err(code) => return code.into_response(),
    };
    let (maybe_case_id, res) = {
        let mut store = state.store.lock().expect("store lock");
        let cid = store
            .get_submission_case_id(&submission_id)
            .ok()
            .flatten();
        let r = store.withdraw_submission(&auth, &submission_id, now_secs());
        (cid, r)
    };
    match res {
        Ok(withdrew) => {
            // P1-2: Retire any local temp job file for this case immediately on withdrawal.
            if withdrew {
                if let Some(case_id) = maybe_case_id {
                    let job_path = state
                        .workdir
                        .join(".paraglide")
                        .join(format!("job-{case_id}.json"));
                    let _ = std::fs::remove_file(job_path);
                }
            }
            apply_cors(StatusCode::NO_CONTENT.into_response(), origin)
        }
        Err(e) => apply_cors(map_store_error(e), origin),
    }
}

async fn put_blob(
    State(state): State<HubState>,
    Path(blob_id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let (auth, origin) = match authenticate_reporter(&state, &headers) {
        Ok(v) => v,
        Err(code) => return code.into_response(),
    };
    let content_type = headers
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("image/png");
    let res = {
        let mut store = state.store.lock().expect("store lock");
        store.put_blob(&auth, &blob_id, None, content_type, &body, now_secs())
    };
    match res {
        Ok(()) => apply_cors(StatusCode::CREATED.into_response(), origin),
        Err(e) => apply_cors(map_store_error(e), origin),
    }
}

async fn get_blob(
    State(state): State<HubState>,
    Path(blob_id): Path<String>,
    headers: HeaderMap,
) -> Response {
    let (auth, origin) = match authenticate_reporter(&state, &headers) {
        Ok(v) => v,
        Err(code) => return code.into_response(),
    };
    let res = {
        let store = state.store.lock().expect("store lock");
        store.get_blob(&auth, &blob_id)
    };
    match res {
        Ok(Some(blob)) => {
            let mut resp = (StatusCode::OK, blob.bytes).into_response();
            if let Ok(val) = HeaderValue::from_str(&blob.content_type) {
                resp.headers_mut().insert("content-type", val);
            }
            apply_cors(resp, origin)
        }
        Ok(None) => apply_cors(StatusCode::NOT_FOUND.into_response(), origin),
        Err(e) => apply_cors(map_store_error(e), origin),
    }
}

async fn delete_blob(
    State(state): State<HubState>,
    Path(blob_id): Path<String>,
    headers: HeaderMap,
) -> Response {
    let (auth, origin) = match authenticate_reporter(&state, &headers) {
        Ok(v) => v,
        Err(code) => return code.into_response(),
    };
    let res = {
        let mut store = state.store.lock().expect("store lock");
        store.delete_blob(&auth, &blob_id)
    };
    match res {
        Ok(case_id) => {
            // P1-2: Retire any local temp job file for this case immediately on withdrawal.
            let job_path = state
                .workdir
                .join(".paraglide")
                .join(format!("job-{case_id}.json"));
            let _ = std::fs::remove_file(job_path);
            apply_cors(StatusCode::NO_CONTENT.into_response(), origin)
        }
        Err(e) => apply_cors(map_store_error(e), origin),
    }
}

#[derive(Deserialize)]
struct ClaimPayload {
    worker_id: String,
    #[serde(default)]
    repos: Vec<String>,
    #[serde(default = "default_ttl")]
    ttl_secs: u64,
}

fn default_ttl() -> u64 {
    600
}

async fn post_claim(
    State(state): State<HubState>,
    headers: HeaderMap,
    Json(payload): Json<ClaimPayload>,
) -> Response {
    if let Err(code) = authenticate_runner(&state, &headers) {
        return code.into_response();
    }
    let res = {
        let mut store = state.store.lock().expect("store lock");
        store.claim_next_case(&payload.worker_id, &payload.repos, payload.ttl_secs, now_secs())
    };
    match res {
        Ok(Some(job)) => Json(job).into_response(),
        Ok(None) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => map_store_error(e),
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum RunnerEventPayload {
    Ask {
        lease_epoch: u64,
        submission_id: String,
        question: String,
    },
    ResolveLocal {
        lease_epoch: u64,
        summary: String,
    },
    AttemptFailed {
        worker_id: String,
        lease_epoch: u64,
        reason: String,
    },
    Grade {
        #[serde(default)]
        lease_epoch: Option<u64>,
        grade: GradePacket,
    },
}

#[derive(Serialize)]
struct EventAck {
    continue_running: bool,
}

async fn post_case_event(
    State(state): State<HubState>,
    Path(case_id): Path<String>,
    headers: HeaderMap,
    Json(event): Json<RunnerEventPayload>,
) -> Response {
    if let Err(code) = authenticate_runner(&state, &headers) {
        return code.into_response();
    }
    let res = {
        let mut store = state.store.lock().expect("store lock");
        match event {
            RunnerEventPayload::Ask {
                lease_epoch,
                submission_id,
                question,
            } => store.record_ask(&case_id, lease_epoch, &submission_id, &question, now_secs()),
            RunnerEventPayload::ResolveLocal {
                lease_epoch,
                summary,
            } => store.resolve_local(&case_id, lease_epoch, None, &summary, now_secs()),
            RunnerEventPayload::AttemptFailed {
                worker_id,
                lease_epoch,
                reason,
            } => store
                .record_attempt_failed(&case_id, &worker_id, lease_epoch, &reason, now_secs())
                .map(|_| ()),
            RunnerEventPayload::Grade { lease_epoch, grade } => {
                store.record_grade(&case_id, grade, lease_epoch, now_secs())
            }
        }
    };
    match res {
        Ok(()) => Json(EventAck {
            continue_running: true,
        })
        .into_response(),
        Err(e) => map_store_error(e),
    }
}

pub fn router(state: HubState) -> Router {
    Router::new()
        .route("/healthz", get(healthz))
        .route(
            "/v1/submissions",
            get(list_submissions).options(handle_options),
        )
        .route(
            "/v1/submissions/{id}",
            put(put_submission)
                .delete(delete_submission)
                .options(handle_options),
        )
        .route(
            "/v1/submissions/{id}/replies",
            post(post_reply).options(handle_options),
        )
        .route(
            "/v1/blobs/{id}",
            put(put_blob)
                .get(get_blob)
                .delete(delete_blob)
                .options(handle_options),
        )
        .route("/v1/claim", post(post_claim))
        .route("/v1/cases/{id}/events", post(post_case_event))
        .with_state(state)
}

async fn capture_pre_edit_safety_ref(workdir: &std::path::Path, case_id: &str) -> Option<String> {
    let out = Command::new("git")
        .args(["stash", "create", &format!("paraglide-pre-edit-{case_id}")])
        .current_dir(workdir)
        .output()
        .await
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let sha = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if sha.is_empty() {
        None
    } else {
        Some(sha)
    }
}

/// Transparent background local auto-dispatcher for `paraglide dev --agent "<cmd>"`.
///
/// Writes a per-case job file fail-closed, yields automatically if an interactive MCP
/// `paraglide_wait` client is attached, snapshots dirty working trees via `git stash create`
/// before invoking the local agent command, never clobbers `NeedsReporterReply` or an explicit
/// `paraglide_propose` summary, and wakes cleanly on either `notify_one()` or lease expiry.
pub fn spawn_local_auto_dispatcher(state: HubState, db_path: PathBuf, agent_cmd: String) {
    tokio::spawn(async move {
        loop {
            // Yield cleanly to an actively attached interactive MCP chat session (Claude/Antigravity/Codex/Mothership)
            // so Mode A (auto-exec) and Mode B (MCP) never double-edit the developer's checkout.
            if crate::mcp::is_mcp_waiter_active(&db_path, now_secs()) {
                let _ = tokio::time::timeout(Duration::from_secs(1), state.wake.notified()).await;
                continue;
            }
            let claimed = {
                let mut store = state.store.lock().expect("store lock");
                store.claim_next_case("local-auto-agent", &[], 600, now_secs())
            };
            match claimed {
                Ok(Some(job)) => {
                    let job_dir = state.workdir.join(".paraglide");
                    if let Err(e) = std::fs::create_dir_all(&job_dir) {
                        eprintln!("paraglide dev: failed to create .paraglide dir: {e}");
                        let mut store = state.store.lock().expect("store lock");
                        let _ = store.record_attempt_failed(
                            &job.case.case_id,
                            "local-auto-agent",
                            job.lease_epoch,
                            &format!("failed to create .paraglide dir: {e}"),
                            now_secs(),
                        );
                        continue;
                    }
                    let job_path = job_dir.join(format!("job-{}.json", job.case.case_id));
                    let json = match serde_json::to_string_pretty(&job) {
                        Ok(j) => j,
                        Err(e) => {
                            eprintln!("paraglide dev: failed to serialize job: {e}");
                            let mut store = state.store.lock().expect("store lock");
                            let _ = store.record_attempt_failed(
                                &job.case.case_id,
                                "local-auto-agent",
                                job.lease_epoch,
                                &format!("failed to serialize job: {e}"),
                                now_secs(),
                            );
                            continue;
                        }
                    };
                    if let Err(e) = std::fs::write(&job_path, json) {
                        eprintln!("paraglide dev: failed to write {}: {e}", job_path.display());
                        let mut store = state.store.lock().expect("store lock");
                        let _ = store.record_attempt_failed(
                            &job.case.case_id,
                            "local-auto-agent",
                            job.lease_epoch,
                            &format!("failed to write job file: {e}"),
                            now_secs(),
                        );
                        continue;
                    }

                    let pre_edit_ref =
                        capture_pre_edit_safety_ref(&state.workdir, &job.case.case_id).await;
                    if let Some(ref sha) = pre_edit_ref {
                        eprintln!(
                            "paraglide dev: pre-edit safety snapshot {sha} (restore: git checkout {sha} -- .)"
                        );
                    }

                    eprintln!(
                        "paraglide dev: dispatching {} (epoch {}) to local agent `{}`...",
                        job.case.case_id, job.lease_epoch, agent_cmd
                    );
                    let mut cmd = Command::new("sh");
                    cmd.arg("-c")
                        .arg(&agent_cmd)
                        .current_dir(&state.workdir)
                        .env("PARAGLIDE_JOB_FILE", &job_path)
                        .env("PARAGLIDE_CASE_ID", &job.case.case_id)
                        .env("PARAGLIDE_LEASE_EPOCH", job.lease_epoch.to_string())
                        .env("PARAGLIDE_RUNNER_TOKEN", &state.runner_token)
                        .kill_on_drop(true);
                    if let Some(ref sha) = pre_edit_ref {
                        cmd.env("PARAGLIDE_PRE_EDIT_REF", sha);
                    }

                    // P1-3: Bounded child lifecycle (540s < 600s lease TTL); kills hung children cleanly.
                    let outcome: Result<std::process::ExitStatus, String> = match cmd.spawn() {
                        Ok(mut child) => {
                            match tokio::time::timeout(Duration::from_secs(540), child.wait()).await
                            {
                                Ok(Ok(status)) => Ok(status),
                                Ok(Err(e)) => Err(format!("local agent wait error: {e}")),
                                Err(_) => {
                                    let _ = child.kill().await;
                                    Err("local agent timed out after 540s".to_string())
                                }
                            }
                        }
                        Err(e) => Err(format!("failed to spawn local agent: {e}")),
                    };

                    // P1-2: Always retire the temporary job file immediately once the run finishes.
                    let _ = std::fs::remove_file(&job_path);

                    let mut store = state.store.lock().expect("store lock");
                    match outcome {
                        Ok(s) if s.success() => {
                            let still_holds_lease = store
                                .get_case(&job.case.case_id)
                                .ok()
                                .flatten()
                                .is_some_and(|c| {
                                    c.active_lease_owner.as_deref() == Some("local-auto-agent")
                                        && c.lease_epoch == job.lease_epoch
                                });
                            if still_holds_lease {
                                if let Err(e) = store.resolve_local(
                                    &job.case.case_id,
                                    job.lease_epoch,
                                    Some(job.human_override_rev),
                                    "Applied locally — check your live dev build.",
                                    now_secs(),
                                ) {
                                    eprintln!("paraglide dev: failed to record local resolution: {e}");
                                }
                            }
                        }
                        Ok(s) => {
                            // P1-3: Epoch-fenced attempt failure (never clobbers NeedsReporterReply
                            // or impersonates a human override).
                            if let Err(e) = store.record_attempt_failed(
                                &job.case.case_id,
                                "local-auto-agent",
                                job.lease_epoch,
                                &format!("local agent exited with status {s}"),
                                now_secs(),
                            ) {
                                eprintln!("paraglide dev: failed to record attempt failure: {e}");
                            }
                        }
                        Err(msg) => {
                            if let Err(err) = store.record_attempt_failed(
                                &job.case.case_id,
                                "local-auto-agent",
                                job.lease_epoch,
                                &msg,
                                now_secs(),
                            ) {
                                eprintln!("paraglide dev: failed to record agent error: {err}");
                            }
                        }
                    }
                }
                Ok(None) => {
                    let wait_dur = {
                        let store = state.store.lock().expect("store lock");
                        match store.next_lease_expiry() {
                            Ok(Some(exp)) => {
                                let delta = exp.saturating_sub(now_secs()).max(1);
                                Duration::from_secs(delta.min(30))
                            }
                            _ => Duration::from_secs(15),
                        }
                    };
                    let _ = tokio::time::timeout(wait_dur, state.wake.notified()).await;
                }
                Err(e) => {
                    eprintln!("paraglide dev: store claim error (backing off 2s): {e}");
                    tokio::time::sleep(Duration::from_secs(2)).await;
                }
            }
        }
    });
}

pub async fn serve(
    addr: SocketAddr,
    state: HubState,
    db_path: PathBuf,
    agent_cmd: Option<String>,
) -> std::io::Result<()> {
    if state.local_mode && !addr.ip().is_loopback() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            format!("paraglide dev refuses non-loopback bind address {addr}"),
        ));
    }
    if let Some(cmd) = agent_cmd {
        spawn_local_auto_dispatcher(state.clone(), db_path, cmd);
    }
    let listener = tokio::net::TcpListener::bind(addr).await?;
    eprintln!(
        "paraglide: listening on http://{addr} ({})",
        if state.local_mode {
            "transparent local dev"
        } else {
            "hub"
        }
    );
    axum::serve(listener, router(state)).await
}
