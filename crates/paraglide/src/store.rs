#![forbid(unsafe_code)]

//! SQLite WAL persistence kernel embedding `honeycomb-core` + `honeycomb-store-sqlite`
//! as the authoritative coordination engine in ONE atomic transaction.
//!
//! - Honeycomb owns rooms, turns (`Claim`, `StartTurn`, `Settle`, `EndTurn`),
//!   clarifying `Request`s (`OpenRequests`, `AnswerRequest`), `RevokeAuthority`,
//!   `Stop`, and durable `honeycomb_outbox` records.
//! - Paraglide owns `Submission`, `CanonicalCase` metadata/GitHub refs/grades,
//!   tombstones, private erasable blobs, and allowlisted reporter entries.
//! - Every row decoder fails closed on corrupt persisted JSON (zero `.unwrap_or`).

use std::collections::BTreeSet;
use std::path::Path;
use std::time::Duration;

use honeycomb_core::{
    apply, create_room, ApplyOutput, AuthorityRef, Caller, Command, CreateRoomSpec,
    EndTurnDisposition, HostAuthority, LaunchNonce, OpaquePayload, ParticipantId, RequestId,
    RequestSpec, RoomId, RoomState, SendBody, SettleMode, StopTarget, Subscription, TaintLabel,
    ThreadId, Timestamp, TurnId, TurnOutput, TurnPhase, Verdict, WaitMode,
};
use honeycomb_store_sqlite::{
    commit_in, load_in, migrate as migrate_honeycomb, CommitOutcome,
};
use rusqlite::types::Type;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use thiserror::Error;
use uuid::Uuid;

use crate::domain::{
    project_submission_for_reporter, validate_reroute, validate_submission_draft,
    BuildAvailability, CanonicalCase, CaseEntry, CaseEntryKind, CaseKind, Capture,
    DestinationVisibility, DomainError, EntryAudience, GitHubIssueRef, GitHubIssueState,
    GitHubPrRef, GradePacket, ParaglideHoneycombPolicy, PrincipalId, ReporterRole,
    ReporterSource, ReporterSubmissionView, Submission, SubmissionDraft, SubmissionStatus,
    DEFAULT_MAX_ATTEMPTS, DEFAULT_MAX_CLARIFICATIONS, TAINT_UNTRUSTED_INBOUND,
};

#[derive(Debug, Error)]
pub enum StoreError {
    #[error(transparent)]
    Domain(#[from] DomainError),
    #[error("sqlite error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("honeycomb sqlite error: {0}")]
    HoneycombSqlite(#[from] honeycomb_store_sqlite::SqliteStoreError),
    #[error("honeycomb core error: {0}")]
    HoneycombCore(#[from] honeycomb_core::CoreError),
    #[error("honeycomb optimistic concurrency conflict at rev {0}")]
    HoneycombConflict(u64),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
}

/// Authenticated caller context derived strictly from a verified token.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthContext {
    pub principal: PrincipalId,
    pub source: ReporterSource,
    pub role: ReporterRole,
}

/// Pending external publication intent derived from Honeycomb's durable `honeycomb_outbox`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OutboxIntent {
    pub room_id: String,
    pub case_id: String,
    pub rev: u64,
    pub idx: u32,
    pub marker: String,
}

/// Atomic lease returned to a Studio/local runner on claim (ONLY active submissions included).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ClaimedJob {
    pub case: CanonicalCase,
    pub submissions: Vec<Submission>,
    pub entries: Vec<CaseEntry>,
    pub lease_epoch: u64,
    pub human_override_rev: u64,
}

/// Private blob record stored exclusively in Paraglide Hub (erasable immediately on redact).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrivateBlob {
    pub blob_id: String,
    pub submission_id: Option<String>,
    pub principal_key: String,
    pub content_type: String,
    pub bytes: Vec<u8>,
}

/// Durable SQLite WAL store composing Paraglide domain tables + Honeycomb coordination atomically.
pub struct ParaglideStore {
    conn: Connection,
}

fn decode_json_col<T: DeserializeOwned>(raw: &str, col_idx: usize) -> rusqlite::Result<T> {
    serde_json::from_str(raw)
        .map_err(|e| rusqlite::Error::FromSqlConversionFailure(col_idx, Type::Text, Box::new(e)))
}

fn decode_opt_json_col<T: DeserializeOwned>(
    raw: Option<String>,
    col_idx: usize,
) -> rusqlite::Result<Option<T>> {
    match raw {
        Some(s) => decode_json_col(&s, col_idx).map(Some),
        None => Ok(None),
    }
}

fn room_id_for_case(case_id: &str) -> RoomId {
    RoomId::new(format!("paraglide:{case_id}"))
}

fn main_thread_id() -> ThreadId {
    ThreadId::new("main")
}

fn runner_participant() -> ParticipantId {
    ParticipantId::new("runner:studio")
}

fn reporter_participant(principal: &PrincipalId) -> ParticipantId {
    ParticipantId::new(format!("reporter:{}", principal.canonical_key()))
}

fn commit_hc(tx: &Transaction<'_>, unit: &honeycomb_core::CommitUnit) -> Result<(), StoreError> {
    match commit_in(tx, unit)? {
        CommitOutcome::Committed { .. } => Ok(()),
        CommitOutcome::Conflict { current_rev } => Err(StoreError::HoneycombConflict(current_rev)),
    }
}

impl ParaglideStore {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, StoreError> {
        if let Some(parent) = path.as_ref().parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).map_err(|e| {
                    rusqlite::Error::ToSqlConversionFailure(Box::new(e))
                })?;
            }
        }
        let conn = Connection::open(path)?;
        conn.busy_timeout(Duration::from_secs(5))?;
        let store = Self { conn };
        store.migrate()?;
        Ok(store)
    }

    pub fn open_in_memory() -> Result<Self, StoreError> {
        let conn = Connection::open_in_memory()?;
        conn.busy_timeout(Duration::from_secs(5))?;
        let store = Self { conn };
        store.migrate()?;
        Ok(store)
    }

    fn migrate(&self) -> Result<(), StoreError> {
        migrate_honeycomb(&self.conn)?;
        self.conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS paraglide_schema_version (
                version INTEGER PRIMARY KEY NOT NULL
            );
            INSERT OR IGNORE INTO paraglide_schema_version (version) VALUES (2);

            CREATE TABLE IF NOT EXISTS paraglide_cases (
                case_id                TEXT PRIMARY KEY NOT NULL,
                target_repo            TEXT NOT NULL,
                destination_visibility TEXT NOT NULL,
                app                    TEXT NOT NULL,
                kind                   TEXT NOT NULL,
                fingerprint            TEXT,
                follows_case_id        TEXT,
                priority               INTEGER NOT NULL,
                lease_epoch            INTEGER NOT NULL DEFAULT 0,
                active_turn_id         TEXT,
                active_lease_owner     TEXT,
                lease_expires_at       INTEGER,
                attempts_used          INTEGER NOT NULL DEFAULT 0,
                max_attempts           INTEGER NOT NULL,
                clarifications_used    INTEGER NOT NULL DEFAULT 0,
                max_clarifications     INTEGER NOT NULL,
                paused_reason          TEXT,
                human_override_rev     INTEGER NOT NULL DEFAULT 0,
                local_resolved_summary TEXT,
                github_issue_json      TEXT,
                github_pr_json         TEXT,
                grade_json             TEXT,
                created_at             INTEGER NOT NULL,
                updated_at             INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS paraglide_cases_fp_idx
                ON paraglide_cases (target_repo, app, destination_visibility, fingerprint)
                WHERE fingerprint IS NOT NULL;

            CREATE TABLE IF NOT EXISTS paraglide_submissions (
                submission_id   TEXT PRIMARY KEY NOT NULL,
                case_id         TEXT NOT NULL REFERENCES paraglide_cases(case_id),
                principal_key   TEXT NOT NULL,
                principal_json  TEXT NOT NULL,
                source          TEXT NOT NULL,
                role            TEXT NOT NULL,
                session_id      TEXT,
                follows_case_id TEXT,
                privacy_mode    TEXT NOT NULL,
                capture_json    TEXT NOT NULL,
                payload_sha256  TEXT NOT NULL,
                consent_json    TEXT NOT NULL,
                status          TEXT NOT NULL,
                created_at      INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS paraglide_submissions_principal_idx
                ON paraglide_submissions (principal_key, created_at DESC);
            CREATE INDEX IF NOT EXISTS paraglide_submissions_case_idx
                ON paraglide_submissions (case_id);

            CREATE TABLE IF NOT EXISTS paraglide_tombstones (
                submission_id TEXT PRIMARY KEY NOT NULL,
                principal_key TEXT NOT NULL,
                deleted_at    INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS paraglide_entries (
                entry_id             TEXT PRIMARY KEY NOT NULL,
                case_id              TEXT NOT NULL REFERENCES paraglide_cases(case_id),
                submission_id        TEXT,
                honeycomb_request_id TEXT,
                audience             TEXT NOT NULL,
                kind                 TEXT NOT NULL,
                author_label         TEXT NOT NULL,
                body                 TEXT NOT NULL,
                created_at           INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS paraglide_entries_case_idx
                ON paraglide_entries (case_id, created_at ASC);

            CREATE TABLE IF NOT EXISTS paraglide_blobs (
                blob_id       TEXT PRIMARY KEY NOT NULL,
                submission_id TEXT,
                principal_key TEXT NOT NULL,
                content_type  TEXT NOT NULL,
                bytes         BLOB NOT NULL,
                created_at    INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS paraglide_revocations (
                principal_key TEXT PRIMARY KEY NOT NULL,
                revoked_at    INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS paraglide_github_post_intents (
                case_id       TEXT PRIMARY KEY NOT NULL,
                state         TEXT NOT NULL,
                reason        TEXT,
                updated_at    INTEGER NOT NULL
            );
            ",
        )?;
        Ok(())
    }

    /// Exposes the embedded Honeycomb `RoomState` for a case (useful for verification & inspection).
    pub fn honeycomb_room(&self, case_id: &str) -> Result<Option<RoomState>, StoreError> {
        let raw: Option<String> = self
            .conn
            .query_row(
                "SELECT state_json FROM honeycomb_rooms WHERE room_id = ?1",
                params![room_id_for_case(case_id).as_str()],
                |r| r.get(0),
            )
            .optional()?;
        match raw {
            Some(s) => Ok(Some(serde_json::from_str(&s)?)),
            None => Ok(None),
        }
    }

    /// Returns earliest active lease expiry timestamp (for timed dispatcher wakes).
    pub fn next_lease_expiry(&self) -> Result<Option<u64>, StoreError> {
        let min_exp: Option<i64> = self
            .conn
            .query_row(
                "SELECT MIN(lease_expires_at) FROM paraglide_cases
                 WHERE active_lease_owner IS NOT NULL AND paused_reason IS NULL AND local_resolved_summary IS NULL",
                [],
                |r| r.get(0),
            )
            .optional()?
            .flatten();
        Ok(min_exp.map(|v| v as u64))
    }

    pub fn revoke_principal(&mut self, principal: &PrincipalId, now: u64) -> Result<(), StoreError> {
        self.conn.execute(
            "INSERT OR REPLACE INTO paraglide_revocations (principal_key, revoked_at) VALUES (?1, ?2)",
            params![principal.canonical_key(), now as i64],
        )?;
        Ok(())
    }

    fn ensure_not_revoked(tx: &Transaction<'_>, principal: &PrincipalId) -> Result<(), StoreError> {
        let revoked: Option<i64> = tx
            .query_row(
                "SELECT revoked_at FROM paraglide_revocations WHERE principal_key = ?1",
                params![principal.canonical_key()],
                |row| row.get(0),
            )
            .optional()?;
        if revoked.is_some() {
            return Err(DomainError::Unauthorized("principal grant has been revoked".into()).into());
        }
        Ok(())
    }

    /// Create-only private blob upload (idempotent ONLY for same owner + identical bytes; preserves `submission_id`).
    pub fn put_blob(
        &mut self,
        auth: &AuthContext,
        blob_id: &str,
        submission_id: Option<&str>,
        content_type: &str,
        bytes: &[u8],
        now: u64,
    ) -> Result<(), StoreError> {
        let tx = self.conn.transaction()?;
        Self::ensure_not_revoked(&tx, &auth.principal)?;
        let caller_key = auth.principal.canonical_key();

        let existing: Option<(String, Vec<u8>)> = tx
            .query_row(
                "SELECT principal_key, bytes FROM paraglide_blobs WHERE blob_id = ?1",
                params![blob_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;

        if let Some((owner_key, existing_bytes)) = existing {
            if owner_key != caller_key || existing_bytes != bytes {
                return Err(DomainError::BlobConflict(blob_id.to_string()).into());
            }
            // Idempotent retry: preserve existing `submission_id` (only fill if currently NULL).
            if let Some(sid) = submission_id {
                tx.execute(
                    "UPDATE paraglide_blobs SET submission_id = COALESCE(submission_id, ?1) WHERE blob_id = ?2",
                    params![sid, blob_id],
                )?;
            }
            tx.commit()?;
            return Ok(());
        }

        tx.execute(
            "INSERT INTO paraglide_blobs (blob_id, submission_id, principal_key, content_type, bytes, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![blob_id, submission_id, caller_key, content_type, bytes, now as i64],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Fetches a private blob strictly if the caller owns it (or holds `Team` maintainer role).
    pub fn get_blob(
        &self,
        auth: &AuthContext,
        blob_id: &str,
    ) -> Result<Option<PrivateBlob>, StoreError> {
        let revoked: Option<i64> = self
            .conn
            .query_row(
                "SELECT revoked_at FROM paraglide_revocations WHERE principal_key = ?1",
                params![auth.principal.canonical_key()],
                |row| row.get(0),
            )
            .optional()?;
        if revoked.is_some() {
            return Err(DomainError::Unauthorized("principal grant has been revoked".into()).into());
        }
        let row = self
            .conn
            .query_row(
                "SELECT blob_id, submission_id, principal_key, content_type, bytes FROM paraglide_blobs WHERE blob_id = ?1",
                params![blob_id],
                |r| {
                    Ok(PrivateBlob {
                        blob_id: r.get(0)?,
                        submission_id: r.get(1)?,
                        principal_key: r.get(2)?,
                        content_type: r.get(3)?,
                        bytes: r.get(4)?,
                    })
                },
            )
            .optional()?;
        if let Some(blob) = row {
            if blob.principal_key != auth.principal.canonical_key()
                && auth.role != ReporterRole::Team
            {
                return Err(DomainError::Unauthorized("blob belongs to another reporter".into()).into());
            }
            return Ok(Some(blob));
        }
        Ok(None)
    }

    /// Immediately erases a private blob and scrubs references from its owning `Submission`.
    pub fn delete_blob(&mut self, auth: &AuthContext, blob_id: &str) -> Result<bool, StoreError> {
        let tx = self.conn.transaction()?;
        Self::ensure_not_revoked(&tx, &auth.principal)?;
        let owner: Option<(String, Option<String>)> = tx
            .query_row(
                "SELECT principal_key, submission_id FROM paraglide_blobs WHERE blob_id = ?1",
                params![blob_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((owner_key, maybe_sub_id)) = owner else {
            return Ok(false);
        };
        if owner_key != auth.principal.canonical_key() && auth.role != ReporterRole::Team {
            return Err(DomainError::Unauthorized("cannot delete another reporter's blob".into()).into());
        }
        tx.execute("DELETE FROM paraglide_blobs WHERE blob_id = ?1", params![blob_id])?;

        let mut stmt = tx.prepare(
            "SELECT submission_id, capture_json FROM paraglide_submissions WHERE principal_key = ?1",
        )?;
        let rows: Vec<(String, String)> = stmt
            .query_map(params![owner_key], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<Result<_, _>>()?;
        drop(stmt);

        for (sid, capture_json) in rows {
            if maybe_sub_id.as_deref().is_some_and(|m| m != sid) {
                continue;
            }
            let mut capture: Capture = serde_json::from_str(&capture_json)?;
            let mut changed = false;
            if capture.screenshots.annotated_blob_id.as_deref() == Some(blob_id) {
                capture.screenshots.annotated_blob_id = None;
                changed = true;
            }
            if capture.screenshots.clean_blob_id.as_deref() == Some(blob_id) {
                capture.screenshots.clean_blob_id = None;
                changed = true;
            }
            if changed {
                tx.execute(
                    "UPDATE paraglide_submissions SET capture_json = ?1 WHERE submission_id = ?2",
                    params![serde_json::to_string(&capture)?, sid],
                )?;
            }
        }

        tx.commit()?;
        Ok(true)
    }

    /// Idempotently accepts `PUT /v1/submissions/{id}`, verifies the canonical consent digest,
    /// collapses open matching fingerprints onto one `CanonicalCase`, and commits Honeycomb state atomically.
    pub fn upsert_submission(
        &mut self,
        auth: &AuthContext,
        draft: SubmissionDraft,
        now: u64,
    ) -> Result<Submission, StoreError> {
        let computed_sha = validate_submission_draft(&draft, auth.source)?;

        let tx = self.conn.transaction()?;
        Self::ensure_not_revoked(&tx, &auth.principal)?;

        let tombstoned: Option<i64> = tx
            .query_row(
                "SELECT deleted_at FROM paraglide_tombstones WHERE submission_id = ?1",
                params![draft.submission_id],
                |r| r.get(0),
            )
            .optional()?;
        if tombstoned.is_some() {
            return Err(DomainError::Unauthorized(
                "submission was previously withdrawn (tombstone present)".into(),
            )
            .into());
        }

        if let Some(existing) = Self::load_submission_in(&tx, &draft.submission_id)? {
            let stored_sha: String = tx.query_row(
                "SELECT payload_sha256 FROM paraglide_submissions WHERE submission_id = ?1",
                params![draft.submission_id],
                |r| r.get(0),
            )?;
            if existing.principal != auth.principal {
                return Err(DomainError::Unauthorized("submission owned by another principal".into()).into());
            }
            if stored_sha != computed_sha {
                return Err(DomainError::IdempotencyConflict(draft.submission_id).into());
            }
            return Ok(existing);
        }

        let vis_str = serde_json::to_string(&draft.consent.destination_visibility)?;
        let mut matched_case: Option<CanonicalCase> = None;
        let mut regression_follows = draft.follows_case_id.clone();

        if let Some(fp) = &draft.fingerprint {
            let mut stmt = tx.prepare(
                "SELECT case_id FROM paraglide_cases
                 WHERE target_repo = ?1 AND app = ?2 AND destination_visibility = ?3 AND fingerprint = ?4
                 ORDER BY created_at DESC",
            )?;
            let candidate_ids: Vec<String> = stmt
                .query_map(
                    params![draft.consent.target_repo, draft.capture.context.app, vis_str, fp],
                    |r| r.get(0),
                )?
                .collect::<Result<_, _>>()?;
            drop(stmt);

            for cid in candidate_ids {
                if let Some(c) = Self::load_case_in(&tx, &cid)? {
                    if c.is_open_for_dedup() {
                        matched_case = Some(c);
                        break;
                    } else if regression_follows.is_none() {
                        regression_follows = Some(c.case_id);
                    }
                }
            }
        }

        let case_id = if let Some(mut existing_case) = matched_case {
            let next_priority = existing_case.priority.max(auth.source.priority());
            if next_priority > existing_case.priority {
                existing_case.priority = next_priority;
                tx.execute(
                    "UPDATE paraglide_cases SET priority = ?1, updated_at = ?2 WHERE case_id = ?3",
                    params![next_priority as i64, now as i64, existing_case.case_id],
                )?;
            }
            // Seat the joining reporter and send their submission notice into Honeycomb too!
            Self::record_honeycomb_intake_in(
                &tx,
                &existing_case.case_id,
                &draft.submission_id,
                &auth.principal,
                now,
            )?;
            existing_case.case_id
        } else {
            let new_case_id = format!("case-{}", Uuid::new_v4().simple());
            let kind_str = serde_json::to_string(&CaseKind::Bug)?;
            tx.execute(
                "INSERT INTO paraglide_cases (
                    case_id, target_repo, destination_visibility, app, kind, fingerprint,
                    follows_case_id, priority, lease_epoch, attempts_used, max_attempts,
                    clarifications_used, max_clarifications, human_override_rev, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, 0, ?9, 0, ?10, 0, ?11, ?11)",
                params![
                    new_case_id,
                    draft.consent.target_repo,
                    vis_str,
                    draft.capture.context.app,
                    kind_str,
                    draft.fingerprint,
                    regression_follows,
                    auth.source.priority() as i64,
                    DEFAULT_MAX_ATTEMPTS as i64,
                    DEFAULT_MAX_CLARIFICATIONS as i64,
                    now as i64,
                ],
            )?;

            // Commit Honeycomb room creation + tainted intake message + durable `honeycomb_outbox` atomically!
            Self::record_honeycomb_intake_in(
                &tx,
                &new_case_id,
                &draft.submission_id,
                &auth.principal,
                now,
            )?;

            new_case_id
        };

        let submission = Submission {
            submission_id: draft.submission_id.clone(),
            case_id: case_id.clone(),
            principal: auth.principal.clone(),
            source: auth.source,
            role: auth.role,
            session_id: draft.session_id,
            follows_case_id: regression_follows,
            privacy_mode: draft.privacy_mode,
            capture: draft.capture,
            consent: draft.consent,
            status: SubmissionStatus::Active,
            created_at: now,
        };

        tx.execute(
            "INSERT INTO paraglide_submissions (
                submission_id, case_id, principal_key, principal_json, source, role,
                session_id, follows_case_id, privacy_mode, capture_json, payload_sha256,
                consent_json, status, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
            params![
                submission.submission_id,
                submission.case_id,
                submission.principal.canonical_key(),
                serde_json::to_string(&submission.principal)?,
                serde_json::to_string(&submission.source)?,
                serde_json::to_string(&submission.role)?,
                submission.session_id,
                submission.follows_case_id,
                serde_json::to_string(&submission.privacy_mode)?,
                serde_json::to_string(&submission.capture)?,
                computed_sha,
                serde_json::to_string(&submission.consent)?,
                serde_json::to_string(&submission.status)?,
                now as i64,
            ],
        )?;

        for blob_id in [
            submission.capture.screenshots.annotated_blob_id.as_deref(),
            submission.capture.screenshots.clean_blob_id.as_deref(),
        ]
        .into_iter()
        .flatten()
        {
            tx.execute(
                "UPDATE paraglide_blobs SET submission_id = ?1 WHERE blob_id = ?2 AND principal_key = ?3",
                params![submission.submission_id, blob_id, submission.principal.canonical_key()],
            )?;
        }

        Self::insert_entry_in(
            &tx,
            &case_id,
            Some(&submission.submission_id),
            None,
            EntryAudience::ReporterVisible,
            CaseEntryKind::ReporterNote,
            &submission.principal.subject,
            &submission.capture.note,
            now,
        )?;

        tx.commit()?;
        Ok(submission)
    }

    fn record_honeycomb_intake_in(
        tx: &Transaction<'_>,
        case_id: &str,
        submission_id: &str,
        principal: &PrincipalId,
        now: u64,
    ) -> Result<(), StoreError> {
        let policy = ParaglideHoneycombPolicy;
        let host = HostAuthority::system();
        let room_id = room_id_for_case(case_id);
        let thread_id = main_thread_id();
        let reporter_id = reporter_participant(principal);

        if load_in(tx, &room_id)?.is_none() {
            let spec = CreateRoomSpec::new(room_id.clone(), format!("boot-{case_id}"))
                .with_main_thread(thread_id.clone())
                .with_external_ref(case_id.to_string())
                .with_seat(reporter_id.clone(), [Subscription::Addressed])
                .with_seat(runner_participant(), [Subscription::Addressed]);
            let unit = create_room(&host, &policy, spec, Timestamp(now))?;
            commit_hc(tx, &unit)?;
        } else if let Some(room) = load_in(tx, &room_id)? {
            if !room.seats.contains_key(&reporter_id) {
                let mut subs = BTreeSet::new();
                subs.insert(Subscription::Addressed);
                let unit = apply(
                    &room,
                    &policy,
                    Command::SetSeat {
                        host: &host,
                        participant_id: reporter_id.clone(),
                        subscriptions: subs,
                    },
                    Timestamp(now),
                )?;
                commit_hc(tx, &unit)?;
            }
        }

        if let Some(room) = load_in(tx, &room_id)? {
            let caller = Caller::authenticate(
                reporter_id,
                [AuthorityRef::new(format!("submission:{submission_id}"))],
            );
            let mut taints = BTreeSet::new();
            taints.insert(TaintLabel::new(TAINT_UNTRUSTED_INBOUND));
            // Store ONLY an opaque submission reference (never raw private prose) in Honeycomb
            // so withdrawing a submission leaves zero lingering private text in Honeycomb!
            let payload = format!("<!-- paraglide:case={case_id} submission={submission_id} -->");
            let unit = apply(
                &room,
                &policy,
                Command::Send {
                    caller: &caller,
                    thread_id,
                    to: vec![runner_participant()],
                    send_key: Some(format!("intake-{submission_id}")),
                    profile_hint: None,
                    refs: vec![],
                    taints,
                    body: SendBody::say(payload),
                },
                Timestamp(now),
            )?;
            commit_hc(tx, &unit)?;
        }
        Ok(())
    }

    /// Withdraws a `Submission` (leaving a tombstone even if unknown), scrubs its capture & entries,
    /// deletes its blobs, revokes its Honeycomb authority, and stops the case ONLY if 0 active submissions remain.
    pub fn get_submission_case_id(&self, submission_id: &str) -> Result<Option<String>, StoreError> {
        let cid: Option<String> = self
            .conn
            .query_row(
                "SELECT case_id FROM paraglide_submissions WHERE submission_id = ?1",
                params![submission_id],
                |r| r.get(0),
            )
            .optional()?;
        Ok(cid)
    }

    pub fn withdraw_submission(
        &mut self,
        auth: &AuthContext,
        submission_id: &str,
        now: u64,
    ) -> Result<bool, StoreError> {
        let tx = self.conn.transaction()?;
        Self::ensure_not_revoked(&tx, &auth.principal)?;

        tx.execute(
            "INSERT OR IGNORE INTO paraglide_tombstones (submission_id, principal_key, deleted_at)
             VALUES (?1, ?2, ?3)",
            params![submission_id, auth.principal.canonical_key(), now as i64],
        )?;

        let Some(sub) = Self::load_submission_in(&tx, submission_id)? else {
            tx.commit()?;
            return Ok(false);
        };
        if sub.principal != auth.principal && auth.role != ReporterRole::Team {
            return Err(DomainError::Unauthorized("cannot withdraw another reporter's submission".into()).into());
        }

        // Delete all blobs owned by this submission (both by submission_id and explicit capture refs).
        tx.execute(
            "DELETE FROM paraglide_blobs WHERE submission_id = ?1",
            params![submission_id],
        )?;
        for blob_id in [
            sub.capture.screenshots.annotated_blob_id.as_deref(),
            sub.capture.screenshots.clean_blob_id.as_deref(),
        ]
        .into_iter()
        .flatten()
        {
            tx.execute(
                "DELETE FROM paraglide_blobs WHERE blob_id = ?1 AND principal_key = ?2",
                params![blob_id, sub.principal.canonical_key()],
            )?;
        }

        // Scrub withdrawn capture & entries so future runner bundles never see withdrawn evidence!
        let empty_capture = Capture {
            note: String::new(),
            targets: vec![],
            marks: vec![],
            screenshots: Default::default(),
            context: Default::default(),
        };
        tx.execute(
            "UPDATE paraglide_submissions SET status = ?1, capture_json = ?2 WHERE submission_id = ?3",
            params![
                serde_json::to_string(&SubmissionStatus::Withdrawn)?,
                serde_json::to_string(&empty_capture)?,
                submission_id
            ],
        )?;
        tx.execute(
            "DELETE FROM paraglide_entries WHERE submission_id = ?1",
            params![submission_id],
        )?;

        // Revoke this submission's authority inside Honeycomb atomically!
        let policy = ParaglideHoneycombPolicy;
        let host = HostAuthority::system();
        let room_id = room_id_for_case(&sub.case_id);
        if let Some(room) = load_in(&tx, &room_id)? {
            let unit = apply(
                &room,
                &policy,
                Command::RevokeAuthority {
                    host: &host,
                    authority_ref: AuthorityRef::new(format!("submission:{submission_id}")),
                    reason: "withdrawn_by_reporter".into(),
                },
                Timestamp(now),
            )?;
            commit_hc(&tx, &unit)?;
        }

        // P1-1: Reconcile Paraglide's cached lease columns against Honeycomb's authoritative turn
        // state whenever `RevokeAuthority` settles/cancels the active turn — even if other
        // reporters remain active on the case!
        let active_turn_id: Option<String> = tx
            .query_row(
                "SELECT active_turn_id FROM paraglide_cases WHERE case_id = ?1",
                params![sub.case_id],
                |r| r.get(0),
            )
            .optional()?
            .flatten();
        if let Some(tid) = active_turn_id {
            let turn_still_live = load_in(&tx, &room_id)?.is_some_and(|room| {
                room.turns.get(&TurnId::new(tid.as_str())).is_some_and(|t| {
                    matches!(t.phase, TurnPhase::PendingDispatch | TurnPhase::Started)
                })
            });
            if !turn_still_live {
                tx.execute(
                    "UPDATE paraglide_cases
                     SET active_turn_id = NULL, active_lease_owner = NULL, lease_expires_at = NULL,
                         updated_at = ?1
                     WHERE case_id = ?2",
                    params![now as i64, sub.case_id],
                )?;
            }
        }

        let active_str = serde_json::to_string(&SubmissionStatus::Active)?;
        let remaining: i64 = tx.query_row(
            "SELECT COUNT(*) FROM paraglide_submissions WHERE case_id = ?1 AND status = ?2",
            params![sub.case_id, active_str],
            |r| r.get(0),
        )?;

        if remaining == 0 {
            if let Some(room) = load_in(&tx, &room_id)? {
                let caller = Caller::authenticate(reporter_participant(&sub.principal), []);
                let unit = apply(
                    &room,
                    &policy,
                    Command::Stop {
                        caller: &caller,
                        target: StopTarget::Room,
                    },
                    Timestamp(now),
                )?;
                commit_hc(&tx, &unit)?;
            }
            // Acknowledge any pending Honeycomb outbox entries for this dead case so it won't file on GitHub.
            tx.execute(
                "UPDATE honeycomb_outbox SET acked = 1 WHERE room_id = ?1",
                params![room_id.as_str()],
            )?;
            tx.execute(
                "UPDATE paraglide_cases
                 SET active_turn_id = NULL, active_lease_owner = NULL, lease_expires_at = NULL,
                     paused_reason = 'withdrawn_by_all_reporters',
                     human_override_rev = human_override_rev + 1,
                     updated_at = ?1
                 WHERE case_id = ?2",
                params![now as i64, sub.case_id],
            )?;
        }

        tx.commit()?;
        Ok(true)
    }

    /// Expires timed-out Honeycomb turns and atomically claims the highest-priority open case
    /// (`Human > E2eQa`) via `honeycomb_core::Command::Claim`, returning ONLY active submissions.
    pub fn claim_next_case(
        &mut self,
        worker_id: &str,
        allowed_repos: &[String],
        ttl_secs: u64,
        now: u64,
    ) -> Result<Option<ClaimedJob>, StoreError> {
        let tx = self.conn.transaction()?;
        let policy = ParaglideHoneycombPolicy;
        let host = HostAuthority::system();

        // First, reap any expired leases inside Honeycomb (`EndTurn(Crashed)` + `ConfirmExit`).
        let mut exp_stmt = tx.prepare(
            "SELECT case_id, active_turn_id, lease_epoch FROM paraglide_cases
             WHERE active_lease_owner IS NOT NULL AND lease_expires_at <= ?1",
        )?;
        let expired_rows: Vec<(String, Option<String>, i64)> = exp_stmt
            .query_map(params![now as i64], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<Result<_, _>>()?;
        drop(exp_stmt);

        for (cid, maybe_tid, epoch) in expired_rows {
            let room_id = room_id_for_case(&cid);
            if let (Some(tid), Some(room)) = (maybe_tid, load_in(&tx, &room_id)?) {
                let turn_id = TurnId::new(tid);
                let nonce = LaunchNonce(epoch as u64);
                if room.turns.get(&turn_id).is_some_and(|t| {
                    matches!(t.phase, TurnPhase::PendingDispatch | TurnPhase::Started | TurnPhase::Draining)
                }) {
                    let u1 = apply(
                        &room,
                        &policy,
                        Command::EndTurn {
                            host: &host,
                            turn_id: turn_id.clone(),
                            launch_nonce: nonce,
                            disposition: EndTurnDisposition::Crashed,
                        },
                        Timestamp(now),
                    )?;
                    commit_hc(&tx, &u1)?;
                    if let Some(room2) = load_in(&tx, &room_id)? {
                        if room2
                            .turns
                            .get(&turn_id)
                            .is_some_and(|t| t.phase == TurnPhase::AwaitingExit)
                        {
                            let u2 = apply(
                                &room2,
                                &policy,
                                Command::ConfirmExit {
                                    host: &host,
                                    turn_id,
                                    launch_nonce: nonce,
                                },
                                Timestamp(now),
                            )?;
                            commit_hc(&tx, &u2)?;
                        }
                    }
                }
            }
            tx.execute(
                "UPDATE paraglide_cases
                 SET active_turn_id = NULL, active_lease_owner = NULL, lease_expires_at = NULL,
                     paused_reason = CASE WHEN attempts_used >= max_attempts AND paused_reason IS NULL
                                          THEN 'max_attempts_exhausted' ELSE paused_reason END,
                     updated_at = ?1
                 WHERE case_id = ?2",
                params![now as i64, cid],
            )?;
        }

        // Select highest-priority open claimable case.
        let mut stmt = tx.prepare(
            "SELECT case_id FROM paraglide_cases
             WHERE paused_reason IS NULL
               AND local_resolved_summary IS NULL
               AND attempts_used < max_attempts
               AND active_lease_owner IS NULL
             ORDER BY priority DESC, created_at ASC",
        )?;
        let candidate_ids: Vec<String> = stmt
            .query_map([], |r| r.get(0))?
            .collect::<Result<_, _>>()?;
        drop(stmt);

        for cid in candidate_ids {
            let Some(mut case) = Self::load_case_in(&tx, &cid)? else {
                continue;
            };
            if !allowed_repos.is_empty() && !allowed_repos.iter().any(|r| r == &case.target_repo) {
                continue;
            }
            if !case.is_open_for_dedup() {
                continue;
            }
            // Do not re-claim cases that already have an open unmerged PR awaiting review/grade.
            if case.github_pr.as_ref().is_some_and(|p| !p.merged) {
                continue;
            }

            let active_subs = Self::load_active_case_submissions_in(&tx, &cid)?;
            if active_subs.is_empty() {
                continue;
            }

            // Drive real `Command::Claim` in embedded Honeycomb!
            // P1-1: Honeycomb's live open requests are the SOLE authority for waiting state.
            let room_id = room_id_for_case(&cid);
            let Some(room) = load_in(&tx, &room_id)? else {
                continue;
            };
            if room.requests.values().any(|r| r.is_open()) {
                continue;
            }
            let authorities: BTreeSet<AuthorityRef> = active_subs
                .iter()
                .map(|s| AuthorityRef::new(format!("submission:{}", s.submission_id)))
                .collect();

            // Ensure there is owed work if a prior turn crashed and we are retrying.
            let claim_unit = match apply(
                &room,
                &policy,
                Command::Claim {
                    host: &host,
                    thread_id: main_thread_id(),
                    participant_id: runner_participant(),
                    exclusive_key: None,
                    authorities: authorities.clone(),
                },
                Timestamp(now),
            ) {
                Ok(u) => u,
                Err(_) => {
                    // Re-trigger via HostNote when retrying after crash or reply wake.
                    let note_unit = apply(
                        &room,
                        &policy,
                        Command::RecordHostNote {
                            host: &host,
                            thread_id: main_thread_id(),
                            tag: "retry_wake".into(),
                            payload: OpaquePayload::new(format!("attempt-{}", case.attempts_used + 1)),
                            to: vec![runner_participant()],
                            taints: BTreeSet::new(),
                            refs: vec![],
                        },
                        Timestamp(now),
                    )?;
                    commit_hc(&tx, &note_unit)?;
                    let room2 = load_in(&tx, &room_id)?.expect("room exists");
                    apply(
                        &room2,
                        &policy,
                        Command::Claim {
                            host: &host,
                            thread_id: main_thread_id(),
                            participant_id: runner_participant(),
                            exclusive_key: None,
                            authorities,
                        },
                        Timestamp(now),
                    )?
                }
            };

            let (turn_id, next_epoch) = match claim_unit.output() {
                ApplyOutput::TurnClaimed {
                    turn_id,
                    launch_nonce,
                    ..
                } => (turn_id.clone(), launch_nonce.0),
                _ => continue,
            };
            commit_hc(&tx, &claim_unit)?;

            let next_attempts = case.attempts_used + 1;
            let expires = now + ttl_secs;

            tx.execute(
                "UPDATE paraglide_cases
                 SET lease_epoch = ?1, active_turn_id = ?2, active_lease_owner = ?3,
                     lease_expires_at = ?4, attempts_used = ?5, updated_at = ?6
                 WHERE case_id = ?7",
                params![
                    next_epoch as i64,
                    turn_id.as_str(),
                    worker_id,
                    expires as i64,
                    next_attempts as i64,
                    now as i64,
                    cid
                ],
            )?;

            case.lease_epoch = next_epoch;
            case.active_lease_owner = Some(worker_id.to_string());
            case.lease_expires_at = Some(expires);
            case.attempts_used = next_attempts;

            // Only return entries belonging to ACTIVE submissions or case-wide entries!
            let entries = Self::load_active_case_entries_in(&tx, &cid, &active_subs)?;
            tx.commit()?;
            return Ok(Some(ClaimedJob {
                human_override_rev: case.human_override_rev,
                lease_epoch: next_epoch,
                case,
                submissions: active_subs,
                entries,
            }));
        }

        tx.commit()?;
        Ok(None)
    }

    fn verify_active_lease_in(
        tx: &Transaction<'_>,
        case_id: &str,
        lease_epoch: u64,
        expected_override_rev: Option<u64>,
        now: u64,
    ) -> Result<(CanonicalCase, TurnId), StoreError> {
        let case = Self::load_case_in(tx, case_id)?
            .ok_or_else(|| DomainError::NotFound(case_id.to_string()))?;
        if case.active_lease_owner.is_none() {
            return Err(DomainError::NoActiveLease(case_id.to_string()).into());
        }
        if case.lease_epoch != lease_epoch {
            return Err(DomainError::StaleLeaseEpoch {
                got: lease_epoch,
                current: case.lease_epoch,
            }
            .into());
        }
        if case.lease_expires_at.is_some_and(|exp| exp <= now) {
            return Err(DomainError::StaleLeaseEpoch {
                got: lease_epoch,
                current: case.lease_epoch,
            }
            .into());
        }
        if let Some(expected_rev) = expected_override_rev {
            if case.human_override_rev != expected_rev || case.paused_reason.is_some() {
                return Err(DomainError::HumanOverrideActive(case.human_override_rev).into());
            }
        }
        let turn_id_str: Option<String> = tx.query_row(
            "SELECT active_turn_id FROM paraglide_cases WHERE case_id = ?1",
            params![case_id],
            |r| r.get(0),
        )?;
        let turn_id = turn_id_str
            .map(TurnId::new)
            .ok_or_else(|| DomainError::NoActiveLease(case_id.to_string()))?;
        Ok((case, turn_id))
    }

    /// Posts a clarifying question via Honeycomb `StartTurn -> OpenRequests -> Settle` scoped to ONE active submission.
    pub fn record_ask(
        &mut self,
        case_id: &str,
        lease_epoch: u64,
        target_submission_id: &str,
        question: &str,
        now: u64,
    ) -> Result<(), StoreError> {
        let tx = self.conn.transaction()?;
        let (case, turn_id) = Self::verify_active_lease_in(&tx, case_id, lease_epoch, None, now)?;
        if case.clarifications_used >= case.max_clarifications {
            return Err(DomainError::ClarificationCeilingReached(case.max_clarifications).into());
        }

        // Verify target submission belongs to this case and is Active!
        let target_sub = Self::load_submission_in(&tx, target_submission_id)?
            .ok_or_else(|| DomainError::InvalidSubmissionTarget(target_submission_id.into()))?;
        if target_sub.case_id != case_id || target_sub.status != SubmissionStatus::Active {
            return Err(DomainError::InvalidSubmissionTarget(
                "target submission does not belong to this case or is withdrawn".into(),
            )
            .into());
        }

        // Drive Honeycomb StartTurn -> OpenRequests -> Settle atomically!
        let policy = ParaglideHoneycombPolicy;
        let host = HostAuthority::system();
        let room_id = room_id_for_case(case_id);
        let room = load_in(&tx, &room_id)?
            .ok_or_else(|| DomainError::NotFound(format!("honeycomb room for {case_id}")))?;

        let start_unit = apply(
            &room,
            &policy,
            Command::StartTurn {
                host: &host,
                turn_id,
                launch_nonce: LaunchNonce(lease_epoch),
            },
            Timestamp(now),
        )?;
        commit_hc(&tx, &start_unit)?;
        let lease = match start_unit.into_output() {
            ApplyOutput::TurnStarted(l) => l,
            _ => return Err(DomainError::NoActiveLease(case_id.to_string()).into()),
        };

        let room2 = load_in(&tx, &room_id)?.expect("room exists");
        // P1-2: Store ONLY an opaque reference in Honeycomb (never raw private prose) so
        // withdrawing a submission leaves zero lingering private text in Honeycomb.
        let opaque_ask_ref = format!(
            "<!-- paraglide:case={case_id} kind=clarify submission={target_submission_id} -->"
        );
        let req_spec = RequestSpec::inline(
            "clarify",
            [reporter_participant(&target_sub.principal)],
            OpaquePayload::new(opaque_ask_ref),
            Some(Timestamp(now + 7 * 86_400)),
        );
        let req_unit = apply(
            &room2,
            &policy,
            Command::OpenRequests {
                lease: &lease,
                mode: WaitMode::All,
                specs: vec![req_spec],
            },
            Timestamp(now),
        )?;
        commit_hc(&tx, &req_unit)?;
        let hc_req_id = match req_unit.output() {
            ApplyOutput::RequestsOpened { request_ids, .. } => {
                request_ids.first().map(|r| r.as_str().to_string())
            }
            _ => None,
        };

        let room3 = load_in(&tx, &room_id)?.expect("room exists");
        let settle_unit = apply(
            &room3,
            &policy,
            Command::Settle {
                lease: &lease,
                mode: SettleMode::Normal,
                outputs: vec![],
            },
            Timestamp(now),
        )?;
        commit_hc(&tx, &settle_unit)?;

        Self::insert_entry_in(
            &tx,
            case_id,
            Some(target_submission_id),
            hc_req_id.as_deref(),
            EntryAudience::ReporterVisible,
            CaseEntryKind::ClarifyingQuestion,
            "Paraglide",
            question,
            now,
        )?;
        tx.execute(
            "UPDATE paraglide_cases
             SET active_turn_id = NULL, active_lease_owner = NULL, lease_expires_at = NULL,
                 clarifications_used = clarifications_used + 1, updated_at = ?1
             WHERE case_id = ?2",
            params![now as i64, case_id],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Records a reporter's reply scoped strictly to their `Submission` and answers the Honeycomb `Request`.
    pub fn reply_to_submission(
        &mut self,
        auth: &AuthContext,
        submission_id: &str,
        text: &str,
        now: u64,
    ) -> Result<(), StoreError> {
        let tx = self.conn.transaction()?;
        Self::ensure_not_revoked(&tx, &auth.principal)?;
        let sub = Self::load_submission_in(&tx, submission_id)?
            .ok_or_else(|| DomainError::NotFound(submission_id.to_string()))?;
        if sub.principal != auth.principal {
            return Err(DomainError::Unauthorized("cannot reply to another reporter's submission".into()).into());
        }
        if sub.status != SubmissionStatus::Active {
            return Err(DomainError::Unauthorized("cannot reply to a withdrawn submission".into()).into());
        }

        // Answer open Honeycomb Request if present!
        let latest_req: Option<String> = tx
            .query_row(
                "SELECT honeycomb_request_id FROM paraglide_entries
                 WHERE submission_id = ?1 AND honeycomb_request_id IS NOT NULL
                 ORDER BY created_at DESC LIMIT 1",
                params![submission_id],
                |r| r.get(0),
            )
            .optional()?
            .flatten();

        if let Some(req_id_str) = latest_req {
            let policy = ParaglideHoneycombPolicy;
            let room_id = room_id_for_case(&sub.case_id);
            if let Some(room) = load_in(&tx, &room_id)? {
                let req_id = RequestId::new(req_id_str);
                // P1-8: Answer only if the Honeycomb request is still open so follow-up replies
                // append cleanly to the thread without triggering AlreadyAnswered.
                if room.requests.get(&req_id).is_some_and(|r| r.is_open()) {
                    let caller = Caller::authenticate(
                        reporter_participant(&auth.principal),
                        [AuthorityRef::new(format!("submission:{submission_id}"))],
                    );
                    let mut taints = BTreeSet::new();
                    taints.insert(TaintLabel::new(TAINT_UNTRUSTED_INBOUND));
                    // P1-2: Store ONLY an opaque reference in Honeycomb (never raw private prose).
                    let opaque_reply_ref = format!(
                        "<!-- paraglide:case={} kind=reply submission={submission_id} -->",
                        sub.case_id
                    );
                    let unit = apply(
                        &room,
                        &policy,
                        Command::AnswerRequest {
                            caller: &caller,
                            request_id: req_id,
                            verdict: Verdict::Resolved,
                            payload: OpaquePayload::new(opaque_reply_ref),
                            taints,
                        },
                        Timestamp(now),
                    )?;
                    commit_hc(&tx, &unit)?;
                }
            }
        }

        Self::insert_entry_in(
            &tx,
            &sub.case_id,
            Some(submission_id),
            None,
            EntryAudience::ReporterVisible,
            CaseEntryKind::ReporterReply,
            &auth.principal.subject,
            text,
            now,
        )?;
        tx.execute(
            "UPDATE paraglide_cases SET updated_at = ?1 WHERE case_id = ?2",
            params![now as i64, sub.case_id],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn record_internal_comment(
        &mut self,
        case_id: &str,
        author: &str,
        body: &str,
        now: u64,
    ) -> Result<(), StoreError> {
        let tx = self.conn.transaction()?;
        Self::insert_entry_in(
            &tx,
            case_id,
            None,
            None,
            EntryAudience::Internal,
            CaseEntryKind::InternalGitHubComment,
            author,
            body,
            now,
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Fenced Hub-side Draft PR publication: verifies live Honeycomb lease epoch + override rev, settles turn.
    pub fn record_proposed_pr(
        &mut self,
        case_id: &str,
        lease_epoch: u64,
        expected_human_override_rev: u64,
        pr: GitHubPrRef,
        now: u64,
    ) -> Result<(), StoreError> {
        let tx = self.conn.transaction()?;
        let (_case, turn_id) = Self::verify_active_lease_in(
            &tx,
            case_id,
            lease_epoch,
            Some(expected_human_override_rev),
            now,
        )?;

        Self::settle_honeycomb_turn_in(
            &tx,
            case_id,
            turn_id,
            lease_epoch,
            format!("proposed PR #{} ({})", pr.number, pr.head_sha),
            now,
        )?;

        tx.execute(
            "UPDATE paraglide_cases
             SET github_pr_json = ?1, active_turn_id = NULL, active_lease_owner = NULL,
                 lease_expires_at = NULL, updated_at = ?2
             WHERE case_id = ?3",
            params![serde_json::to_string(&pr)?, now as i64, case_id],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Fenced local `paraglide dev` completion: requires live `(lease_epoch, human_override_rev)`.
    pub fn resolve_local(
        &mut self,
        case_id: &str,
        lease_epoch: u64,
        expected_human_override_rev: Option<u64>,
        summary: &str,
        now: u64,
    ) -> Result<(), StoreError> {
        let tx = self.conn.transaction()?;
        let (_case, turn_id) = Self::verify_active_lease_in(
            &tx,
            case_id,
            lease_epoch,
            expected_human_override_rev,
            now,
        )?;

        Self::settle_honeycomb_turn_in(&tx, case_id, turn_id, lease_epoch, summary.to_string(), now)?;

        let changed = tx.execute(
            "UPDATE paraglide_cases
             SET local_resolved_summary = ?1, active_turn_id = NULL, active_lease_owner = NULL,
                 lease_expires_at = NULL, updated_at = ?2
             WHERE case_id = ?3",
            params![summary, now as i64, case_id],
        )?;
        if changed != 1 {
            return Err(DomainError::NotFound(case_id.to_string()).into());
        }
        tx.commit()?;
        Ok(())
    }

    fn settle_honeycomb_turn_in(
        tx: &Transaction<'_>,
        case_id: &str,
        turn_id: TurnId,
        lease_epoch: u64,
        summary: String,
        now: u64,
    ) -> Result<(), StoreError> {
        let policy = ParaglideHoneycombPolicy;
        let host = HostAuthority::system();
        let room_id = room_id_for_case(case_id);
        let room = load_in(tx, &room_id)?
            .ok_or_else(|| DomainError::NotFound(format!("honeycomb room for {case_id}")))?;
        let start_unit = apply(
            &room,
            &policy,
            Command::StartTurn {
                host: &host,
                turn_id,
                launch_nonce: LaunchNonce(lease_epoch),
            },
            Timestamp(now),
        )?;
        commit_hc(tx, &start_unit)?;
        let lease = match start_unit.into_output() {
            ApplyOutput::TurnStarted(l) => l,
            _ => return Err(DomainError::NoActiveLease(case_id.to_string()).into()),
        };
        let room2 = load_in(tx, &room_id)?.expect("room exists");
        let settle_unit = apply(
            &room2,
            &policy,
            Command::Settle {
                lease: &lease,
                mode: SettleMode::Normal,
                outputs: vec![TurnOutput::say(summary)],
            },
            Timestamp(now),
        )?;
        commit_hc(tx, &settle_unit)?;
        Ok(())
    }

    /// Epoch-fenced attempt failure for crashed/timed-out workers (P1-3).
    /// Returns `Ok(false)` without touching the case if the lease was already released
    /// (e.g. via `paraglide_ask`, `paraglide_propose`, or withdrawal). Otherwise crashes the
    /// Honeycomb turn cleanly so `max_attempts` retry can reclaim it, pausing only on exhaustion.
    pub fn record_attempt_failed(
        &mut self,
        case_id: &str,
        lease_owner: &str,
        lease_epoch: u64,
        reason: &str,
        now: u64,
    ) -> Result<bool, StoreError> {
        let tx = self.conn.transaction()?;
        let Some(case) = Self::load_case_in(&tx, case_id)? else {
            return Ok(false);
        };
        if case.active_lease_owner.as_deref() != Some(lease_owner)
            || case.lease_epoch != lease_epoch
        {
            return Ok(false);
        }

        let active_turn_id: Option<String> = tx
            .query_row(
                "SELECT active_turn_id FROM paraglide_cases WHERE case_id = ?1",
                params![case_id],
                |r| r.get(0),
            )
            .optional()?
            .flatten();

        if let Some(tid) = active_turn_id {
            let policy = ParaglideHoneycombPolicy;
            let host = HostAuthority::system();
            let room_id = room_id_for_case(case_id);
            if let Some(room) = load_in(&tx, &room_id)? {
                let turn_id = TurnId::new(tid);
                let nonce = LaunchNonce(lease_epoch);
                if let Some(t) = room.turns.get(&turn_id) {
                    if matches!(
                        t.phase,
                        TurnPhase::PendingDispatch | TurnPhase::Started | TurnPhase::Draining
                    ) {
                        let end_unit = apply(
                            &room,
                            &policy,
                            Command::EndTurn {
                                host: &host,
                                turn_id: turn_id.clone(),
                                launch_nonce: nonce,
                                disposition: EndTurnDisposition::Crashed,
                            },
                            Timestamp(now),
                        )?;
                        commit_hc(&tx, &end_unit)?;
                    }
                    let room2 = load_in(&tx, &room_id)?.expect("room exists");
                    if room2
                        .turns
                        .get(&turn_id)
                        .is_some_and(|t2| t2.phase == TurnPhase::AwaitingExit)
                    {
                        let confirm_unit = apply(
                            &room2,
                            &policy,
                            Command::ConfirmExit {
                                host: &host,
                                turn_id,
                                launch_nonce: nonce,
                            },
                            Timestamp(now),
                        )?;
                        commit_hc(&tx, &confirm_unit)?;
                    }
                }
            }
        }

        let paused_reason = if case.attempts_used >= case.max_attempts {
            Some(format!("attempts exhausted ({reason})"))
        } else {
            None
        };
        tx.execute(
            "UPDATE paraglide_cases
             SET active_turn_id = NULL, active_lease_owner = NULL, lease_expires_at = NULL,
                 paused_reason = COALESCE(paused_reason, ?1), updated_at = ?2
             WHERE case_id = ?3",
            params![paused_reason, now as i64, case_id],
        )?;
        Self::insert_entry_in(
            &tx,
            case_id,
            None,
            None,
            EntryAudience::Internal,
            CaseEntryKind::RunnerDiagnostic,
            "paraglide-dispatcher",
            reason,
            now,
        )?;
        tx.commit()?;
        Ok(true)
    }

    /// Resumes a paused case cleanly so workers may reclaim it.
    pub fn resume_case(&mut self, case_id: &str, now: u64) -> Result<(), StoreError> {
        let tx = self.conn.transaction()?;
        let changed = tx.execute(
            "UPDATE paraglide_cases
             SET paused_reason = NULL, attempts_used = 0, updated_at = ?1
             WHERE case_id = ?2",
            params![now as i64, case_id],
        )?;
        if changed != 1 {
            return Err(DomainError::NotFound(case_id.to_string()).into());
        }
        tx.commit()?;
        Ok(())
    }

    pub fn record_grade(
        &mut self,
        case_id: &str,
        grade: GradePacket,
        expected_lease_epoch: Option<u64>,
        now: u64,
    ) -> Result<(), StoreError> {
        if grade.sheet_md.trim().is_empty() {
            return Err(DomainError::InvalidGrade("sheet_md must not be empty".into()).into());
        }
        let tx = self.conn.transaction()?;
        let case = Self::load_case_in(&tx, case_id)?
            .ok_or_else(|| DomainError::NotFound(case_id.to_string()))?;
        if let Some(ep) = expected_lease_epoch {
            if case.lease_epoch != ep {
                return Err(DomainError::StaleLeaseEpoch {
                    got: ep,
                    current: case.lease_epoch,
                }
                .into());
            }
        }
        if let Some(pr) = &case.github_pr {
            if pr.head_sha != grade.head_sha {
                return Err(DomainError::InvalidGrade(format!(
                    "grade head_sha '{}' does not match PR head_sha '{}'",
                    grade.head_sha, pr.head_sha
                ))
                .into());
            }
        }
        if let Some(existing) = &case.grade {
            if existing.recorded_at > grade.recorded_at {
                return Err(DomainError::InvalidGrade(format!(
                    "stale grade recorded_at {} older than current {}",
                    grade.recorded_at, existing.recorded_at
                ))
                .into());
            }
        }
        tx.execute(
            "UPDATE paraglide_cases SET grade_json = ?1, updated_at = ?2 WHERE case_id = ?3",
            params![serde_json::to_string(&grade)?, now as i64, case_id],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn update_observed_pr(
        &mut self,
        case_id: &str,
        pr: GitHubPrRef,
        now: u64,
    ) -> Result<(), StoreError> {
        let tx = self.conn.transaction()?;
        let changed = tx.execute(
            "UPDATE paraglide_cases SET github_pr_json = ?1, updated_at = ?2 WHERE case_id = ?3",
            params![serde_json::to_string(&pr)?, now as i64, case_id],
        )?;
        if changed != 1 {
            return Err(DomainError::NotFound(case_id.to_string()).into());
        }
        tx.commit()?;
        Ok(())
    }

    /// Records a human override from GitHub (pause, close, or manual branch commit) and stops Honeycomb room.
    pub fn record_human_override(
        &mut self,
        case_id: &str,
        reason: &str,
        close_issue: bool,
        now: u64,
    ) -> Result<(), StoreError> {
        let tx = self.conn.transaction()?;
        let mut case = Self::load_case_in(&tx, case_id)?
            .ok_or_else(|| DomainError::NotFound(case_id.to_string()))?;
        if close_issue {
            if let Some(issue) = &mut case.github_issue {
                issue.state = GitHubIssueState::Closed;
            }
        }
        let room_id = room_id_for_case(case_id);
        if let Some(room) = load_in(&tx, &room_id)? {
            let policy = ParaglideHoneycombPolicy;
            let caller = Caller::authenticate("maintainer:github", []);
            let unit = apply(
                &room,
                &policy,
                Command::Stop {
                    caller: &caller,
                    target: StopTarget::Room,
                },
                Timestamp(now),
            )?;
            commit_hc(&tx, &unit)?;
        }
        tx.execute(
            "UPDATE paraglide_cases
             SET paused_reason = ?1, active_turn_id = NULL, active_lease_owner = NULL,
                 lease_expires_at = NULL, human_override_rev = human_override_rev + 1,
                 github_issue_json = ?2, updated_at = ?3
             WHERE case_id = ?4",
            params![
                reason,
                case.github_issue
                    .as_ref()
                    .map(serde_json::to_string)
                    .transpose()?,
                now as i64,
                case_id
            ],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn reroute_case(
        &mut self,
        case_id: &str,
        next_repo: &str,
        next_visibility: DestinationVisibility,
        now: u64,
    ) -> Result<(), StoreError> {
        let tx = self.conn.transaction()?;
        let case = Self::load_case_in(&tx, case_id)?
            .ok_or_else(|| DomainError::NotFound(case_id.to_string()))?;
        validate_reroute(case.destination_visibility, next_repo, next_visibility)?;
        tx.execute(
            "UPDATE paraglide_cases
             SET target_repo = ?1, destination_visibility = ?2, updated_at = ?3
             WHERE case_id = ?4",
            params![
                next_repo,
                serde_json::to_string(&next_visibility)?,
                now as i64,
                case_id
            ],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Reads pending external GitHub issue creations directly from Honeycomb's durable `honeycomb_outbox`!
    pub fn pending_github_issue_creates(&self) -> Result<Vec<OutboxIntent>, StoreError> {
        let mut stmt = self.conn.prepare(
            "SELECT o.room_id, o.rev, o.idx, c.case_id
             FROM honeycomb_outbox o
             JOIN paraglide_cases c ON ('paraglide:' || c.case_id) = o.room_id
             WHERE o.acked = 0
               AND c.github_issue_json IS NULL
               AND c.paused_reason IS NULL
               AND o.kind_json LIKE '%EntryAppended%'
             GROUP BY c.case_id
             ORDER BY o.rev ASC, o.idx ASC",
        )?;
        let rows = stmt
            .query_map([], |r| {
                let case_id: String = r.get(3)?;
                Ok(OutboxIntent {
                    room_id: r.get(0)?,
                    rev: r.get::<_, i64>(1)? as u64,
                    idx: r.get::<_, i64>(2)? as u32,
                    marker: format!("<!-- paraglide:case={case_id} -->"),
                    case_id,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// Durably record that a non-idempotent GitHub issue POST is about to execute for `case_id`.
    /// If the process crashes or the POST fails ambiguously, restarts see this row and refuse to
    /// issue a duplicate POST without first confirming via read-only lookup or operator override.
    pub fn record_github_post_attempt(&mut self, case_id: &str, now: u64) -> Result<(), StoreError> {
        self.conn.execute(
            "INSERT INTO paraglide_github_post_intents (case_id, state, reason, updated_at)
             VALUES (?1, 'in_flight', NULL, ?2)
             ON CONFLICT(case_id) DO UPDATE SET state = 'in_flight', updated_at = excluded.updated_at",
            params![case_id, now as i64],
        )?;
        Ok(())
    }

    /// Durably park a case whose GitHub issue POST had an ambiguous outcome (`NeedsReconciliation`).
    pub fn mark_github_post_needs_reconciliation(
        &mut self,
        case_id: &str,
        reason: &str,
        now: u64,
    ) -> Result<(), StoreError> {
        self.conn.execute(
            "INSERT INTO paraglide_github_post_intents (case_id, state, reason, updated_at)
             VALUES (?1, 'needs_reconciliation', ?2, ?3)
             ON CONFLICT(case_id) DO UPDATE
               SET state = 'needs_reconciliation', reason = excluded.reason, updated_at = excluded.updated_at",
            params![case_id, reason, now as i64],
        )?;
        Ok(())
    }

    /// Clear an in-flight POST intent strictly when an authoritative pre-network failure proved
    /// no remote side effect could have occurred.
    pub fn clear_github_post_attempt(&mut self, case_id: &str) -> Result<(), StoreError> {
        self.conn.execute(
            "DELETE FROM paraglide_github_post_intents WHERE case_id = ?1",
            params![case_id],
        )?;
        Ok(())
    }

    /// True if `case_id` already attempted a GitHub issue POST that has not yet been reconciled.
    pub fn has_unreconciled_github_post(&self, case_id: &str) -> Result<bool, StoreError> {
        let count: i64 = self.conn.query_row(
            "SELECT COUNT(1) FROM paraglide_github_post_intents WHERE case_id = ?1",
            params![case_id],
            |r| r.get(0),
        )?;
        Ok(count > 0)
    }

    /// Completes/reconciles a GitHub issue create intent inside Honeycomb outbox + case ref atomically.
    pub fn reconcile_github_issue(
        &mut self,
        case_id: &str,
        issue: GitHubIssueRef,
        now: u64,
    ) -> Result<(), StoreError> {
        let tx = self.conn.transaction()?;
        let changed = tx.execute(
            "UPDATE paraglide_cases SET github_issue_json = ?1, updated_at = ?2 WHERE case_id = ?3",
            params![serde_json::to_string(&issue)?, now as i64, case_id],
        )?;
        if changed != 1 {
            return Err(DomainError::NotFound(case_id.to_string()).into());
        }
        // P1-9: Ack ONLY EntryAppended outbox rows for issue creation; preserve unrelated
        // Honeycomb DispatchTurn / Stop / Action coordination records intact!
        tx.execute(
            "UPDATE honeycomb_outbox SET acked = 1
             WHERE room_id = ?1 AND kind_json LIKE '%EntryAppended%'",
            params![room_id_for_case(case_id).as_str()],
        )?;
        tx.execute(
            "DELETE FROM paraglide_github_post_intents WHERE case_id = ?1",
            params![case_id],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn list_cases(&self, limit: usize) -> Result<Vec<CanonicalCase>, StoreError> {
        let mut stmt = self.conn.prepare(
            "SELECT case_id, target_repo, destination_visibility, app, kind, fingerprint,
                    follows_case_id, priority, lease_epoch, active_lease_owner, lease_expires_at,
                    attempts_used, max_attempts, clarifications_used, max_clarifications,
                    paused_reason, human_override_rev, local_resolved_summary,
                    github_issue_json, github_pr_json, grade_json, created_at, updated_at
             FROM paraglide_cases ORDER BY priority DESC, updated_at DESC LIMIT ?1",
        )?;
        let rows = stmt
            .query_map(params![limit as i64], Self::map_case_row)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn get_case(&self, case_id: &str) -> Result<Option<CanonicalCase>, StoreError> {
        let row = self
            .conn
            .query_row(
                "SELECT case_id, target_repo, destination_visibility, app, kind, fingerprint,
                        follows_case_id, priority, lease_epoch, active_lease_owner, lease_expires_at,
                        attempts_used, max_attempts, clarifications_used, max_clarifications,
                        paused_reason, human_override_rev, local_resolved_summary,
                        github_issue_json, github_pr_json, grade_json, created_at, updated_at
                 FROM paraglide_cases WHERE case_id = ?1",
                params![case_id],
                Self::map_case_row,
            )
            .optional()?;
        Ok(row)
    }

    /// Returns a runner-safe case bundle containing ONLY `Active` submissions & their entries.
    pub fn get_case_bundle(&self, case_id: &str) -> Result<Option<ClaimedJob>, StoreError> {
        let Some(case) = self.get_case(case_id)? else {
            return Ok(None);
        };
        let active_str = serde_json::to_string(&SubmissionStatus::Active)?;
        let mut sub_stmt = self.conn.prepare(
            "SELECT submission_id, case_id, principal_json, source, role, session_id,
                    follows_case_id, privacy_mode, capture_json, consent_json, status, created_at
             FROM paraglide_submissions WHERE case_id = ?1 AND status = ?2 ORDER BY created_at ASC",
        )?;
        let submissions = sub_stmt
            .query_map(params![case_id, active_str], Self::map_submission_row)?
            .collect::<Result<Vec<_>, _>>()?;
        let mut entry_stmt = self.conn.prepare(
            "SELECT entry_id, case_id, submission_id, audience, kind, author_label, body, created_at
             FROM paraglide_entries WHERE case_id = ?1 ORDER BY created_at ASC",
        )?;
        let all_entries = entry_stmt
            .query_map(params![case_id], Self::map_entry_row)?
            .collect::<Result<Vec<_>, _>>()?;
        let active_ids: BTreeSet<&str> = submissions
            .iter()
            .map(|s| s.submission_id.as_str())
            .collect();
        let entries = all_entries
            .into_iter()
            .filter(|e| e.submission_id.as_deref().is_none_or(|sid| active_ids.contains(sid)))
            .collect();
        Ok(Some(ClaimedJob {
            lease_epoch: case.lease_epoch,
            human_override_rev: case.human_override_rev,
            case,
            submissions,
            entries,
        }))
    }

    /// Projects allowlisted reporter-safe views strictly for the authenticated principal at `now`.
    pub fn project_for_principal<F>(
        &self,
        auth: &AuthContext,
        now: u64,
        mut availability_for_case: F,
    ) -> Result<Vec<ReporterSubmissionView>, StoreError>
    where
        F: FnMut(&CanonicalCase) -> BuildAvailability,
    {
        let revoked: Option<i64> = self
            .conn
            .query_row(
                "SELECT revoked_at FROM paraglide_revocations WHERE principal_key = ?1",
                params![auth.principal.canonical_key()],
                |r| r.get(0),
            )
            .optional()?;
        if revoked.is_some() {
            return Err(DomainError::Unauthorized("principal grant has been revoked".into()).into());
        }

        let mut stmt = self.conn.prepare(
            "SELECT submission_id, case_id, principal_json, source, role, session_id,
                    follows_case_id, privacy_mode, capture_json, consent_json, status, created_at
             FROM paraglide_submissions WHERE principal_key = ?1 ORDER BY created_at DESC",
        )?;
        let subs: Vec<Submission> = stmt
            .query_map(params![auth.principal.canonical_key()], Self::map_submission_row)?
            .collect::<Result<_, _>>()?;
        drop(stmt);

        let mut views = Vec::with_capacity(subs.len());
        for sub in subs {
            let Some(case) = self.get_case(&sub.case_id)? else {
                continue;
            };
            let mut entry_stmt = self.conn.prepare(
                "SELECT entry_id, case_id, submission_id, audience, kind, author_label, body, created_at
                 FROM paraglide_entries WHERE case_id = ?1 ORDER BY created_at ASC",
            )?;
            let entries: Vec<CaseEntry> = entry_stmt
                .query_map(params![sub.case_id], Self::map_entry_row)?
                .collect::<Result<_, _>>()?;
            let unanswered = self.has_open_honeycomb_request_for_sub(&sub.case_id, &sub.submission_id)?;
            let avail = availability_for_case(&case);
            views.push(project_submission_for_reporter(
                &sub,
                &case,
                &entries,
                unanswered,
                &avail,
                now,
            ));
        }
        Ok(views)
    }

    fn has_open_honeycomb_request_for_sub(
        &self,
        case_id: &str,
        submission_id: &str,
    ) -> Result<bool, StoreError> {
        let req_ids: Vec<String> = {
            let mut stmt = self.conn.prepare(
                "SELECT honeycomb_request_id FROM paraglide_entries
                 WHERE case_id = ?1 AND submission_id = ?2 AND honeycomb_request_id IS NOT NULL",
            )?;
            let rows = stmt
                .query_map(params![case_id, submission_id], |r| r.get(0))?
                .collect::<Result<Vec<_>, _>>()?;
            rows
        };
        if req_ids.is_empty() {
            return Ok(false);
        }
        let tx = self.conn.unchecked_transaction()?;
        let room_id = room_id_for_case(case_id);
        let open = load_in(&tx, &room_id)?.is_some_and(|room| {
            req_ids.iter().any(|id| {
                room.requests
                    .get(&RequestId::new(id.as_str()))
                    .is_some_and(|r| r.is_open())
            })
        });
        Ok(open)
    }

    #[allow(clippy::too_many_arguments)]
    fn insert_entry_in(
        tx: &Transaction<'_>,
        case_id: &str,
        submission_id: Option<&str>,
        honeycomb_request_id: Option<&str>,
        audience: EntryAudience,
        kind: CaseEntryKind,
        author_label: &str,
        body: &str,
        now: u64,
    ) -> Result<(), StoreError> {
        let entry_id = format!("entry-{}", Uuid::new_v4().simple());
        tx.execute(
            "INSERT INTO paraglide_entries
             (entry_id, case_id, submission_id, honeycomb_request_id, audience, kind, author_label, body, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                entry_id,
                case_id,
                submission_id,
                honeycomb_request_id,
                serde_json::to_string(&audience)?,
                serde_json::to_string(&kind)?,
                author_label,
                body,
                now as i64,
            ],
        )?;
        Ok(())
    }

    fn load_case_in(tx: &Transaction<'_>, case_id: &str) -> Result<Option<CanonicalCase>, StoreError> {
        let row = tx
            .query_row(
                "SELECT case_id, target_repo, destination_visibility, app, kind, fingerprint,
                        follows_case_id, priority, lease_epoch, active_lease_owner, lease_expires_at,
                        attempts_used, max_attempts, clarifications_used, max_clarifications,
                        paused_reason, human_override_rev, local_resolved_summary,
                        github_issue_json, github_pr_json, grade_json, created_at, updated_at
                 FROM paraglide_cases WHERE case_id = ?1",
                params![case_id],
                Self::map_case_row,
            )
            .optional()?;
        Ok(row)
    }

    fn load_submission_in(
        tx: &Transaction<'_>,
        submission_id: &str,
    ) -> Result<Option<Submission>, StoreError> {
        let row = tx
            .query_row(
                "SELECT submission_id, case_id, principal_json, source, role, session_id,
                        follows_case_id, privacy_mode, capture_json, consent_json, status, created_at
                 FROM paraglide_submissions WHERE submission_id = ?1",
                params![submission_id],
                Self::map_submission_row,
            )
            .optional()?;
        Ok(row)
    }

    fn load_active_case_submissions_in(
        tx: &Transaction<'_>,
        case_id: &str,
    ) -> Result<Vec<Submission>, StoreError> {
        let active_str = serde_json::to_string(&SubmissionStatus::Active)?;
        let mut stmt = tx.prepare(
            "SELECT submission_id, case_id, principal_json, source, role, session_id,
                    follows_case_id, privacy_mode, capture_json, consent_json, status, created_at
             FROM paraglide_submissions WHERE case_id = ?1 AND status = ?2 ORDER BY created_at ASC",
        )?;
        let rows = stmt
            .query_map(params![case_id, active_str], Self::map_submission_row)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    fn load_case_entries_in(
        tx: &Transaction<'_>,
        case_id: &str,
    ) -> Result<Vec<CaseEntry>, StoreError> {
        let mut stmt = tx.prepare(
            "SELECT entry_id, case_id, submission_id, audience, kind, author_label, body, created_at
             FROM paraglide_entries WHERE case_id = ?1 ORDER BY created_at ASC",
        )?;
        let rows = stmt
            .query_map(params![case_id], Self::map_entry_row)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    fn load_active_case_entries_in(
        tx: &Transaction<'_>,
        case_id: &str,
        active_subs: &[Submission],
    ) -> Result<Vec<CaseEntry>, StoreError> {
        let active_ids: BTreeSet<&str> = active_subs
            .iter()
            .map(|s| s.submission_id.as_str())
            .collect();
        let all = Self::load_case_entries_in(tx, case_id)?;
        Ok(all
            .into_iter()
            .filter(|e| e.submission_id.as_deref().is_none_or(|sid| active_ids.contains(sid)))
            .collect())
    }

    fn map_case_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<CanonicalCase> {
        let vis_str: String = r.get(2)?;
        let kind_str: String = r.get(4)?;
        let issue_json: Option<String> = r.get(18)?;
        let pr_json: Option<String> = r.get(19)?;
        let grade_json: Option<String> = r.get(20)?;
        Ok(CanonicalCase {
            case_id: r.get(0)?,
            target_repo: r.get(1)?,
            destination_visibility: decode_json_col(&vis_str, 2)?,
            app: r.get(3)?,
            kind: decode_json_col(&kind_str, 4)?,
            fingerprint: r.get(5)?,
            follows_case_id: r.get(6)?,
            priority: r.get::<_, i64>(7)? as u8,
            lease_epoch: r.get::<_, i64>(8)? as u64,
            active_lease_owner: r.get(9)?,
            lease_expires_at: r.get::<_, Option<i64>>(10)?.map(|v| v as u64),
            attempts_used: r.get::<_, i64>(11)? as u32,
            max_attempts: r.get::<_, i64>(12)? as u32,
            clarifications_used: r.get::<_, i64>(13)? as u32,
            max_clarifications: r.get::<_, i64>(14)? as u32,
            paused_reason: r.get(15)?,
            human_override_rev: r.get::<_, i64>(16)? as u64,
            local_resolved_summary: r.get(17)?,
            github_issue: decode_opt_json_col(issue_json, 18)?,
            github_pr: decode_opt_json_col(pr_json, 19)?,
            grade: decode_opt_json_col(grade_json, 20)?,
            created_at: r.get::<_, i64>(21)? as u64,
            updated_at: r.get::<_, i64>(22)? as u64,
        })
    }

    fn map_submission_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Submission> {
        let principal_json: String = r.get(2)?;
        let source_json: String = r.get(3)?;
        let role_json: String = r.get(4)?;
        let privacy_json: String = r.get(7)?;
        let capture_json: String = r.get(8)?;
        let consent_json: String = r.get(9)?;
        let status_json: String = r.get(10)?;
        Ok(Submission {
            submission_id: r.get(0)?,
            case_id: r.get(1)?,
            principal: decode_json_col(&principal_json, 2)?,
            source: decode_json_col(&source_json, 3)?,
            role: decode_json_col(&role_json, 4)?,
            session_id: r.get(5)?,
            follows_case_id: r.get(6)?,
            privacy_mode: decode_json_col(&privacy_json, 7)?,
            capture: decode_json_col(&capture_json, 8)?,
            consent: decode_json_col(&consent_json, 9)?,
            status: decode_json_col(&status_json, 10)?,
            created_at: r.get::<_, i64>(11)? as u64,
        })
    }

    fn map_entry_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<CaseEntry> {
        let audience_json: String = r.get(3)?;
        let kind_json: String = r.get(4)?;
        Ok(CaseEntry {
            entry_id: r.get(0)?,
            case_id: r.get(1)?,
            submission_id: r.get(2)?,
            audience: decode_json_col(&audience_json, 3)?,
            kind: decode_json_col(&kind_json, 4)?,
            author_label: r.get(5)?,
            body: r.get(6)?,
            created_at: r.get::<_, i64>(7)? as u64,
        })
    }
}
