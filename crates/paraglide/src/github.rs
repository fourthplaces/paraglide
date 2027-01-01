#![forbid(unsafe_code)]

//! GitHub Issue & Draft PR bridge for Paraglide (`dev --sync-github` and `serve`).
//!
//! Security & Reliability Invariants:
//! - Hub-only: runners never hold GitHub API credentials.
//! - Crash-safe idempotency: always searches for `<!-- paraglide:case=<id> -->` before creating an issue.
//! - Sanitized markdown: all untrusted reporter prose passes through `sanitize_for_github_markdown`.
//! - Draft PRs only: never opens ready-for-review or auto-merges.

use std::collections::VecDeque;
use std::io::Read;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use thiserror::Error;
use tokio::process::Command;

use crate::domain::{
    sanitize_for_github_markdown, CanonicalCase, CaseKind, GitHubIssueRef, GitHubIssueState,
    GitHubPrRef, ReporterSource, Submission,
};
use crate::store::{ParaglideStore, StoreError};

static GH_EVIDENCE_SEQ: AtomicU64 = AtomicU64::new(1);

fn gh_evidence_process_tag() -> &'static str {
    static TAG: OnceLock<String> = OnceLock::new();
    TAG.get_or_init(|| {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0);
        format!("{:x}_{:x}", std::process::id(), nanos & 0xffff_ffff)
    })
}

fn gh_evidence_ring() -> &'static Mutex<VecDeque<fault::Evidence>> {
    static RING: OnceLock<Mutex<VecDeque<fault::Evidence>>> = OnceLock::new();
    RING.get_or_init(|| Mutex::new(VecDeque::with_capacity(64)))
}

fn scrub_github_secrets(raw: &[u8]) -> Vec<u8> {
    let text = String::from_utf8_lossy(raw);
    let mut out = String::with_capacity(text.len());
    let bytes = text.as_bytes();
    let mut i = 0;
    const PREFIXES: &[&str] = &[
        "github_pat_",
        "ghp_",
        "gho_",
        "ghs_",
        "ghu_",
        "ghr_",
    ];
    while i < bytes.len() {
        let rest = &text[i..];
        if let Some(prefix) = PREFIXES.iter().copied().find(|p| rest.starts_with(p)) {
            let mut end = i + prefix.len();
            while end < bytes.len()
                && (bytes[end].is_ascii_alphanumeric() || bytes[end] == b'_')
            {
                end += 1;
            }
            out.push_str("[REDACTED_TOKEN]");
            i = end;
        } else if rest
            .get(..7)
            .is_some_and(|h| h.eq_ignore_ascii_case("bearer "))
        {
            out.push_str("Bearer [REDACTED_TOKEN]");
            let mut end = i + 7;
            while end < bytes.len() && !bytes[end].is_ascii_whitespace() {
                end += 1;
            }
            i = end;
        } else if let Some(ch) = rest.chars().next() {
            out.push(ch);
            i += ch.len_utf8();
        } else {
            break;
        }
    }
    out.into_bytes()
}

fn store_local_gh_evidence(
    stdout: fault::CapturedStream,
    stderr: fault::CapturedStream,
    exit_code: Option<i32>,
    os_error: Option<i32>,
) -> fault::EvidenceRef {
    let seq = GH_EVIDENCE_SEQ.fetch_add(1, Ordering::Relaxed);
    let reference = fault::EvidenceRef::new(format!("pg_gh_{}_{seq}", gh_evidence_process_tag()))
        .unwrap_or_else(|| unreachable!());
    let clean_stdout = stdout.map_bytes_preserving_meta(scrub_github_secrets);
    let clean_stderr = stderr.map_bytes_preserving_meta(scrub_github_secrets);
    let ev = fault::Evidence::process(
        reference.clone(),
        clean_stdout,
        clean_stderr,
        exit_code,
        os_error,
        None,
    );
    if let Ok(mut ring) = gh_evidence_ring().lock() {
        if ring.len() >= 64 {
            ring.pop_front();
        }
        ring.push_back(ev);
    }
    reference
}

/// Inspect a local-only GitHub CLI diagnostic evidence entry by opaque [`fault::EvidenceRef`].
#[must_use]
pub fn inspect_local_gh_evidence(reference: &str) -> Option<String> {
    let ring = gh_evidence_ring().lock().ok()?;
    let ev = ring.iter().find(|e| e.reference().as_str() == reference)?;
    let mut out = format!("evidence: {}\n", ev.reference().as_str());
    if let fault::EvidencePayload::Process {
        stdout,
        stderr,
        exit_code,
        os_error,
    } = ev.payload()
    {
        if let Some(code) = exit_code {
            out.push_str(&format!("exit_code: {code}\n"));
        }
        if let Some(err) = os_error {
            out.push_str(&format!("os_error: {err}\n"));
        }
        let err_preview = stderr.local_lossy_preview();
        if !err_preview.trim().is_empty() {
            out.push_str("--- stderr ---\n");
            out.push_str(&err_preview);
            out.push('\n');
        }
        let out_preview = stdout.local_lossy_preview();
        if !out_preview.trim().is_empty() {
            out.push_str("--- stdout ---\n");
            out.push_str(&out_preview);
            out.push('\n');
        }
    }
    Some(out)
}

#[derive(Debug, Error)]
pub enum GitHubError {
    #[error("github transport error: {0}")]
    Transport(String),
    #[error("github fault [{}]{}: {}", .fault.code.as_str(), .evidence.as_ref().map(|r| format!(" (ref `{}`)", r.as_str())).unwrap_or_default(), .fault.descriptor().operator_message)]
    Fault {
        fault: fault::Fault,
        status: Option<fault::StatusDetail>,
        evidence: Option<fault::EvidenceRef>,
    },
    #[error("invalid github repo '{0}' (expected owner/name)")]
    InvalidRepo(String),
    #[error("store error: {0}")]
    Store(#[from] StoreError),
}

impl GitHubError {
    /// Project any GitHub bridge error into the shared domain-free [`fault::Fault`] taxonomy.
    #[must_use]
    pub fn to_fault(&self) -> fault::Fault {
        match self {
            Self::Fault { fault, .. } => *fault,
            Self::InvalidRepo(_) => {
                fault::Fault::new(fault::Code::InputRejected, fault::Basis::Runtime)
            }
            Self::Transport(_) => {
                fault::Fault::new(fault::Code::Unavailable, fault::Basis::Unclassified)
            }
            Self::Store(_) => fault::Fault::new(fault::Code::Unknown, fault::Basis::Runtime),
        }
    }

    /// Return the local-only diagnostic [`fault::EvidenceRef`], if captured.
    #[must_use]
    pub fn evidence_ref(&self) -> Option<&fault::EvidenceRef> {
        match self {
            Self::Fault { evidence, .. } => evidence.as_ref(),
            _ => None,
        }
    }

    /// Project an operator-safe wire view with caller-owned state and stop reason (never includes
    /// raw `gh` stderr or tokens, and attributes local store failures to `"Store"` rather than `"GitHub"`).
    #[must_use]
    pub fn operator_view(
        &self,
        reference: fault::PublicReference,
        state: fault::MemberState,
        stop: fault::ChainStop,
    ) -> fault::OperatorView {
        let f = self.to_fault();
        let (component_name, status, evidence) = match self {
            Self::Fault {
                status, evidence, ..
            } => ("GitHub", *status, evidence.clone()),
            Self::Store(_) => ("Store", None, None),
            Self::InvalidRepo(_) | Self::Transport(_) => ("GitHub", None, None),
        };
        let rf = fault::RunFailure::new(
            vec![fault::AttemptRecord {
                component: fault::ComponentLabel::new(component_name)
                    .unwrap_or_else(|| unreachable!()),
                outcome: fault::AttemptOutcome::Failed {
                    fault: f,
                    status,
                    evidence,
                },
            }],
            stop,
        );
        fault::project_operator(reference, state, &rf, Vec::new())
    }
}

fn classify_gh_nonzero(
    exit_code: Option<i32>,
    stdout_cap: fault::CapturedStream,
    stderr_cap: fault::CapturedStream,
) -> GitHubError {
    let lower = stderr_cap.local_lossy_preview().to_ascii_lowercase();
    let f = if lower.contains("gh auth login")
        || lower.contains("not logged into")
        || lower.contains("http 401")
        || lower.contains("bad credentials")
    {
        fault::Fault::new(fault::Code::AuthRejected, fault::Basis::TextHint)
    } else if lower.contains("http 429")
        || lower.contains("api rate limit")
        || lower.contains("secondary rate limit")
    {
        fault::Fault::new(fault::Code::RateLimited, fault::Basis::TextHint)
    } else if lower.contains("http 403")
        || lower.contains("resource not accessible")
        || lower.contains("must have push access")
    {
        fault::Fault::new(fault::Code::AccessDenied, fault::Basis::TextHint)
    } else if lower.contains("http 500")
        || lower.contains("http 502")
        || lower.contains("http 503")
        || lower.contains("http 504")
    {
        fault::Fault::new(fault::Code::Unavailable, fault::Basis::TextHint)
    } else {
        fault::Fault::new(fault::Code::ProcessFailed, fault::Basis::Unclassified)
    };
    let ev_ref = store_local_gh_evidence(stdout_cap, stderr_cap, exit_code, None);
    GitHubError::Fault {
        fault: f,
        status: exit_code.map(fault::StatusDetail::ExitCode),
        evidence: Some(ev_ref),
    }
}

fn drain_pipe_capture<R: Read>(mut reader: R, head_limit: usize, tail_limit: usize) -> fault::CapturedStream {
    let mut cap = fault::Capture::new(head_limit, tail_limit);
    let mut buf = [0u8; 8192];
    let mut end = fault::CaptureEnd::Eof;
    loop {
        match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => cap.push(&buf[..n]),
            Err(_) => {
                end = fault::CaptureEnd::ReadFailed;
                break;
            }
        }
    }
    cap.finish(end)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateIssueRequest {
    pub repo: String,
    pub title: String,
    pub body: String,
    pub labels: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateDraftPrRequest {
    pub repo: String,
    pub title: String,
    pub body: String,
    pub head: String,
    pub base: String,
}

/// Pluggable GitHub transport so unit/acceptance tests run deterministically offline (`$0`)
/// while staging/production/local-dev use `GitHubApiTransport` (`GITHUB_TOKEN` or `gh` CLI).
pub trait GitHubTransport: Send + Sync {
    fn find_issue_by_marker(
        &self,
        repo: &str,
        marker: &str,
    ) -> Result<Option<GitHubIssueRef>, GitHubError>;
    fn create_issue(&self, req: &CreateIssueRequest) -> Result<GitHubIssueRef, GitHubError>;
    fn create_draft_pr(&self, req: &CreateDraftPrRequest) -> Result<GitHubPrRef, GitHubError>;
}

/// Real GitHub transport: invokes `gh api` with bounded capture, passing `GH_TOKEN` if an
/// explicit token is configured on the transport.
#[derive(Clone, Default)]
pub struct LiveGitHubTransport {
    pub token: Option<String>,
}

impl std::fmt::Debug for LiveGitHubTransport {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("LiveGitHubTransport")
            .field("token", &if self.token.is_some() { "<set>" } else { "<none>" })
            .finish()
    }
}

fn kill_process_group(pid: u32, child: &mut std::process::Child) {
    #[cfg(unix)]
    {
        if let Ok(mut k) = std::process::Command::new("kill")
            .args(["-KILL", &format!("-{pid}")])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
        {
            let wait_until = Instant::now() + Duration::from_millis(500);
            while Instant::now() < wait_until {
                if !matches!(k.try_wait(), Ok(None)) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        }
    }
    let _ = child.kill();
    let reap_until = Instant::now() + Duration::from_millis(500);
    while Instant::now() < reap_until {
        if !matches!(child.try_wait(), Ok(None)) {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn run_bounded_json_command(
    mut cmd: std::process::Command,
    stdin_json: Option<&str>,
    timeout: Duration,
) -> Result<serde_json::Value, GitHubError> {
    if stdin_json.is_some() {
        cmd.stdin(std::process::Stdio::piped());
    } else {
        cmd.stdin(std::process::Stdio::null());
    }
    cmd.stdout(std::process::Stdio::piped());
    cmd.stderr(std::process::Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = cmd.spawn().map_err(|e| {
        let (fault, status) = fault::classify_spawn_error(&e);
        GitHubError::Fault {
            fault,
            status,
            evidence: None,
        }
    })?;
    let pid = child.id();

    // Drain stdout/stderr concurrently over bounded channels so `gh` cannot deadlock on full
    // pipes AND any background descendant holding pipes open cannot hang past `deadline`.
    let (out_tx, out_rx) = std::sync::mpsc::channel();
    if let Some(out) = child.stdout.take() {
        std::thread::spawn(move || {
            let _ = out_tx.send(drain_pipe_capture(out, 256 * 1024, 768 * 1024));
        });
    } else {
        drop(out_tx);
    }
    let (err_tx, err_rx) = std::sync::mpsc::channel();
    if let Some(err) = child.stderr.take() {
        std::thread::spawn(move || {
            let _ = err_tx.send(drain_pipe_capture(err, 16 * 1024, 112 * 1024));
        });
    } else {
        drop(err_tx);
    }
    if let Some(body) = stdin_json {
        let bytes = body.as_bytes().to_vec();
        if let Some(mut stdin) = child.stdin.take() {
            std::thread::spawn(move || {
                use std::io::Write;
                let _ = stdin.write_all(&bytes);
            });
        }
    }

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if Instant::now() >= deadline {
                    kill_process_group(pid, &mut child);
                    return Err(GitHubError::Fault {
                        fault: fault::Fault::new(
                            fault::Code::DeadlineExceeded,
                            fault::Basis::Runtime,
                        ),
                        status: None,
                        evidence: None,
                    });
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(e) => {
                kill_process_group(pid, &mut child);
                return Err(GitHubError::Fault {
                    fault: fault::Fault::new(fault::Code::ProcessFailed, fault::Basis::Runtime),
                    status: e.raw_os_error().map(fault::StatusDetail::OsError),
                    evidence: None,
                });
            }
        }
    };

    let recv_bounded = |rx: std::sync::mpsc::Receiver<fault::CapturedStream>,
                        head: usize,
                        tail: usize|
     -> (fault::CapturedStream, bool) {
        let rem = deadline
            .saturating_duration_since(Instant::now())
            .min(Duration::from_secs(2));
        match rx.recv_timeout(rem) {
            Ok(cap) => (cap, false),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                (fault::Capture::new(head, tail).finish(fault::CaptureEnd::DrainDeadline), true)
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                (fault::Capture::new(head, tail).finish(fault::CaptureEnd::ReadFailed), false)
            }
        }
    };

    let (stdout_cap, out_to) = recv_bounded(out_rx, 256 * 1024, 768 * 1024);
    let (stderr_cap, err_to) = recv_bounded(err_rx, 16 * 1024, 112 * 1024);
    if out_to || err_to {
        kill_process_group(pid, &mut child);
    }

    if !status.success() {
        return Err(classify_gh_nonzero(status.code(), stdout_cap, stderr_cap));
    }
    // Only fail with DeadlineExceeded when stdout itself missed EOF — never throw away a complete
    // successful POST response solely because a lingering stderr pipe hit the grace window!
    if out_to || matches!(stdout_cap.end(), fault::CaptureEnd::DrainDeadline) {
        let ev_ref = store_local_gh_evidence(stdout_cap, stderr_cap, status.code(), None);
        return Err(GitHubError::Fault {
            fault: fault::Fault::new(fault::Code::DeadlineExceeded, fault::Basis::Runtime),
            status: status.code().map(fault::StatusDetail::ExitCode),
            evidence: Some(ev_ref),
        });
    }
    let Some(exact_stdout) = stdout_cap.complete_bytes() else {
        let code = match stdout_cap.end() {
            fault::CaptureEnd::ReadFailed => fault::Code::ProcessFailed,
            fault::CaptureEnd::DrainDeadline => fault::Code::DeadlineExceeded,
            fault::CaptureEnd::Eof => fault::Code::OutputTooLarge,
        };
        let ev_ref = store_local_gh_evidence(stdout_cap, stderr_cap, status.code(), None);
        return Err(GitHubError::Fault {
            fault: fault::Fault::new(code, fault::Basis::Runtime),
            status: status.code().map(fault::StatusDetail::ExitCode),
            evidence: Some(ev_ref),
        });
    };
    serde_json::from_slice(&exact_stdout).map_err(|_| {
        let ev_ref = store_local_gh_evidence(stdout_cap, stderr_cap, status.code(), None);
        GitHubError::Fault {
            fault: fault::Fault::new(
                fault::Code::ProtocolInvalid,
                fault::Basis::StructuredProtocol,
            ),
            status: None,
            evidence: Some(ev_ref),
        }
    })
}

impl LiveGitHubTransport {
    pub fn from_env() -> Self {
        let token = std::env::var("GITHUB_TOKEN")
            .ok()
            .or_else(|| std::env::var("GH_TOKEN").ok())
            .filter(|s| !s.trim().is_empty());
        Self { token }
    }

    fn parse_repo(repo: &str) -> Result<(&str, &str), GitHubError> {
        let mut parts = repo.split('/');
        let owner = parts.next().unwrap_or("").trim();
        let name = parts.next().unwrap_or("").trim();
        if owner.is_empty() || name.is_empty() || parts.next().is_some() {
            return Err(GitHubError::InvalidRepo(repo.to_string()));
        }
        Ok((owner, name))
    }

    fn run_gh_json(
        &self,
        args: &[&str],
        stdin_json: Option<&str>,
    ) -> Result<serde_json::Value, GitHubError> {
        let mut cmd = std::process::Command::new("gh");
        cmd.args(args);
        if let Some(tok) = self.token.as_deref() {
            cmd.env("GH_TOKEN", tok);
        }
        run_bounded_json_command(cmd, stdin_json, Duration::from_secs(60))
    }
}

impl GitHubTransport for LiveGitHubTransport {
    fn find_issue_by_marker(
        &self,
        repo: &str,
        marker: &str,
    ) -> Result<Option<GitHubIssueRef>, GitHubError> {
        let (owner, name) = Self::parse_repo(repo)?;
        let q = format!("repo:{owner}/{name} is:issue \"{marker}\"");
        let encoded_q = urlencoding_minimal(&q);
        let endpoint = format!("search/issues?q={encoded_q}&per_page=5");
        let val = self.run_gh_json(&["api", &endpoint], None)?;
        let Some(items) = val.get("items").and_then(|v| v.as_array()) else {
            return Err(GitHubError::Fault {
                fault: fault::Fault::new(
                    fault::Code::ProtocolInvalid,
                    fault::Basis::StructuredProtocol,
                ),
                status: None,
                evidence: None,
            });
        };
        for item in items {
            let body = item.get("body").and_then(|v| v.as_str()).unwrap_or("");
            if body.contains(marker) {
                let number = item.get("number").and_then(|v| v.as_u64()).unwrap_or(0);
                let url = item
                    .get("html_url")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let state = match item.get("state").and_then(|v| v.as_str()) {
                    Some("closed") => GitHubIssueState::Closed,
                    _ => GitHubIssueState::Open,
                };
                if number > 0 {
                    return Ok(Some(GitHubIssueRef {
                        repo: repo.to_string(),
                        number,
                        url,
                        state,
                    }));
                }
            }
        }
        Ok(None)
    }

    fn create_issue(&self, req: &CreateIssueRequest) -> Result<GitHubIssueRef, GitHubError> {
        let (owner, name) = Self::parse_repo(&req.repo)?;
        let endpoint = format!("repos/{owner}/{name}/issues");
        let payload = serde_json::json!({
            "title": req.title,
            "body": req.body,
            "labels": req.labels,
        });
        let val = self.run_gh_json(
            &["api", "-X", "POST", &endpoint, "--input", "-"],
            Some(&payload.to_string()),
        )?;
        let number = val.get("number").and_then(|v| v.as_u64()).ok_or_else(|| {
            GitHubError::Fault {
                fault: fault::Fault::new(
                    fault::Code::ProtocolInvalid,
                    fault::Basis::StructuredProtocol,
                ),
                status: None,
                evidence: None,
            }
        })?;
        let url = val
            .get("html_url")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        Ok(GitHubIssueRef {
            repo: req.repo.clone(),
            number,
            url,
            state: GitHubIssueState::Open,
        })
    }

    fn create_draft_pr(&self, req: &CreateDraftPrRequest) -> Result<GitHubPrRef, GitHubError> {
        let (owner, name) = Self::parse_repo(&req.repo)?;
        let endpoint = format!("repos/{owner}/{name}/pulls");
        let payload = serde_json::json!({
            "title": req.title,
            "body": req.body,
            "head": req.head,
            "base": req.base,
            "draft": true,
        });
        let val = self.run_gh_json(
            &["api", "-X", "POST", &endpoint, "--input", "-"],
            Some(&payload.to_string()),
        )?;
        let number = val.get("number").and_then(|v| v.as_u64()).ok_or_else(|| {
            GitHubError::Fault {
                fault: fault::Fault::new(
                    fault::Code::ProtocolInvalid,
                    fault::Basis::StructuredProtocol,
                ),
                status: None,
                evidence: None,
            }
        })?;
        let url = val
            .get("html_url")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let head_sha = val
            .pointer("/head/sha")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        Ok(GitHubPrRef {
            repo: req.repo.clone(),
            number,
            url,
            branch: req.head.clone(),
            head_sha,
            merged: false,
            merge_commit_sha: None,
        })
    }
}

fn urlencoding_minimal(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 2);
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            b' ' => out.push_str("%20"),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn format_issue_payload(
    case: &CanonicalCase,
    repo: &str,
    sub: &Submission,
    target_summary: Option<&str>,
) -> CreateIssueRequest {
    let safe_note = sanitize_for_github_markdown(&sub.capture.note);
    let first_line = safe_note
        .lines()
        .find(|l| !l.trim().is_empty())
        .unwrap_or("Visual feedback report")
        .trim();
    let title_snippet: String = first_line.chars().take(72).collect();
    let prefix = match sub.source {
        ReporterSource::Human => "[Paraglide]",
        ReporterSource::E2eQa => "[Paraglide QA]",
    };
    let title = format!("{prefix} {title_snippet}");

    let mut body = format!(
        "### Report\n\n{safe_note}\n\n### Context\n- **App:** `{}`\n- **Case:** `{}`\n",
        case.app, case.case_id
    );
    if let Some(r) = sub.capture.context.route.as_deref() {
        body.push_str(&format!("- **Route:** `{}`\n", sanitize_for_github_markdown(r)));
    }
    if let Some(t) = target_summary {
        body.push_str(&format!(
            "- **Target:** `{}`\n",
            sanitize_for_github_markdown(t)
        ));
    }
    body.push_str(&format!("\n<!-- paraglide:case={} -->\n", case.case_id));

    let mut labels = vec!["paraglide".to_string()];
    match case.kind {
        CaseKind::Bug => labels.push("kind:bug".to_string()),
        CaseKind::Polish => labels.push("kind:polish".to_string()),
        CaseKind::FeatureBacklog => labels.push("paraglide:backlog".to_string()),
    }

    CreateIssueRequest {
        repo: repo.to_string(),
        title,
        body,
        labels,
    }
}

fn build_pending_work_items(
    store: &ParaglideStore,
    repo_override: Option<&str>,
) -> Result<Vec<PendingReconcileWork>, GitHubError> {
    let pending = store.pending_github_issue_creates()?;
    let mut items = Vec::new();
    for intent in pending {
        let Some(bundle) = store.get_case_bundle(&intent.case_id)? else {
            continue;
        };
        let repo = repo_override
            .filter(|r| !r.trim().is_empty())
            .unwrap_or(bundle.case.target_repo.as_str());
        if repo == "local/dev" || !repo.contains('/') {
            continue;
        }
        let Some(first_sub) = bundle.submissions.first() else {
            continue;
        };
        let target_summary = first_sub.capture.targets.first().map(|t| {
            let parts: Vec<&str> = [
                t.src_hint.as_deref(),
                t.pc_id.as_deref(),
                t.selector.as_deref(),
            ]
            .into_iter()
            .flatten()
            .collect();
            parts.join(" · ")
        });
        let req = format_issue_payload(
            &bundle.case,
            repo,
            first_sub,
            target_summary.as_deref().filter(|s| !s.is_empty()),
        );
        let prior_post_unreconciled = store.has_unreconciled_github_post(&bundle.case.case_id)?;
        items.push(PendingReconcileWork {
            case_id: bundle.case.case_id,
            repo: repo.to_string(),
            marker: intent.marker,
            req,
            prior_post_unreconciled,
        });
    }
    Ok(items)
}

/// Strictly authoritative pre-network faults where zero remote POST could have committed.
/// Advisory `Basis::TextHint` classifications NEVER exempt a POST from `NeedsReconciliation`.
fn is_proven_pre_commit_fault(f: fault::Fault) -> bool {
    f.is_authoritative()
        && matches!(
            f.code,
            fault::Code::InputRejected | fault::Code::LaunchMissing | fault::Code::AuthMissing
        )
}

/// Crash-safely reconciles all pending `EntryAppended` Honeycomb outbox intents into real GitHub Issues.
/// Skips `local/dev` placeholder repos so local-only vibe-coding never tries to hit GitHub, durably
/// records each POST attempt before calling `create_issue` so restarts never double-POST, and isolates
/// per-case failures so one bad intent cannot starve later intents.
pub fn reconcile_pending_github_issues(
    store: &mut ParaglideStore,
    transport: &dyn GitHubTransport,
    repo_override: Option<&str>,
    now: u64,
) -> Result<Vec<GitHubIssueRef>, GitHubError> {
    let work_items = build_pending_work_items(store, repo_override)?;
    let mut synced = Vec::new();
    for item in work_items {
        let existing = match transport.find_issue_by_marker(&item.repo, &item.marker) {
            Ok(found) => found,
            Err(err) => {
                let f = err.to_fault();
                eprintln!(
                    "paraglide github: lookup error for case `{}` [{}]: {err}",
                    item.case_id,
                    f.code.as_str()
                );
                if f.is_authoritative()
                    && matches!(
                        f.descriptor().lasts,
                        fault::Lasts::UntilFixed | fault::Lasts::ForRetryAfter
                    )
                {
                    break;
                }
                continue;
            }
        };

        let issue = match existing {
            Some(found) => found,
            None => {
                if item.prior_post_unreconciled {
                    eprintln!(
                        "paraglide github: case `{}` has a prior unreconciled POST; skipping duplicate create_issue until lookup finds it or an operator reconciles",
                        item.case_id
                    );
                    continue;
                }
                store.record_github_post_attempt(&item.case_id, now)?;
                match transport.create_issue(&item.req) {
                    Ok(created) => created,
                    Err(err) => {
                        let f = err.to_fault();
                        let decision = fault::decide_next(
                            f,
                            fault::RecoveryInput {
                                replay_safety: fault::ReplaySafety::NeedsReconciliation,
                                has_next_eligible_target: false,
                                remaining_backoff_budget_ms: 0,
                                default_backoff_ms: 10_000,
                                same_target_retries_left: 0,
                                policy: fault::RecoveryPolicy::operator_managed(),
                            },
                        );
                        eprintln!(
                            "paraglide github: create_issue error for case `{}` [{}] ({decision:?}): {err}",
                            item.case_id,
                            f.code.as_str()
                        );
                        if is_proven_pre_commit_fault(f) {
                            let _ = store.clear_github_post_attempt(&item.case_id);
                        } else {
                            let _ = store.mark_github_post_needs_reconciliation(
                                &item.case_id,
                                f.code.as_str(),
                                now,
                            );
                        }
                        if f.is_authoritative()
                            && matches!(
                                f.descriptor().lasts,
                                fault::Lasts::UntilFixed | fault::Lasts::ForRetryAfter
                            )
                        {
                            break;
                        }
                        continue;
                    }
                }
            }
        };

        if let Err(err) = store.reconcile_github_issue(&item.case_id, issue.clone(), now) {
            let _ = store.mark_github_post_needs_reconciliation(
                &item.case_id,
                "local_persist_failed_after_create",
                now,
            );
            return Err(err.into());
        }
        synced.push(issue);
    }
    Ok(synced)
}

/// Checks whether `gh` CLI is available and authenticated on this machine (bounded at 10s).
pub async fn check_gh_ready() -> bool {
    tokio::time::timeout(
        Duration::from_secs(10),
        Command::new("gh")
            .args(["auth", "status"])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .kill_on_drop(true)
            .status(),
    )
    .await
    .ok()
    .and_then(Result::ok)
    .is_some_and(|s| s.success())
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

struct PendingReconcileWork {
    case_id: String,
    repo: String,
    marker: String,
    req: CreateIssueRequest,
    prior_post_unreconciled: bool,
}

/// Snapshot pending GitHub issue work under a brief lock, perform network I/O strictly OUTSIDE
/// the store mutex, persist `in_flight` / `needs_reconciliation` durably in SQLite before any POST
/// so restarts never create duplicate GitHub issues, and isolate per-case failures so one bad case
/// cannot starve the rest of the outbox.
fn reconcile_batch_unlocked(
    store: &Arc<Mutex<ParaglideStore>>,
    transport: &dyn GitHubTransport,
    repo_override: Option<&str>,
) -> Result<Vec<GitHubIssueRef>, GitHubError> {
    let work_items: Vec<PendingReconcileWork> = {
        let guard = store.lock().unwrap_or_else(|e| e.into_inner());
        build_pending_work_items(&guard, repo_override)?
    };

    let mut synced = Vec::new();
    for item in work_items {
        let existing = match transport.find_issue_by_marker(&item.repo, &item.marker) {
            Ok(found) => found,
            Err(err) => {
                let f = err.to_fault();
                eprintln!(
                    "paraglide github: lookup error for case `{}` [{}]: {err}",
                    item.case_id,
                    f.code.as_str()
                );
                // Only authoritative dependency-wide stops abort the tick; advisory TextHints
                // and per-case errors skip only this item so other pending intents keep moving.
                if f.is_authoritative()
                    && matches!(
                        f.descriptor().lasts,
                        fault::Lasts::UntilFixed | fault::Lasts::ForRetryAfter
                    )
                {
                    break;
                }
                continue;
            }
        };

        let issue = match existing {
            Some(found) => found,
            None => {
                if item.prior_post_unreconciled {
                    eprintln!(
                        "paraglide github: case `{}` has a prior unreconciled POST; skipping duplicate create_issue until lookup finds it or an operator reconciles",
                        item.case_id
                    );
                    continue;
                }
                {
                    let mut guard = store.lock().unwrap_or_else(|e| e.into_inner());
                    guard.record_github_post_attempt(&item.case_id, now_secs())?;
                }
                match transport.create_issue(&item.req) {
                    Ok(created) => created,
                    Err(err) => {
                        let f = err.to_fault();
                        let decision = fault::decide_next(
                            f,
                            fault::RecoveryInput {
                                replay_safety: fault::ReplaySafety::NeedsReconciliation,
                                has_next_eligible_target: false,
                                remaining_backoff_budget_ms: 0,
                                default_backoff_ms: 10_000,
                                same_target_retries_left: 0,
                                policy: fault::RecoveryPolicy::operator_managed(),
                            },
                        );
                        eprintln!(
                            "paraglide github: create_issue error for case `{}` [{}] ({decision:?}): {err}",
                            item.case_id,
                            f.code.as_str()
                        );
                        {
                            let mut guard = store.lock().unwrap_or_else(|e| e.into_inner());
                            if is_proven_pre_commit_fault(f) {
                                let _ = guard.clear_github_post_attempt(&item.case_id);
                            } else {
                                let _ = guard.mark_github_post_needs_reconciliation(
                                    &item.case_id,
                                    f.code.as_str(),
                                    now_secs(),
                                );
                            }
                        }
                        if f.is_authoritative()
                            && matches!(
                                f.descriptor().lasts,
                                fault::Lasts::UntilFixed | fault::Lasts::ForRetryAfter
                            )
                        {
                            break;
                        }
                        continue;
                    }
                }
            }
        };

        let mut guard = store.lock().unwrap_or_else(|e| e.into_inner());
        if let Err(err) = guard.reconcile_github_issue(&item.case_id, issue.clone(), now_secs()) {
            let _ = guard.mark_github_post_needs_reconciliation(
                &item.case_id,
                "local_persist_failed_after_create",
                now_secs(),
            );
            eprintln!(
                "paraglide github: failed to persist created issue {}#{} for `{}` (durably parked for reconciliation): {err}",
                issue.repo, issue.number, item.case_id
            );
            continue;
        }
        synced.push(issue);
    }
    Ok(synced)
}

/// Background loop reconciling pending Honeycomb outbox items to real GitHub Issues.
pub fn spawn_github_reconciler(
    store: Arc<Mutex<ParaglideStore>>,
    wake: Arc<tokio::sync::Notify>,
    transport: Arc<dyn GitHubTransport>,
    repo_override: Option<String>,
) {
    tokio::spawn(async move {
        loop {
            let store_clone = store.clone();
            let transport_clone = transport.clone();
            let override_clone = repo_override.clone();
            let res = tokio::task::spawn_blocking(move || {
                reconcile_batch_unlocked(
                    &store_clone,
                    transport_clone.as_ref(),
                    override_clone.as_deref(),
                )
            })
            .await;

            match res {
                Ok(Ok(created)) => {
                    for issue in created {
                        eprintln!(
                            "paraglide github: synced {}#{} ({})",
                            issue.repo, issue.number, issue.url
                        );
                    }
                }
                Ok(Err(e)) => eprintln!("paraglide github: reconcile error: {e}"),
                Err(e) => eprintln!("paraglide github: task join error: {e}"),
            }

            tokio::select! {
                _ = wake.notified() => {}
                _ = tokio::time::sleep(Duration::from_secs(10)) => {}
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cap_bytes(bytes: &[u8]) -> fault::CapturedStream {
        let mut c = fault::Capture::with_defaults();
        c.push(bytes);
        c.finish(fault::CaptureEnd::Eof)
    }

    #[test]
    fn gh_nonzero_stores_local_evidence_never_leaks_stderr_and_separates_store_component() {
        let auth_err = classify_gh_nonzero(
            Some(1),
            cap_bytes(b""),
            cap_bytes(b"gh: To get started with GitHub CLI, please run:  gh auth login (token ghp_SECRET123)"),
        );
        assert_eq!(auth_err.to_fault().code, fault::Code::AuthRejected);
        assert_eq!(auth_err.to_fault().basis, fault::Basis::TextHint);
        assert!(!auth_err.to_string().contains("ghp_SECRET123"));
        let ev_ref = auth_err
            .evidence_ref()
            .expect("must capture local evidence ref");
        assert!(auth_err.to_string().contains(ev_ref.as_str()));
        let auth_dump = inspect_local_gh_evidence(ev_ref.as_str()).expect("evidence stored");
        assert!(!auth_dump.contains("ghp_SECRET123"));
        assert!(auth_dump.contains("[REDACTED_TOKEN]"));

        let op = auth_err.operator_view(
            fault::PublicReference::new("pg_1").unwrap(),
            fault::MemberState::WaitingForOperator,
            fault::ChainStop::NeedsOperator,
        );
        assert_eq!(op.primary_code(), fault::Code::AuthRejected);
        assert_eq!(op.attempts()[0].component().as_str(), "GitHub");
        assert_eq!(op.attempts()[0].evidence_ref(), Some(ev_ref));
        assert_eq!(
            op.attempts()[0].status(),
            Some(fault::StatusDetail::ExitCode(1))
        );

        // Unrecognized `gh` failure MUST preserve inspectable local evidence for operators.
        let unknown_err = classify_gh_nonzero(
            Some(1),
            cap_bytes(b""),
            cap_bytes(b"GraphQL: Could not resolve to a Repository"),
        );
        assert_eq!(unknown_err.to_fault().code, fault::Code::ProcessFailed);
        let uref = unknown_err
            .evidence_ref()
            .expect("unrecognized failure must retain local evidence ref");
        let local_dump = inspect_local_gh_evidence(uref.as_str()).expect("evidence stored locally");
        assert!(local_dump.contains("Could not resolve to a Repository"));

        // Local StoreError MUST NOT project under component `"GitHub"`!
        let store_err = GitHubError::Store(StoreError::HoneycombConflict(1));
        let store_op = store_err.operator_view(
            fault::PublicReference::new("pg_2").unwrap(),
            fault::MemberState::Failed,
            fault::ChainStop::TargetsExhausted,
        );
        assert_eq!(store_op.attempts()[0].component().as_str(), "Store");
        assert_eq!(store_op.primary_code(), fault::Code::Unknown);
    }

    #[test]
    fn bounded_json_command_bounds_descendant_held_pipes() {
        let mut cmd = std::process::Command::new("sh");
        cmd.args(["-c", "echo '{}'; sleep 30 &"]);
        let started = Instant::now();
        let err = run_bounded_json_command(cmd, None, Duration::from_millis(350))
            .expect_err("descendant holding stdout open must trigger bounded DrainDeadline");
        assert!(
            started.elapsed() < Duration::from_secs(3),
            "post-exit drain must stay bounded, took {:?}",
            started.elapsed()
        );
        assert_eq!(err.to_fault().code, fault::Code::DeadlineExceeded);
    }
}
