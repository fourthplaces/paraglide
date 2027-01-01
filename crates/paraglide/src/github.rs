#![forbid(unsafe_code)]

//! GitHub Issue & Draft PR bridge for Paraglide (`dev --sync-github` and `serve`).
//!
//! Security & Reliability Invariants:
//! - Hub-only: runners never hold GitHub API credentials.
//! - Crash-safe idempotency: always searches for `<!-- paraglide:case=<id> -->` before creating an issue.
//! - Sanitized markdown: all untrusted reporter prose passes through `sanitize_for_github_markdown`.
//! - Draft PRs only: never opens ready-for-review or auto-merges.

use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use thiserror::Error;
use tokio::process::Command;

use crate::domain::{
    sanitize_for_github_markdown, CanonicalCase, CaseKind, GitHubIssueRef, GitHubIssueState,
    GitHubPrRef, ReporterSource, Submission,
};
use crate::store::{ParaglideStore, StoreError};

#[derive(Debug, Error)]
pub enum GitHubError {
    #[error("github transport error: {0}")]
    Transport(String),
    #[error("github fault [{}]: {}", .fault.code.as_str(), .fault.descriptor().operator_message)]
    Fault {
        fault: fault::Fault,
        status: Option<fault::StatusDetail>,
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
            Self::Transport(_) | Self::Store(_) => {
                fault::Fault::new(fault::Code::Unavailable, fault::Basis::Unclassified)
            }
        }
    }

    /// Project an operator-safe wire view (never includes raw `gh` stderr or tokens).
    #[must_use]
    pub fn operator_view(&self, reference: fault::PublicReference) -> fault::OperatorView {
        let f = self.to_fault();
        let status = match self {
            Self::Fault { status, .. } => *status,
            _ => None,
        };
        let rf = fault::RunFailure::new(
            vec![fault::AttemptRecord {
                component: fault::ComponentLabel::new("GitHub")
                    .unwrap_or_else(|| unreachable!()),
                outcome: fault::AttemptOutcome::Failed {
                    fault: f,
                    status,
                    evidence: None,
                },
            }],
            fault::ChainStop::NeedsOperator,
        );
        fault::project_operator(reference, fault::MemberState::Failed, &rf, Vec::new())
    }
}

fn classify_gh_nonzero(exit_code: Option<i32>, stderr_bytes: &[u8]) -> GitHubError {
    let mut cap = fault::Capture::with_defaults();
    cap.push(stderr_bytes);
    let stream = cap.finish(fault::CaptureEnd::Eof);
    let lower = stream.local_lossy_preview().to_ascii_lowercase();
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
    GitHubError::Fault {
        fault: f,
        status: exit_code.map(fault::StatusDetail::ExitCode),
    }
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

/// Real GitHub transport: uses `GITHUB_TOKEN`/`GH_TOKEN` over HTTPS (`api.github.com`) if set,
/// otherwise falls back cleanly to authenticated `gh api` on developer workstations / Mac Studio.
#[derive(Debug, Clone, Default)]
pub struct LiveGitHubTransport {
    pub token: Option<String>,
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

    fn run_gh_json(args: &[&str], stdin_json: Option<&str>) -> Result<serde_json::Value, GitHubError> {
        let mut cmd = std::process::Command::new("gh");
        cmd.args(args);
        if stdin_json.is_some() {
            cmd.stdin(std::process::Stdio::piped());
        }
        cmd.stdout(std::process::Stdio::piped());
        cmd.stderr(std::process::Stdio::piped());
        let mut child = cmd.spawn().map_err(|e| {
            let (fault, status) = fault::classify_spawn_error(&e);
            GitHubError::Fault { fault, status }
        })?;
        if let Some(body) = stdin_json {
            use std::io::Write;
            if let Some(mut stdin) = child.stdin.take() {
                stdin.write_all(body.as_bytes()).map_err(|e| GitHubError::Fault {
                    fault: fault::Fault::new(fault::Code::ProcessFailed, fault::Basis::Runtime),
                    status: e.raw_os_error().map(fault::StatusDetail::OsError),
                })?;
            }
        }
        let output = child.wait_with_output().map_err(|e| GitHubError::Fault {
            fault: fault::Fault::new(fault::Code::ProcessFailed, fault::Basis::Runtime),
            status: e.raw_os_error().map(fault::StatusDetail::OsError),
        })?;
        if !output.status.success() {
            return Err(classify_gh_nonzero(output.status.code(), &output.stderr));
        }
        serde_json::from_slice(&output.stdout).map_err(|_| GitHubError::Fault {
            fault: fault::Fault::new(fault::Code::ProtocolInvalid, fault::Basis::StructuredProtocol),
            status: None,
        })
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
        let val = Self::run_gh_json(&["api", &endpoint], None)?;
        let items = val
            .get("items")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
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
        let val = Self::run_gh_json(
            &["api", "-X", "POST", &endpoint, "--input", "-"],
            Some(&payload.to_string()),
        )?;
        let number = val
            .get("number")
            .and_then(|v| v.as_u64())
            .ok_or_else(|| GitHubError::Transport("missing issue number in GitHub response".into()))?;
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
        let val = Self::run_gh_json(
            &["api", "-X", "POST", &endpoint, "--input", "-"],
            Some(&payload.to_string()),
        )?;
        let number = val
            .get("number")
            .and_then(|v| v.as_u64())
            .ok_or_else(|| GitHubError::Transport("missing PR number in GitHub response".into()))?;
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

/// Crash-safely reconciles all pending `EntryAppended` Honeycomb outbox intents into real GitHub Issues.
/// Skips `local/dev` placeholder repos so local-only vibe-coding never tries to hit GitHub.
pub fn reconcile_pending_github_issues(
    store: &mut ParaglideStore,
    transport: &dyn GitHubTransport,
    repo_override: Option<&str>,
    now: u64,
) -> Result<Vec<GitHubIssueRef>, GitHubError> {
    let pending = store.pending_github_issue_creates()?;
    let mut synced = Vec::new();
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

        let issue = match transport.find_issue_by_marker(repo, &intent.marker)? {
            Some(existing) => existing,
            None => {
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
                transport.create_issue(&req)?
            }
        };

        store.reconcile_github_issue(&bundle.case.case_id, issue.clone(), now)?;
        synced.push(issue);
    }
    Ok(synced)
}

/// Checks whether `gh` CLI is available and authenticated on this machine.
pub async fn check_gh_ready() -> bool {
    Command::new("gh")
        .args(["auth", "status"])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .await
        .is_ok_and(|s| s.success())
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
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
                let mut guard = store_clone.lock().expect("store lock");
                reconcile_pending_github_issues(
                    &mut guard,
                    transport_clone.as_ref(),
                    override_clone.as_deref(),
                    now_secs(),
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

    #[test]
    fn gh_nonzero_classifies_auth_rate_limit_access_and_never_leaks_stderr() {
        let auth_err = classify_gh_nonzero(
            Some(1),
            b"gh: To get started with GitHub CLI, please run:  gh auth login (token ghp_SECRET123)",
        );
        assert_eq!(auth_err.to_fault().code, fault::Code::AuthRejected);
        assert_eq!(auth_err.to_fault().basis, fault::Basis::TextHint);
        assert!(!auth_err.to_string().contains("ghp_SECRET123"));

        let op = auth_err.operator_view(fault::PublicReference::new("pg_1").unwrap());
        assert_eq!(op.primary_code(), fault::Code::AuthRejected);
        assert_eq!(
            op.attempts()[0].status(),
            Some(fault::StatusDetail::ExitCode(1))
        );

        let rl_err = classify_gh_nonzero(Some(1), b"gh: API rate limit exceeded (HTTP 429)");
        assert_eq!(rl_err.to_fault().code, fault::Code::RateLimited);

        let perm_err = classify_gh_nonzero(Some(1), b"gh: Resource not accessible by integration (HTTP 403)");
        assert_eq!(perm_err.to_fault().code, fault::Code::AccessDenied);
    }
}
