#![forbid(unsafe_code)]

//! Pure zero-I/O Paraglide domain model, privacy validation, canonical consent hashing,
//! allowlisted reporter projections, GitHub markdown neutralization, and Honeycomb `Policy`.
//!
//! Hard wall: zero SQL, zero HTTP, zero filesystem, zero LLM SDKs, zero host
//! product names, and zero ambient wall-clock reads.

use std::collections::BTreeSet;

use honeycomb_core::{
    ActionDecision, ActionIntent, Entry, ExecutionContext, GateLedger, Policy, PolicyDecision,
    PolicyRequest, TaintLabel,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use thiserror::Error;

/// Taint label stamped onto every inbound feedback session inside Honeycomb.
pub const TAINT_UNTRUSTED_INBOUND: &str = "paraglide:untrusted_inbound";

/// Default bounded ceilings enforced per canonical case.
pub const DEFAULT_MAX_ATTEMPTS: u32 = 3;
pub const DEFAULT_MAX_CLARIFICATIONS: u32 = 2;

/// Issuer-namespaced authenticated principal — prevents cross-host subject collisions.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
pub struct PrincipalId {
    pub issuer: String,
    pub host_id: String,
    pub subject: String,
}

impl PrincipalId {
    pub fn new(
        issuer: impl Into<String>,
        host_id: impl Into<String>,
        subject: impl Into<String>,
    ) -> Self {
        Self {
            issuer: issuer.into(),
            host_id: host_id.into(),
            subject: subject.into(),
        }
    }

    /// Collision-free canonical key using length-prefixed encoding (immune to `|` spoofing).
    pub fn canonical_key(&self) -> String {
        format!(
            "{}:{}|{}:{}|{}:{}",
            self.issuer.len(),
            self.issuer,
            self.host_id.len(),
            self.host_id,
            self.subject.len(),
            self.subject
        )
    }
}

/// Reporter channel source — derived strictly from the authenticated token, NEVER the request body.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReporterSource {
    Human,
    E2eQa,
}

impl ReporterSource {
    /// Queue priority (`Human` strictly outranks `E2eQa`).
    pub fn priority(self) -> u8 {
        match self {
            Self::Human => 100,
            Self::E2eQa => 10,
        }
    }
}

/// Reporter trust tier — derived strictly from the authenticated token / Hub grant.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReporterRole {
    Team,
    BetaTester,
    QaAgent,
}

/// Destination repository visibility class.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DestinationVisibility {
    Private,
    Public,
}

/// Capture-time & server-validated privacy stance.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PrivacyMode {
    Standard,
    Strict,
}

/// Normalized viewport bounding rectangle in `[0.0, 1.0]` (immune to DPR & zoom drift).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NormalizedRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl NormalizedRect {
    pub fn overlaps(&self, other: &Self) -> bool {
        let ax2 = self.x + self.width;
        let ay2 = self.y + self.height;
        let bx2 = other.x + other.width;
        let by2 = other.y + other.height;
        self.x < bx2 && ax2 > other.x && self.y < by2 && ay2 > other.y
    }
}

/// Universal cross-target element hit (mirrors `@dotwork/stage-protocol`'s `LiveHitTarget`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TargetHit {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pc_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inst_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub src_hint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layer_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selector: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_preview: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub breadcrumbs: Vec<String>,
    pub rect: NormalizedRect,
}

/// Vector mark or irreversible solid-fill redaction drawn on the frozen viewport.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Mark {
    Doodle {
        points: Vec<[f64; 2]>,
    },
    Arrow {
        from: [f64; 2],
        to: [f64; 2],
    },
    Pin {
        pin_number: u32,
        x: f64,
        y: f64,
        text: String,
    },
    /// Irreversible solid-fill redaction rect (never reversible blur).
    SolidRedact {
        rect: NormalizedRect,
    },
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScreenshotRefs {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub annotated_blob_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clean_blob_id: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CaptureContext {
    pub app: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub commit: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub recent_errors: Vec<String>,
}

/// Visual and structural evidence attached to one reporter `Submission`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Capture {
    pub note: String,
    #[serde(default)]
    pub targets: Vec<TargetHit>,
    #[serde(default)]
    pub marks: Vec<Mark>,
    #[serde(default)]
    pub screenshots: ScreenshotRefs,
    pub context: CaptureContext,
}

/// Consent receipt hashing the exact frozen payload + destination + privacy mode approved by the reporter.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConsentReceipt {
    pub payload_sha256: String,
    pub target_repo: String,
    pub destination_visibility: DestinationVisibility,
}

/// Input payload for `PUT /v1/submissions/{id}` (source & role come ONLY from auth token).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubmissionDraft {
    pub submission_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub follows_case_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<String>,
    pub privacy_mode: PrivacyMode,
    pub capture: Capture,
    pub consent: ConsentReceipt,
}

/// Status of an individual reporter's `Submission`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SubmissionStatus {
    Active,
    Withdrawn,
}

/// Durable reporter relationship (many `Submission`s may map to one `CanonicalCase`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Submission {
    pub submission_id: String,
    pub case_id: String,
    pub principal: PrincipalId,
    pub source: ReporterSource,
    pub role: ReporterRole,
    pub session_id: Option<String>,
    pub follows_case_id: Option<String>,
    pub privacy_mode: PrivacyMode,
    pub capture: Capture,
    pub consent: ConsentReceipt,
    pub status: SubmissionStatus,
    pub created_at: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GitHubIssueRef {
    pub repo: String,
    pub number: u64,
    pub url: String,
    pub state: GitHubIssueState,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GitHubIssueState {
    Open,
    Closed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GitHubPrRef {
    pub repo: String,
    pub number: u64,
    pub url: String,
    pub branch: String,
    pub head_sha: String,
    pub merged: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub merge_commit_sha: Option<String>,
}

/// SHA-bound verification + blind Fractal grade sheet gating Draft PR sign-off readiness.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GradePacket {
    pub head_sha: String,
    pub checks_passed: bool,
    pub conservative_score_over_11: f32,
    pub blockers: u32,
    pub sheet_md: String,
    pub recorded_at: u64,
}

impl GradePacket {
    /// True strictly when checks passed, zero blockers exist, `sheet_md` is non-empty,
    /// AND the grade matches the current PR head.
    pub fn clears_head(&self, current_head_sha: &str) -> bool {
        self.head_sha == current_head_sha
            && self.checks_passed
            && self.blockers == 0
            && !self.sheet_md.trim().is_empty()
    }
}

/// Engineering triage bucket mapped to GitHub labels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CaseKind {
    Bug,
    Polish,
    FeatureBacklog,
}

/// Durable engineering work item (`one` per deduplicated root defect).
/// Active turn, lease epoch (`launch_nonce`), revocation, and outbox are owned by embedded Honeycomb.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CanonicalCase {
    pub case_id: String,
    pub target_repo: String,
    pub destination_visibility: DestinationVisibility,
    pub app: String,
    pub kind: CaseKind,
    pub fingerprint: Option<String>,
    pub follows_case_id: Option<String>,
    pub priority: u8,
    pub lease_epoch: u64,
    pub active_lease_owner: Option<String>,
    pub lease_expires_at: Option<u64>,
    pub attempts_used: u32,
    pub max_attempts: u32,
    pub clarifications_used: u32,
    pub max_clarifications: u32,
    pub paused_reason: Option<String>,
    pub human_override_rev: u64,
    pub local_resolved_summary: Option<String>,
    pub github_issue: Option<GitHubIssueRef>,
    pub github_pr: Option<GitHubPrRef>,
    pub grade: Option<GradePacket>,
    pub created_at: u64,
    pub updated_at: u64,
}

impl CanonicalCase {
    /// Deterministic branch name per case so duplicate PRs cannot be spawned.
    pub fn branch_name(&self) -> String {
        format!("paraglide/{}", self.case_id)
    }

    /// True strictly when this case is open and eligible for fingerprint collapse.
    /// Paused/withdrawn, locally resolved, merged, or closed cases NEVER accept new dedup joins.
    pub fn is_open_for_dedup(&self) -> bool {
        if self.paused_reason.is_some() || self.local_resolved_summary.is_some() {
            return false;
        }
        if let Some(pr) = &self.github_pr {
            if pr.merged {
                return false;
            }
        }
        if let Some(issue) = &self.github_issue {
            if issue.state == GitHubIssueState::Closed {
                return false;
            }
        }
        true
    }
}

/// Strict visibility wall on every log entry — default is `Internal`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EntryAudience {
    Internal,
    ReporterVisible,
}

/// Entry kinds for the append-only case/submission conversation log.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CaseEntryKind {
    ReporterNote,
    ReporterReply,
    ClarifyingQuestion,
    MaintainerReply,
    InternalGitHubComment,
    RunnerDiagnostic,
    SystemAudit,
}

impl CaseEntryKind {
    /// Explicit allowlist of entry kinds permitted to cross into a reporter's drawer.
    pub fn is_allowlisted_for_reporter(self) -> bool {
        matches!(
            self,
            Self::ReporterNote
                | Self::ReporterReply
                | Self::ClarifyingQuestion
                | Self::MaintainerReply
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CaseEntry {
    pub entry_id: String,
    pub case_id: String,
    /// When set, entry is scoped strictly to this reporter `Submission`.
    pub submission_id: Option<String>,
    pub audience: EntryAudience,
    pub kind: CaseEntryKind,
    pub author_label: String,
    pub body: String,
    pub created_at: u64,
}

/// Honest, computed calm milestone shown in the reporter drawer (never stored as mutable truth).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "stage", rename_all = "snake_case")]
pub enum ReporterMilestone {
    Queued,
    Ticketed { issue_number: u64 },
    Running { attempt: u32, max_attempts: u32 },
    NeedsReporterReply,
    DraftPrPendingGrade { pr_number: u64 },
    DraftPrReady { pr_number: u64 },
    Merged,
    AvailableInNewerBuild { version: String },
    ShippedInYourBuild { version: String },
    UpdatedLocally { summary: String },
    PausedNeedsMaintainer,
    Withdrawn,
    Closed,
}

/// Reporter build-ancestry truth supplied by the host/release check.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BuildAvailability {
    Unknown,
    NotYetInBuild { newer_version: Option<String> },
    IncludedInReporterBuild { version: String },
}

/// Projected reporter-safe view of one `Submission` + its `CanonicalCase`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReporterSubmissionView {
    pub submission_id: String,
    pub case_id: String,
    pub milestone: ReporterMilestone,
    pub note: String,
    pub entries: Vec<ReporterEntryView>,
    pub has_screenshot: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReporterEntryView {
    pub entry_id: String,
    pub kind: CaseEntryKind,
    pub author_label: String,
    pub body: String,
    pub created_at: u64,
}

/// Pure domain validation & invariant errors.
#[derive(Debug, Error, PartialEq, Eq)]
pub enum DomainError {
    #[error("strict privacy violation: {0}")]
    StrictPrivacyViolation(String),
    #[error("submission note is empty")]
    EmptyNote,
    #[error("automated E2E QA submissions must include a non-empty fingerprint")]
    MissingQaFingerprint,
    #[error("consent digest mismatch: supplied '{supplied}', expected '{expected}'")]
    ConsentDigestMismatch { supplied: String, expected: String },
    #[error("idempotency conflict: submission '{0}' already exists with different payload hash")]
    IdempotencyConflict(String),
    #[error("blob conflict: blob '{0}' already exists with different owner or bytes")]
    BlobConflict(String),
    #[error("cannot reroute case from private destination to public repo '{0}' without renewed reporter consent")]
    VisibilityWideningRefused(String),
    #[error("stale lease epoch {got} (current epoch is {current})")]
    StaleLeaseEpoch { got: u64, current: u64 },
    #[error("no active lease on case '{0}'")]
    NoActiveLease(String),
    #[error("human override active (rev {0}); runner must abort")]
    HumanOverrideActive(u64),
    #[error("clarification ceiling reached ({0} max per case)")]
    ClarificationCeilingReached(u32),
    #[error("invalid grade packet: {0}")]
    InvalidGrade(String),
    #[error("invalid submission target: {0}")]
    InvalidSubmissionTarget(String),
    #[error("serialization failure: {0}")]
    Serialization(String),
    #[error("unauthorized: {0}")]
    Unauthorized(String),
    #[error("not found: {0}")]
    NotFound(String),
}

fn bp(v: f64) -> i64 {
    let clamped = if v.is_finite() {
        v.clamp(0.0, 1.0)
    } else {
        0.0
    };
    (clamped * 10_000.0).round() as i64
}

/// Computes a cross-language canonical SHA-256 hex digest over the full consent envelope:
/// `(capture, target_repo, destination_visibility, privacy_mode)`.
///
/// Uses clamped `[0, 1]` integer basis points (`round(clamp(v, 0, 1) * 10_000)`) and covers
/// every serialized wire field so Rust, JS, Swift, and Kotlin produce byte-identical hashes.
pub fn canonical_consent_sha256(
    capture: &Capture,
    target_repo: &str,
    destination_visibility: DestinationVisibility,
    privacy_mode: PrivacyMode,
) -> Result<String, DomainError> {
    let targets: Vec<serde_json::Value> = capture
        .targets
        .iter()
        .map(|t| {
            serde_json::json!([
                t.pc_id.as_deref().unwrap_or(""),
                t.inst_id.as_deref().unwrap_or(""),
                t.src_hint.as_deref().unwrap_or(""),
                t.layer_id.as_deref().unwrap_or(""),
                t.selector.as_deref().unwrap_or(""),
                t.label.as_deref().unwrap_or(""),
                t.text_preview.as_deref().unwrap_or(""),
                t.breadcrumbs,
                [bp(t.rect.x), bp(t.rect.y), bp(t.rect.width), bp(t.rect.height)]
            ])
        })
        .collect();
    let marks: Vec<serde_json::Value> = capture
        .marks
        .iter()
        .map(|m| match m {
            Mark::Doodle { points } => {
                let pts: Vec<[i64; 2]> = points.iter().map(|p| [bp(p[0]), bp(p[1])]).collect();
                serde_json::json!(["doodle", pts])
            }
            Mark::Arrow { from, to } => {
                serde_json::json!(["arrow", [bp(from[0]), bp(from[1])], [bp(to[0]), bp(to[1])]])
            }
            Mark::Pin {
                pin_number,
                x,
                y,
                text,
            } => serde_json::json!(["pin", pin_number, bp(*x), bp(*y), text]),
            Mark::SolidRedact { rect } => serde_json::json!([
                "solid_redact",
                [bp(rect.x), bp(rect.y), bp(rect.width), bp(rect.height)]
            ]),
        })
        .collect();

    let canonical = serde_json::json!([
        2,
        capture.note,
        target_repo,
        destination_visibility,
        privacy_mode,
        capture.context.app,
        capture.context.commit.as_deref().unwrap_or(""),
        capture.context.version.as_deref().unwrap_or(""),
        capture.context.env.as_deref().unwrap_or(""),
        capture.context.route.as_deref().unwrap_or(""),
        capture.context.recent_errors,
        capture.screenshots.annotated_blob_id.as_deref().unwrap_or(""),
        capture.screenshots.clean_blob_id.as_deref().unwrap_or(""),
        targets,
        marks
    ]);
    let bytes =
        serde_json::to_vec(&canonical).map_err(|e| DomainError::Serialization(e.to_string()))?;
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    Ok(hex::encode(hasher.finalize()))
}

/// Validates a `SubmissionDraft` fail-closed against `Strict` privacy, exact consent digest,
/// QA fingerprint, and solid-fill redaction invariants.
pub fn validate_submission_draft(
    draft: &SubmissionDraft,
    source: ReporterSource,
) -> Result<String, DomainError> {
    if draft.capture.note.trim().is_empty() {
        return Err(DomainError::EmptyNote);
    }

    if source == ReporterSource::E2eQa
        && draft
            .fingerprint
            .as_deref()
            .map(str::trim)
            .unwrap_or("")
            .is_empty()
    {
        return Err(DomainError::MissingQaFingerprint);
    }

    let expected_sha = canonical_consent_sha256(
        &draft.capture,
        &draft.consent.target_repo,
        draft.consent.destination_visibility,
        draft.privacy_mode,
    )?;
    if draft.consent.payload_sha256 != expected_sha {
        return Err(DomainError::ConsentDigestMismatch {
            supplied: draft.consent.payload_sha256.clone(),
            expected: expected_sha,
        });
    }

    if draft.privacy_mode == PrivacyMode::Strict {
        if draft.capture.screenshots.annotated_blob_id.is_some()
            || draft.capture.screenshots.clean_blob_id.is_some()
        {
            return Err(DomainError::StrictPrivacyViolation(
                "screenshots are forbidden in strict privacy mode".into(),
            ));
        }
        if draft.capture.context.route.is_some() {
            return Err(DomainError::StrictPrivacyViolation(
                "route metadata is forbidden in strict privacy mode".into(),
            ));
        }
        if !draft.capture.context.recent_errors.is_empty() {
            return Err(DomainError::StrictPrivacyViolation(
                "recent_errors buffer must be empty in strict privacy mode".into(),
            ));
        }
        for target in &draft.capture.targets {
            if target.label.is_some()
                || target.selector.is_some()
                || target.text_preview.is_some()
                || !target.breadcrumbs.is_empty()
            {
                return Err(DomainError::StrictPrivacyViolation(
                    "target label, selector, text_preview, and breadcrumbs are forbidden in strict privacy mode".into(),
                ));
            }
        }
    }

    // Ensure no target under a `SolidRedact` region still carries `text_preview` or `label`.
    let redactions: Vec<&NormalizedRect> = draft
        .capture
        .marks
        .iter()
        .filter_map(|m| match m {
            Mark::SolidRedact { rect } => Some(rect),
            _ => None,
        })
        .collect();
    for target in &draft.capture.targets {
        if (target.text_preview.is_some() || target.label.is_some())
            && redactions.iter().any(|r| target.rect.overlaps(r))
        {
            return Err(DomainError::StrictPrivacyViolation(
                "target under a solid-fill redaction rect must strip text_preview and label".into(),
            ));
        }
    }

    Ok(expected_sha)
}

/// Strips `text_preview` and `label` from any target overlapping a `SolidRedact` region.
pub fn apply_solid_redactions_to_targets(capture: &mut Capture) {
    let redactions: Vec<NormalizedRect> = capture
        .marks
        .iter()
        .filter_map(|m| match m {
            Mark::SolidRedact { rect } => Some(rect.clone()),
            _ => None,
        })
        .collect();
    if redactions.is_empty() {
        return;
    }
    for target in &mut capture.targets {
        if redactions.iter().any(|r| target.rect.overlaps(r)) {
            target.text_preview = None;
            target.label = None;
        }
    }
}

/// Refuses rerouting a case from a `Private` destination to a `Public` repository.
pub fn validate_reroute(
    current: DestinationVisibility,
    next_repo: &str,
    next_visibility: DestinationVisibility,
) -> Result<(), DomainError> {
    if current == DestinationVisibility::Private && next_visibility == DestinationVisibility::Public
    {
        return Err(DomainError::VisibilityWideningRefused(
            next_repo.to_string(),
        ));
    }
    Ok(())
}

/// Neutralizes GitHub markdown syntax (`@mentions`, `(@mentions)`, closing keywords with optional
/// colon, HTML comments, remote markdown images, and HTML `<img` tags).
pub fn sanitize_for_github_markdown(raw: &str) -> String {
    let mut out = raw
        .replace("<!--", "< !--")
        .replace("-->", "-- >")
        .replace("<img", "&lt;img")
        .replace("<IMG", "&lt;IMG");

    while let Some(start) = out.find("![") {
        if let Some(mid_rel) = out[start..].find("](") {
            let mid = start + mid_rel;
            if let Some(end_rel) = out[mid..].find(')') {
                let end = mid + end_rel + 1;
                let alt = out[start + 2..mid].to_string();
                out.replace_range(start..end, &format!("[stripped-image: {alt}]"));
                continue;
            }
        }
        break;
    }

    let mut cleaned_lines = Vec::new();
    for line in out.lines() {
        let mut words = Vec::new();
        for word in line.split(' ') {
            // Handle `@user`, `(@user)`, `[@user]`
            if let Some(at_pos) = word.find('@') {
                let prefix = &word[..at_pos];
                let after = &word[at_pos + 1..];
                let handle_len = after
                    .bytes()
                    .take_while(|b| b.is_ascii_alphanumeric() || *b == b'-' || *b == b'_')
                    .count();
                if (prefix.is_empty() || prefix.chars().all(|c| matches!(c, '(' | '[' | '"' | '\'')))
                    && handle_len > 0
                {
                    let handle = &after[..handle_len];
                    let suffix = &after[handle_len..];
                    words.push(format!("{prefix}`@{handle}`{suffix}"));
                    continue;
                }
            }
            let trimmed = word.trim_end_matches([':', ',', ';', '.']).to_ascii_lowercase();
            if matches!(
                trimmed.as_str(),
                "close"
                    | "closes"
                    | "closed"
                    | "fix"
                    | "fixes"
                    | "fixed"
                    | "resolve"
                    | "resolves"
                    | "resolved"
            ) {
                words.push(format!("`{word}`"));
            } else {
                words.push(word.to_string());
            }
        }
        cleaned_lines.push(words.join(" "));
    }
    cleaned_lines.join("\n")
}

/// Computes the honest calm milestone for one specific `Submission` at `now` (never stored).
pub fn compute_milestone(
    submission: &Submission,
    case: &CanonicalCase,
    has_unanswered_question_for_submission: bool,
    availability: &BuildAvailability,
    now: u64,
) -> ReporterMilestone {
    if submission.status == SubmissionStatus::Withdrawn {
        return ReporterMilestone::Withdrawn;
    }
    if let Some(summary) = &case.local_resolved_summary {
        return ReporterMilestone::UpdatedLocally {
            summary: summary.clone(),
        };
    }
    if let Some(pr) = &case.github_pr {
        if pr.merged {
            return match availability {
                BuildAvailability::IncludedInReporterBuild { version } => {
                    ReporterMilestone::ShippedInYourBuild {
                        version: version.clone(),
                    }
                }
                BuildAvailability::NotYetInBuild {
                    newer_version: Some(version),
                } => ReporterMilestone::AvailableInNewerBuild {
                    version: version.clone(),
                },
                _ => ReporterMilestone::Merged,
            };
        }
        if case.paused_reason.is_some() {
            return ReporterMilestone::PausedNeedsMaintainer;
        }
        if has_unanswered_question_for_submission {
            return ReporterMilestone::NeedsReporterReply;
        }
        let graded_current_head = case
            .grade
            .as_ref()
            .map(|g| g.clears_head(&pr.head_sha))
            .unwrap_or(false);
        return if graded_current_head {
            ReporterMilestone::DraftPrReady {
                pr_number: pr.number,
            }
        } else {
            ReporterMilestone::DraftPrPendingGrade {
                pr_number: pr.number,
            }
        };
    }
    if let Some(issue) = &case.github_issue {
        if issue.state == GitHubIssueState::Closed {
            return ReporterMilestone::Closed;
        }
    }
    if case.paused_reason.is_some() {
        return ReporterMilestone::PausedNeedsMaintainer;
    }
    if has_unanswered_question_for_submission {
        return ReporterMilestone::NeedsReporterReply;
    }

    let lease_live = case.active_lease_owner.is_some()
        && case.lease_expires_at.is_some_and(|exp| exp > now);
    if lease_live {
        return ReporterMilestone::Running {
            attempt: case.attempts_used.max(1),
            max_attempts: case.max_attempts,
        };
    }
    if case.attempts_used >= case.max_attempts {
        return ReporterMilestone::PausedNeedsMaintainer;
    }
    if let Some(issue) = &case.github_issue {
        return ReporterMilestone::Ticketed {
            issue_number: issue.number,
        };
    }
    ReporterMilestone::Queued
}

/// Projects one `Submission` strictly via the explicit reporter-visible allowlist.
pub fn project_submission_for_reporter(
    submission: &Submission,
    case: &CanonicalCase,
    all_case_entries: &[CaseEntry],
    has_unanswered_question_for_submission: bool,
    availability: &BuildAvailability,
    now: u64,
) -> ReporterSubmissionView {
    let entries = all_case_entries
        .iter()
        .filter(|e| e.audience == EntryAudience::ReporterVisible)
        .filter(|e| e.kind.is_allowlisted_for_reporter())
        .filter(|e| match &e.submission_id {
            Some(sid) => sid == &submission.submission_id,
            None => true,
        })
        .map(|e| ReporterEntryView {
            entry_id: e.entry_id.clone(),
            kind: e.kind,
            author_label: e.author_label.clone(),
            body: e.body.clone(),
            created_at: e.created_at,
        })
        .collect();

    let milestone = compute_milestone(
        submission,
        case,
        has_unanswered_question_for_submission,
        availability,
        now,
    );

    ReporterSubmissionView {
        submission_id: submission.submission_id.clone(),
        case_id: submission.case_id.clone(),
        milestone,
        note: submission.capture.note.clone(),
        entries,
        has_screenshot: submission.capture.screenshots.annotated_blob_id.is_some()
            || submission.capture.screenshots.clean_blob_id.is_some(),
    }
}

/// Pure Honeycomb `Policy` adapter used when embedding `honeycomb-core` inside `paraglide`.
#[derive(Debug, Default, Clone, Copy)]
pub struct ParaglideHoneycombPolicy;

impl Policy for ParaglideHoneycombPolicy {
    fn authorize(&self, _req: &PolicyRequest<'_>) -> PolicyDecision {
        PolicyDecision::Allow
    }

    fn can_observe(&self, _ctx: &ExecutionContext, _entry: &Entry) -> bool {
        true
    }

    fn evaluate_action(
        &self,
        _ctx: &ExecutionContext,
        _intent: &ActionIntent,
        _ledger: &GateLedger<'_>,
    ) -> ActionDecision {
        let mut taints = BTreeSet::new();
        taints.insert(TaintLabel::new(TAINT_UNTRUSTED_INBOUND));
        ActionDecision::Allow {
            potential_taints: taints,
            consume_gates: vec![],
            policy_version: "paraglide-v1".to_string(),
        }
    }
}
