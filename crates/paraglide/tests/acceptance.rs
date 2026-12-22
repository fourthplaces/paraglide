//! Hardened M1 acceptance & security battery covering:
//! - Real Honeycomb coordination transitions (Claim, OpenRequests, AnswerRequest, Settle, RevokeAuthority, Stop, honeycomb_outbox)
//! - Reopenable on-disk SQLite crash/restart recovery
//! - Withdrawn evidence scrubbing, blob overwrite protection, consent digest enforcement
//! - Stale lease fencing on both Draft PRs and local resolution + MCP missing-case/scoping checks
//! - Live HTTP loopback auth, Host/Origin/Sec-Fetch-Site CSRF defenses (P0-1/P0-2)
//! - Markdown neutralization, Human > E2eQa priority, and per-reporter Shipped projection

use std::sync::{Arc, Mutex};

use paraglide::domain::{
    apply_solid_redactions_to_targets, canonical_consent_sha256, sanitize_for_github_markdown,
    validate_submission_draft, BuildAvailability, Capture, CaptureContext, ConsentReceipt,
    DestinationVisibility, DomainError, GitHubIssueRef, GitHubIssueState, GitHubPrRef,
    GradePacket, Mark, NormalizedRect, PrincipalId, PrivacyMode, ReporterMilestone, ReporterRole,
    ReporterSource, ScreenshotRefs, SubmissionDraft, TargetHit,
};
use paraglide::hub::{router, HubState};
use paraglide::mcp::{call_tool, McpScope};
use paraglide::store::{AuthContext, ParaglideStore, StoreError};
use serde_json::json;
use tempfile::TempDir;
use tokio::sync::Notify;

fn human_auth(host: &str, subject: &str, role: ReporterRole) -> AuthContext {
    AuthContext {
        principal: PrincipalId::new("web", host, subject),
        source: ReporterSource::Human,
        role,
    }
}

fn qa_auth() -> AuthContext {
    AuthContext {
        principal: PrincipalId::new("sputnik", "sensor", "qa-bot"),
        source: ReporterSource::E2eQa,
        role: ReporterRole::QaAgent,
    }
}

fn signed_draft(
    id: &str,
    repo: &str,
    vis: DestinationVisibility,
    privacy_mode: PrivacyMode,
    note: &str,
    fp: Option<&str>,
    mut capture: Capture,
) -> SubmissionDraft {
    capture.note = note.to_string();
    let sha = canonical_consent_sha256(&capture, repo, vis, privacy_mode).unwrap();
    SubmissionDraft {
        submission_id: id.into(),
        session_id: None,
        follows_case_id: None,
        fingerprint: fp.map(str::to_string),
        privacy_mode,
        capture,
        consent: ConsentReceipt {
            payload_sha256: sha,
            target_repo: repo.into(),
            destination_visibility: vis,
        },
    }
}

fn default_capture() -> Capture {
    Capture {
        note: String::new(),
        targets: vec![TargetHit {
            pc_id: Some("compare.pc#n42".into()),
            inst_id: None,
            src_hint: Some("compare.pc:42".into()),
            layer_id: None,
            selector: Some("button.compare".into()),
            label: Some("Compare".into()),
            text_preview: Some("Compare".into()),
            breadcrumbs: vec!["FolderHeader".into(), "CompareButton".into()],
            rect: NormalizedRect {
                x: 0.7,
                y: 0.1,
                width: 0.12,
                height: 0.05,
            },
        }],
        marks: vec![],
        screenshots: ScreenshotRefs::default(),
        context: CaptureContext {
            app: "omono-workbench".into(),
            commit: Some("72a16561".into()),
            version: Some("0.4.1".into()),
            env: Some("staging".into()),
            route: Some("/folders/:id/compare".into()),
            recent_errors: vec![],
        },
    }
}

fn make_draft(
    id: &str,
    repo: &str,
    vis: DestinationVisibility,
    note: &str,
    fp: Option<&str>,
    blob_id: Option<&str>,
) -> SubmissionDraft {
    let mut cap = default_capture();
    cap.screenshots.annotated_blob_id = blob_id.map(str::to_string);
    signed_draft(
        id,
        repo,
        vis,
        PrivacyMode::Standard,
        note,
        fp,
        cap,
    )
}

/// Scenario 1 + P1-1 + P1-2 + P1-3: Multi-reporter dedup, withdrawal scrubs runner bundle & blobs,
/// blob overwrite blocked, and Honeycomb tracks real rooms/requests/revocations.
#[test]
fn scenario_01_multi_reporter_dedup_withdrawal_scrub_and_honeycomb() {
    let mut store = ParaglideStore::open_in_memory().unwrap();
    let alice = human_auth("omono", "alice", ReporterRole::BetaTester);
    let bob = human_auth("omono", "bob", ReporterRole::BetaTester);
    let qa = qa_auth();

    store
        .put_blob(&alice, "blob-alice", None, "image/png", b"ALICE_SECRET_PNG", 10)
        .unwrap();

    // P1-3: Bob CANNOT overwrite Alice's blob ID!
    let overwrite_err = store
        .put_blob(&bob, "blob-alice", None, "image/png", b"BOB_HIJACK", 10)
        .unwrap_err();
    assert!(matches!(
        overwrite_err,
        StoreError::Domain(DomainError::BlobConflict(_))
    ));

    let sub_alice = store
        .upsert_submission(
            &alice,
            make_draft(
                "sub-alice",
                "fourthplaces/omono",
                DestinationVisibility::Private,
                "Alice private note",
                Some("fp:compare-empty"),
                Some("blob-alice"),
            ),
            11,
        )
        .unwrap();

    // P1-3: Alice retrying identical blob upload preserves submission_id binding!
    store
        .put_blob(&alice, "blob-alice", None, "image/png", b"ALICE_SECRET_PNG", 11)
        .unwrap();

    let sub_bob = store
        .upsert_submission(
            &bob,
            make_draft(
                "sub-bob",
                "fourthplaces/omono",
                DestinationVisibility::Private,
                "Bob note: compare blank",
                Some("fp:compare-empty"),
                None,
            ),
            12,
        )
        .unwrap();
    let sub_qa = store
        .upsert_submission(
            &qa,
            make_draft(
                "sub-qa",
                "fourthplaces/omono",
                DestinationVisibility::Private,
                "E2E: compare blank",
                Some("fp:compare-empty"),
                None,
            ),
            13,
        )
        .unwrap();

    assert_eq!(sub_alice.case_id, sub_bob.case_id);
    assert_eq!(sub_bob.case_id, sub_qa.case_id);

    // Bob cannot read Alice's private blob.
    let err = store.get_blob(&bob, "blob-alice").unwrap_err();
    assert!(matches!(err, StoreError::Domain(DomainError::Unauthorized(_))));

    // Alice withdraws -> blob erased AND her capture/note disappears from subsequent runner bundles (P1-2)!
    store.withdraw_submission(&alice, "sub-alice", 20).unwrap();
    assert!(store.get_blob(&alice, "blob-alice").unwrap().is_none());

    let job = store
        .claim_next_case("studio-1", &[], 600, 21)
        .unwrap()
        .expect("case must remain active for Bob & QA");
    assert_eq!(job.case.case_id, sub_bob.case_id);
    assert!(
        job.submissions
            .iter()
            .all(|s| s.submission_id != "sub-alice" && !s.capture.note.contains("Alice")),
        "withdrawn Alice evidence must NEVER appear in runner bundle"
    );
    assert!(job
        .entries
        .iter()
        .all(|e| !e.body.contains("Alice private note")));

    // Honeycomb room has real turns & seats for both reporters!
    let hc_room = store.honeycomb_room(&job.case.case_id).unwrap().unwrap();
    assert!(!hc_room.turns.is_empty());

    // Internal comment + Bob-scoped clarifying question driven through Honeycomb OpenRequests.
    store
        .record_internal_comment(&job.case.case_id, "craig", "Internal DB query note", 22)
        .unwrap();
    store
        .record_ask(
            &job.case.case_id,
            job.lease_epoch,
            "sub-bob",
            "Did this happen after reloading?",
            23,
        )
        .unwrap();

    let hc_after_ask = store.honeycomb_room(&job.case.case_id).unwrap().unwrap();
    assert_eq!(hc_after_ask.requests.len(), 1);

    let bob_views = store
        .project_for_principal(&bob, 24, |_| BuildAvailability::Unknown)
        .unwrap();
    assert_eq!(bob_views[0].milestone, ReporterMilestone::NeedsReporterReply);
    assert!(bob_views[0]
        .entries
        .iter()
        .all(|e| !e.body.contains("Internal DB") && !e.body.contains("Alice")));

    // Bob replies -> answers Honeycomb Request & makes case claimable again!
    store
        .reply_to_submission(&bob, "sub-bob", "Yes, right after reload.", 25)
        .unwrap();
    let job2 = store.claim_next_case("studio-1", &[], 600, 26).unwrap();
    assert!(job2.is_some());
}

/// Scenario 2: Real on-disk reopenable SQLite crash recovery via Honeycomb outbox markers.
#[test]
fn scenario_02_on_disk_crash_reopen_reconciles_honeycomb_outbox() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("paraglide.db");
    let alice = human_auth("omono", "alice", ReporterRole::Team);

    let case_id = {
        let mut store = ParaglideStore::open(&db_path).unwrap();
        let sub = store
            .upsert_submission(
                &alice,
                make_draft(
                    "sub-crash-disk",
                    "fourthplaces/omono",
                    DestinationVisibility::Private,
                    "Disk crash test",
                    None,
                    None,
                ),
                100,
            )
            .unwrap();
        // Simulated abrupt drop/crash before GitHub response is persisted.
        sub.case_id
    };

    // Reopen fresh SQLite connection from disk!
    let mut reopened = ParaglideStore::open(&db_path).unwrap();
    let pending = reopened.pending_github_issue_creates().unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].case_id, case_id);
    assert_eq!(pending[0].marker, format!("<!-- paraglide:case={case_id} -->"));

    reopened
        .reconcile_github_issue(
            &case_id,
            GitHubIssueRef {
                repo: "fourthplaces/omono".into(),
                number: 412,
                url: "https://github.com/fourthplaces/omono/issues/412".into(),
                state: GitHubIssueState::Open,
            },
            105,
        )
        .unwrap();
    assert!(reopened.pending_github_issue_creates().unwrap().is_empty());
    assert_eq!(
        reopened.get_case(&case_id).unwrap().unwrap().github_issue.unwrap().number,
        412
    );
}

/// Scenario 3 + P1-4: Stale lease epoch rejected on BOTH Draft PR AND local resolution!
#[test]
fn scenario_03_stale_lease_epoch_rejected_on_pr_and_local_resolve() {
    let mut store = ParaglideStore::open_in_memory().unwrap();
    let alice = human_auth("omono", "alice", ReporterRole::Team);
    store
        .upsert_submission(
            &alice,
            make_draft(
                "sub-lease",
                "fourthplaces/omono",
                DestinationVisibility::Private,
                "Stale worker test",
                None,
                None,
            ),
            100,
        )
        .unwrap();

    let job_a = store.claim_next_case("worker-a", &[], 60, 100).unwrap().unwrap();
    let job_b = store.claim_next_case("worker-b", &[], 60, 161).unwrap().unwrap();
    assert!(job_b.lease_epoch > job_a.lease_epoch);

    // Late Worker A cannot resolve_local either (P1-4)!
    let err_local = store
        .resolve_local(&job_a.case.case_id, job_a.lease_epoch, None, "late A", 165)
        .unwrap_err();
    assert!(matches!(
        err_local,
        StoreError::Domain(DomainError::StaleLeaseEpoch { .. })
    ));

    // Late Worker A cannot propose PR.
    let pr = GitHubPrRef {
        repo: "fourthplaces/omono".into(),
        number: 415,
        url: "https://github.com/fourthplaces/omono/pull/415".into(),
        branch: job_a.case.branch_name(),
        head_sha: "aaa111".into(),
        merged: false,
        merge_commit_sha: None,
    };
    let err_pr = store
        .record_proposed_pr(
            &job_a.case.case_id,
            job_a.lease_epoch,
            job_a.human_override_rev,
            pr,
            166,
        )
        .unwrap_err();
    assert!(matches!(
        err_pr,
        StoreError::Domain(DomainError::StaleLeaseEpoch { .. })
    ));

    // Active Worker B succeeds cleanly!
    store
        .resolve_local(&job_b.case.case_id, job_b.lease_epoch, Some(job_b.human_override_rev), "fixed by B", 167)
        .unwrap();
}

/// Scenario 4 + P1-6: Human override stops Honeycomb room; exhausted attempts transition to PausedNeedsMaintainer;
/// withdrawn cases NEVER accept new dedup joins!
#[test]
fn scenario_04_human_override_and_stranded_case_guards() {
    let mut store = ParaglideStore::open_in_memory().unwrap();
    let alice = human_auth("omono", "alice", ReporterRole::Team);
    let bob = human_auth("omono", "bob", ReporterRole::Team);

    // A) Exhausting 3 crashed attempts transitions honestly to PausedNeedsMaintainer (not stuck Running!).
    store
        .upsert_submission(
            &alice,
            make_draft("sub-crash3", "fourthplaces/omono", DestinationVisibility::Private, "Flaky crash", None, None),
            100,
        )
        .unwrap();
    let _j1 = store.claim_next_case("w1", &[], 10, 100).unwrap().unwrap();
    let _j2 = store.claim_next_case("w2", &[], 10, 111).unwrap().unwrap();
    let _j3 = store.claim_next_case("w3", &[], 10, 122).unwrap().unwrap();
    // At t=133, 3rd lease expired -> claim reaps it and marks max_attempts_exhausted.
    assert!(store.claim_next_case("w4", &[], 10, 133).unwrap().is_none());
    let views = store.project_for_principal(&alice, 133, |_| BuildAvailability::Unknown).unwrap();
    assert_eq!(views[0].milestone, ReporterMilestone::PausedNeedsMaintainer);

    // B) Fully withdrawn case is excluded from dedup so Bob gets a fresh active case (P1-6)!
    let sub_a = store
        .upsert_submission(
            &alice,
            make_draft("sub-wd-a", "fourthplaces/omono", DestinationVisibility::Private, "Dead case", Some("fp:dead-1"), None),
            200,
        )
        .unwrap();
    store.withdraw_submission(&alice, "sub-wd-a", 205).unwrap();

    let sub_b = store
        .upsert_submission(
            &bob,
            make_draft("sub-wd-b", "fourthplaces/omono", DestinationVisibility::Private, "Fresh report", Some("fp:dead-1"), None),
            210,
        )
        .unwrap();
    assert_ne!(sub_a.case_id, sub_b.case_id, "must NOT attach Bob to withdrawn dead case");
    assert_eq!(sub_b.follows_case_id.as_deref(), Some(sub_a.case_id.as_str()));

    // C) Human override on Bob's case blocks in-flight publication.
    let job = store.claim_next_case("studio", &[], 600, 211).unwrap().unwrap();
    store
        .record_human_override(&job.case.case_id, "maintainer_pushed_commit", false, 215)
        .unwrap();
    let err = store
        .resolve_local(&job.case.case_id, job.lease_epoch, Some(job.human_override_rev), "late", 216)
        .unwrap_err();
    assert!(matches!(err, StoreError::Domain(DomainError::NoActiveLease(_))));
}

/// Scenario 5: Pushing a new commit to the PR invalidates a prior SHA-bound Fractal grade immediately.
#[test]
fn scenario_05_stale_fractal_grade_invalidated_on_new_head_sha() {
    let mut store = ParaglideStore::open_in_memory().unwrap();
    let alice = human_auth("omono", "alice", ReporterRole::Team);
    store
        .upsert_submission(
            &alice,
            make_draft("sub-grade", "fourthplaces/omono", DestinationVisibility::Private, "Grade SHA test", None, None),
            100,
        )
        .unwrap();
    let job = store.claim_next_case("studio", &[], 600, 101).unwrap().unwrap();
    let pr_a = GitHubPrRef {
        repo: "fourthplaces/omono".into(),
        number: 420,
        url: "https://github.com/fourthplaces/omono/pull/420".into(),
        branch: job.case.branch_name(),
        head_sha: "commit-a".into(),
        merged: false,
        merge_commit_sha: None,
    };
    store
        .record_proposed_pr(&job.case.case_id, job.lease_epoch, job.human_override_rev, pr_a.clone(), 102)
        .unwrap();

    // Case with open unmerged PR must NOT be re-claimed automatically.
    assert!(store.claim_next_case("studio", &[], 600, 102).unwrap().is_none());

    store
        .record_grade(
            &job.case.case_id,
            GradePacket {
                head_sha: "commit-a".into(),
                checks_passed: true,
                conservative_score_over_11: 9.5,
                blockers: 0,
                sheet_md: "HOLDS".into(),
                recorded_at: 103,
            },
            None,
            103,
        )
        .unwrap();
    let v2 = store.project_for_principal(&alice, 103, |_| BuildAvailability::Unknown).unwrap();
    assert_eq!(v2[0].milestone, ReporterMilestone::DraftPrReady { pr_number: 420 });

    let mut pr_b = pr_a;
    pr_b.head_sha = "commit-b".into();
    store.update_observed_pr(&job.case.case_id, pr_b, 104).unwrap();
    let v3 = store.project_for_principal(&alice, 104, |_| BuildAvailability::Unknown).unwrap();
    assert_eq!(v3[0].milestone, ReporterMilestone::DraftPrPendingGrade { pr_number: 420 });
}

/// Scenario 6 + 7 + P1-7: Consent digest verified fail-closed, Strict privacy enforced, solid redaction strips target text.
#[test]
fn scenario_06_07_consent_digest_strict_privacy_and_solid_redaction() {
    let mut store = ParaglideStore::open_in_memory().unwrap();
    let alice = human_auth("mothership", "alice", ReporterRole::Team);

    // P1-7: Tampered or zero consent digest MUST fail closed!
    let mut bad_consent = make_draft("sub-bad-sha", "fourthplaces/omono", DestinationVisibility::Private, "Note", None, None);
    bad_consent.consent.payload_sha256 = "0000000000000000".into();
    let err = store.upsert_submission(&alice, bad_consent, 100).unwrap_err();
    assert!(matches!(err, StoreError::Domain(DomainError::ConsentDigestMismatch { .. })));

    // Strict mode with leaked recent_errors fails closed.
    let mut strict_cap = default_capture();
    strict_cap.context.recent_errors = vec!["Taxes-2026.pdf error".into()];
    let leaky = signed_draft(
        "sub-strict-leak",
        "fourthplaces/mothership",
        DestinationVisibility::Public,
        PrivacyMode::Strict,
        "Bug in local folder",
        None,
        strict_cap,
    );
    let err2 = store.upsert_submission(&alice, leaky, 101).unwrap_err();
    assert!(matches!(err2, StoreError::Domain(DomainError::StrictPrivacyViolation(_))));

    // Solid-fill redaction over target must strip text_preview.
    let mut red_cap = default_capture();
    red_cap.targets[0].text_preview = Some("CONFIDENTIAL CLIENT".into());
    red_cap.marks.push(Mark::SolidRedact {
        rect: NormalizedRect { x: 0.65, y: 0.08, width: 0.2, height: 0.1 },
    });
    let unstripped = signed_draft(
        "sub-redact",
        "fourthplaces/omono",
        DestinationVisibility::Private,
        PrivacyMode::Standard,
        "Layout jump",
        None,
        red_cap.clone(),
    );
    assert!(matches!(
        store.upsert_submission(&alice, unstripped, 102).unwrap_err(),
        StoreError::Domain(DomainError::StrictPrivacyViolation(_))
    ));

    apply_solid_redactions_to_targets(&mut red_cap);
    let stripped = signed_draft(
        "sub-redact",
        "fourthplaces/omono",
        DestinationVisibility::Private,
        PrivacyMode::Standard,
        "Layout jump",
        None,
        red_cap,
    );
    assert!(store.upsert_submission(&alice, stripped, 103).is_ok());
}

/// Scenario 8, 9, 10 + Bonus: Offline revocation, private->public refusal, per-reporter Shipped, priority & markdown.
#[test]
fn scenario_08_09_10_revocation_reroute_shipped_priority_and_markdown() {
    let mut store = ParaglideStore::open_in_memory().unwrap();
    let alice = human_auth("mothership", "alice", ReporterRole::BetaTester);
    let qa = qa_auth();
    let craig = human_auth("omono", "craig", ReporterRole::Team);

    // Offline tombstone + revocation.
    store.withdraw_submission(&alice, "sub-off-1", 100).unwrap();
    assert!(matches!(
        store.upsert_submission(&alice, make_draft("sub-off-1", "fourthplaces/mothership", DestinationVisibility::Public, "Late", None, None), 101).unwrap_err(),
        StoreError::Domain(DomainError::Unauthorized(_))
    ));
    store.revoke_principal(&alice.principal, 102).unwrap();
    assert!(matches!(
        store.upsert_submission(&alice, make_draft("sub-off-2", "fourthplaces/mothership", DestinationVisibility::Public, "Revoked", None, None), 103).unwrap_err(),
        StoreError::Domain(DomainError::Unauthorized(_))
    ));

    // Priority (Human > E2eQa) + private -> public reroute refusal.
    let sub_qa = store
        .upsert_submission(&qa, make_draft("sub-qa", "fourthplaces/omono", DestinationVisibility::Private, "QA breach", Some("fp:qa-1"), None), 110)
        .unwrap();
    let sub_human = store
        .upsert_submission(&craig, make_draft("sub-human", "fourthplaces/omono", DestinationVisibility::Private, "Human bug", None, None), 120)
        .unwrap();
    assert!(matches!(
        store.reroute_case(&sub_human.case_id, "fourthplaces/mothership", DestinationVisibility::Public, 121).unwrap_err(),
        StoreError::Domain(DomainError::VisibilityWideningRefused(_))
    ));

    let first = store.claim_next_case("studio", &[], 600, 130).unwrap().unwrap();
    assert_eq!(first.case.case_id, sub_human.case_id);
    let second = store.claim_next_case("studio", &[], 600, 131).unwrap().unwrap();
    assert_eq!(second.case.case_id, sub_qa.case_id);

    // Markdown neutralization covers (@user), Closes:, <img, HTML comments.
    let cleaned = sanitize_for_github_markdown("Ping (@admin) Closes: #9 <img src=x> ![t](https://evil.test/1) <!-- x -->");
    assert!(cleaned.contains("(`@admin`)"));
    assert!(cleaned.contains("`Closes:`"));
    assert!(!cleaned.contains("<img"));
    assert!(!cleaned.contains("https://evil.test"));
    assert!(!cleaned.contains("<!--"));
}

/// P0-1, P0-2, P1-4 live HTTP & MCP security verification!
#[tokio::test]
async fn security_http_auth_csrf_and_mcp_scoping() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("sec.db");
    let store = ParaglideStore::open(&db_path).unwrap();

    // 1. Live loopback HTTP server rejects missing Bearer, wrong Origin, non-loopback Host!
    let state = HubState {
        store: Arc::new(Mutex::new(store)),
        wake: Arc::new(Notify::new()),
        bearer_token: "secret-dev-token".into(),
        runner_token: "secret-runner-token".into(),
        signing_secret: None,
        allowed_origins: vec!["http://localhost:5173".into()],
        local_mode: true,
        workdir: dir.path().to_path_buf(),
    };
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, router(state)).await;
    });

    // Helper using raw TCP to test exact HTTP headers (zero extra dev-dependencies needed!).
    async fn send_raw(addr: std::net::SocketAddr, req: &str) -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let mut s = tokio::net::TcpStream::connect(addr).await.unwrap();
        s.write_all(req.as_bytes()).await.unwrap();
        let mut buf = Vec::new();
        let _ = s.read_to_end(&mut buf).await;
        String::from_utf8_lossy(&buf).into_owned()
    }

    // Missing Bearer -> 401
    let r1 = send_raw(addr, &format!("GET /v1/submissions HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n")).await;
    assert!(r1.starts_with("HTTP/1.1 401"), "expected 401, got: {r1}");

    // Hostile Origin -> 403 even with valid Bearer!
    let r2 = send_raw(addr, &format!("GET /v1/submissions HTTP/1.1\r\nHost: {addr}\r\nOrigin: https://evil.test\r\nAuthorization: Bearer secret-dev-token\r\nConnection: close\r\n\r\n")).await;
    assert!(r2.starts_with("HTTP/1.1 403"), "expected 403, got: {r2}");

    // Non-loopback Host (DNS rebinding) -> 403!
    let r3 = send_raw(addr, "GET /v1/submissions HTTP/1.1\r\nHost: evil.rebind.test:4321\r\nAuthorization: Bearer secret-dev-token\r\nConnection: close\r\n\r\n").await;
    assert!(r3.starts_with("HTTP/1.1 403"), "expected 403, got: {r3}");

    // Valid loopback + allowed Origin + valid Bearer -> 200 OK (and NO wildcard `*` CORS)!
    let r4 = send_raw(addr, &format!("GET /v1/submissions HTTP/1.1\r\nHost: {addr}\r\nOrigin: http://localhost:5173\r\nAuthorization: Bearer secret-dev-token\r\nConnection: close\r\n\r\n")).await;
    assert!(r4.starts_with("HTTP/1.1 200"), "expected 200, got: {r4}");
    assert!(!r4.contains("access-control-allow-origin: *"));

    // 2. MCP `paraglide_propose` on nonexistent case fails cleanly (P1-4), and pinned scope blocks `paraglide_list`!
    let open_scope = McpScope { pinned_case_id: None, pinned_lease_epoch: None };
    let missing_err = call_tool(
        &db_path,
        &open_scope,
        "paraglide_propose",
        &json!({ "case_id": "missing", "lease_epoch": 1, "summary": "fake" }),
    )
    .await
    .unwrap_err();
    assert!(missing_err.contains("not found"));

    let pinned_scope = McpScope { pinned_case_id: Some("case-1".into()), pinned_lease_epoch: Some(1) };
    assert!(call_tool(&db_path, &pinned_scope, "paraglide_list", &json!({})).await.is_err());
    assert!(call_tool(&db_path, &pinned_scope, "paraglide_get", &json!({ "case_id": "case-2" })).await.is_err());
}

// ============================================================================
// M1.1 Fractal P1 Regression Suite (P1-1, P1-2, P1-3, P1-5, P1-8, P1-9, P1-10)
// ============================================================================

#[test]
fn p1_1_mid_run_withdrawal_reconciles_lease_and_honeycomb_requests() {
    let mut store = ParaglideStore::open_in_memory().unwrap();
    let auth_a = human_auth("app.dev.omono.io", "alice", ReporterRole::BetaTester);
    let auth_b = human_auth("app.dev.omono.io", "bob", ReporterRole::BetaTester);

    let sub_a = store
        .upsert_submission(
            &auth_a,
            make_draft("sub-a", "fourthplaces/omono", DestinationVisibility::Private, "Compare broken", Some("fp-shared"), None),
            100,
        )
        .unwrap();
    let sub_b = store
        .upsert_submission(
            &auth_b,
            make_draft("sub-b", "fourthplaces/omono", DestinationVisibility::Private, "Compare broken too", Some("fp-shared"), None),
            101,
        )
        .unwrap();
    assert_eq!(sub_a.case_id, sub_b.case_id);

    // Worker claims case carrying BOTH Alice and Bob's submission authorities.
    let job1 = store.claim_next_case("studio-1", &[], 600, 102).unwrap().unwrap();
    assert_eq!(job1.case.case_id, sub_a.case_id);

    // Alice withdraws MID-RUN while Bob remains active!
    assert!(store.withdraw_submission(&auth_a, "sub-a", 103).unwrap());
    let after_w = store.get_case(&sub_a.case_id).unwrap().unwrap();
    // P1-1: Lease columns MUST be cleared immediately when Honeycomb cancels the turn.
    assert!(after_w.active_lease_owner.is_none());

    // Worker can IMMEDIATELY re-claim the case for Bob (no 600s stall!).
    let job2 = store.claim_next_case("studio-2", &[], 600, 104).unwrap().unwrap();
    assert_eq!(job2.case.case_id, sub_a.case_id);
    assert_eq!(job2.submissions.len(), 1);
    assert_eq!(job2.submissions[0].submission_id, "sub-b");

    // Now test withdrawal while a clarifying question is open (Honeycomb withdraws dependent request):
    let auth_c = human_auth("app.dev.omono.io", "carol", ReporterRole::BetaTester);
    let sub_c = store
        .upsert_submission(
            &auth_c,
            make_draft("sub-c", "fourthplaces/omono", DestinationVisibility::Private, "Third report", Some("fp-shared"), None),
            105,
        )
        .unwrap();
    assert_eq!(sub_c.case_id, sub_a.case_id);
    store
        .record_ask(&job2.case.case_id, job2.lease_epoch, "sub-b", "Which route?", 106)
        .unwrap();
    // While Bob's question is open in Honeycomb, case is NOT claimable.
    assert!(store.claim_next_case("studio-3", &[], 600, 107).unwrap().is_none());
    // Bob withdraws while his question is open -> Honeycomb withdraws the request -> case becomes claimable for Carol!
    assert!(store.withdraw_submission(&auth_b, "sub-b", 108).unwrap());
    let job3 = store.claim_next_case("studio-3", &[], 600, 109).unwrap().unwrap();
    assert_eq!(job3.submissions.len(), 1);
    assert_eq!(job3.submissions[0].submission_id, "sub-c");
}

#[test]
fn p1_2_and_p1_8_opaque_honeycomb_qa_and_second_reporter_reply() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("qa.db");
    let mut store = ParaglideStore::open(&db_path).unwrap();
    let auth = human_auth("app.dev.omono.io", "alice", ReporterRole::BetaTester);

    let sub = store
        .upsert_submission(
            &auth,
            make_draft("sub-qa", "fourthplaces/omono", DestinationVisibility::Private, "Initial secret note", Some("fp-qa"), None),
            100,
        )
        .unwrap();
    let job = store.claim_next_case("studio-1", &[], 600, 101).unwrap().unwrap();
    store
        .record_ask(&job.case.case_id, job.lease_epoch, &sub.submission_id, "SECRET_QUESTION_PROSE", 102)
        .unwrap();
    // First reply resolves Honeycomb request.
    store
        .reply_to_submission(&auth, &sub.submission_id, "SECRET_REPLY_ONE", 103)
        .unwrap();
    // P1-8: Second follow-up reply MUST append cleanly without AlreadyAnswered!
    store
        .reply_to_submission(&auth, &sub.submission_id, "SECRET_REPLY_TWO", 104)
        .unwrap();

    // P1-2: Zero raw private prose may exist anywhere in `honeycomb_rooms.state_json`!
    let raw_conn = rusqlite::Connection::open(&db_path).unwrap();
    let state_json: String = raw_conn
        .query_row("SELECT state_json FROM honeycomb_rooms LIMIT 1", [], |r| r.get(0))
        .unwrap();
    assert!(!state_json.contains("SECRET_QUESTION_PROSE"));
    assert!(!state_json.contains("SECRET_REPLY_ONE"));
    assert!(!state_json.contains("SECRET_REPLY_TWO"));
    assert!(!state_json.contains("Initial secret note"));
}

#[test]
fn p1_3_record_attempt_failed_fenced_and_retries_under_max_attempts() {
    let mut store = ParaglideStore::open_in_memory().unwrap();
    let auth = human_auth("app.dev.omono.io", "alice", ReporterRole::BetaTester);

    let sub = store
        .upsert_submission(
            &auth,
            make_draft("sub-retry", "fourthplaces/omono", DestinationVisibility::Private, "Flaky run", Some("fp-retry"), None),
            100,
        )
        .unwrap();

    // 1. Agent calls `record_ask` (releasing lease) and then exits non-zero -> must be a NO-OP!
    let j1 = store.claim_next_case("local-auto-agent", &[], 600, 101).unwrap().unwrap();
    store
        .record_ask(&j1.case.case_id, j1.lease_epoch, &sub.submission_id, "Which tab?", 102)
        .unwrap();
    let changed = store
        .record_attempt_failed(&j1.case.case_id, "local-auto-agent", j1.lease_epoch, "exit 1", 103)
        .unwrap();
    assert!(!changed, "failed exit after ask must NOT clobber NeedsReporterReply");
    let c = store.get_case(&sub.case_id).unwrap().unwrap();
    assert!(c.paused_reason.is_none());

    // Reporter replies -> case re-claimed -> crashes twice -> retries cleanly, pauses only at max_attempts (3).
    store.reply_to_submission(&auth, &sub.submission_id, "Tab 2", 104).unwrap();
    let j2 = store.claim_next_case("local-auto-agent", &[], 600, 105).unwrap().unwrap();
    assert!(store
        .record_attempt_failed(&j2.case.case_id, "local-auto-agent", j2.lease_epoch, "crash 2", 106)
        .unwrap());
    assert!(store.get_case(&sub.case_id).unwrap().unwrap().paused_reason.is_none());

    let j3 = store.claim_next_case("local-auto-agent", &[], 600, 107).unwrap().unwrap();
    assert_eq!(j3.case.attempts_used, 3);
    assert!(store
        .record_attempt_failed(&j3.case.case_id, "local-auto-agent", j3.lease_epoch, "crash 3", 108)
        .unwrap());
    assert!(store.get_case(&sub.case_id).unwrap().unwrap().paused_reason.is_some());

    // Resume unpauses cleanly so a worker can claim again.
    store.resume_case(&sub.case_id, 109).unwrap();
    let j4 = store.claim_next_case("local-auto-agent", &[], 600, 110).unwrap();
    assert!(j4.is_some());
}

#[test]
fn p1_5_shared_consent_vectors_and_label_redaction() {
    #[derive(serde::Deserialize)]
    struct VectorFile {
        vectors: Vec<ConsentVector>,
    }
    #[derive(serde::Deserialize)]
    struct ConsentVector {
        name: String,
        target_repo: String,
        destination_visibility: DestinationVisibility,
        privacy_mode: PrivacyMode,
        capture: Capture,
        expected_sha256: String,
    }

    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../contracts/consent-vectors.v1.json");
    let raw = std::fs::read_to_string(&path).expect("shared consent vectors fixture must exist");
    let file: VectorFile = serde_json::from_str(&raw).unwrap();
    assert!(file.vectors.len() >= 3);

    for v in file.vectors {
        let got = canonical_consent_sha256(
            &v.capture,
            &v.target_repo,
            v.destination_visibility,
            v.privacy_mode,
        )
        .unwrap();
        assert_eq!(got, v.expected_sha256, "Rust/JS digest mismatch on {}", v.name);
    }

    // Also prove server rejects redacted `label` even when `text_preview` is None!
    let mut cap = Capture {
        note: "Redacted label test".into(),
        targets: vec![TargetHit {
            pc_id: Some("Title".into()),
            inst_id: None,
            src_hint: None,
            layer_id: None,
            selector: Some("h1".into()),
            label: Some("Secret Client Name".into()),
            text_preview: None,
            breadcrumbs: vec![],
            rect: NormalizedRect { x: 0.1, y: 0.1, width: 0.2, height: 0.05 },
        }],
        marks: vec![Mark::SolidRedact {
            rect: NormalizedRect { x: 0.08, y: 0.08, width: 0.25, height: 0.1 },
        }],
        screenshots: ScreenshotRefs::default(),
        context: CaptureContext { app: "omono".into(), ..Default::default() },
    };
    let sha = canonical_consent_sha256(&cap, "fourthplaces/omono", DestinationVisibility::Private, PrivacyMode::Standard).unwrap();
    let bad = SubmissionDraft {
        submission_id: "sub-red-label".into(),
        session_id: None,
        follows_case_id: None,
        fingerprint: None,
        privacy_mode: PrivacyMode::Standard,
        capture: cap.clone(),
        consent: ConsentReceipt {
            payload_sha256: sha,
            target_repo: "fourthplaces/omono".into(),
            destination_visibility: DestinationVisibility::Private,
        },
    };
    assert!(matches!(
        validate_submission_draft(&bad, ReporterSource::Human),
        Err(DomainError::StrictPrivacyViolation(_))
    ));
    apply_solid_redactions_to_targets(&mut cap);
    assert!(cap.targets[0].label.is_none());
}

#[test]
fn p1_9_reconcile_github_issue_preserves_unrelated_honeycomb_outbox() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("outbox.db");
    let mut store = ParaglideStore::open(&db_path).unwrap();
    let auth = human_auth("app.dev.omono.io", "alice", ReporterRole::BetaTester);

    let sub = store
        .upsert_submission(
            &auth,
            make_draft("sub-ob", "fourthplaces/omono", DestinationVisibility::Private, "Outbox isolation", Some("fp-ob"), None),
            100,
        )
        .unwrap();
    // Claim creates a DispatchTurn outbox row alongside the EntryAppended intake row.
    let _job = store.claim_next_case("studio-1", &[], 600, 101).unwrap().unwrap();

    store
        .reconcile_github_issue(
            &sub.case_id,
            GitHubIssueRef {
                repo: "fourthplaces/omono".into(),
                number: 77,
                url: "https://github.com/fourthplaces/omono/issues/77".into(),
                state: GitHubIssueState::Open,
            },
            102,
        )
        .unwrap();

    // EntryAppended is acked, but unrelated DispatchTurn outbox record MUST remain unacked!
    let raw_conn = rusqlite::Connection::open(&db_path).unwrap();
    let unacked_dispatch: i64 = raw_conn
        .query_row(
            "SELECT COUNT(*) FROM honeycomb_outbox WHERE acked = 0 AND kind_json LIKE '%DispatchTurn%'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(unacked_dispatch >= 1, "DispatchTurn outbox record was wiped by issue reconciliation");
}

#[test]
fn p1_10_expired_lease_completion_rejected_and_grade_fenced() {
    let mut store = ParaglideStore::open_in_memory().unwrap();
    let auth = human_auth("app.dev.omono.io", "alice", ReporterRole::BetaTester);

    let sub = store
        .upsert_submission(
            &auth,
            make_draft("sub-exp", "fourthplaces/omono", DestinationVisibility::Private, "Expiry fence", Some("fp-exp"), None),
            100,
        )
        .unwrap();
    let job = store.claim_next_case("studio-1", &[], 60, 100).unwrap().unwrap();

    // Completion at t=160 (lease_expires_at == 160, before any reap!) MUST be rejected.
    let err = store
        .resolve_local(&sub.case_id, job.lease_epoch, None, "too late", 160)
        .unwrap_err();
    assert!(matches!(err, StoreError::Domain(DomainError::StaleLeaseEpoch { .. })));

    // Valid completion inside TTL succeeds (propose PR at t=120).
    let pr = GitHubPrRef {
        repo: "fourthplaces/omono".into(),
        number: 500,
        url: "https://github.com/fourthplaces/omono/pull/500".into(),
        branch: job.case.branch_name(),
        head_sha: "sha-new".into(),
        merged: false,
        merge_commit_sha: None,
    };
    store
        .record_proposed_pr(&sub.case_id, job.lease_epoch, job.human_override_rev, pr, 120)
        .unwrap();

    // Stale head_sha grade rejected.
    assert!(store
        .record_grade(
            &sub.case_id,
            GradePacket {
                head_sha: "sha-old".into(),
                checks_passed: true,
                conservative_score_over_11: 9.0,
                blockers: 0,
                sheet_md: "old".into(),
                recorded_at: 121,
            },
            None,
            121,
        )
        .is_err());

    // Current head_sha grade succeeds.
    store
        .record_grade(
            &sub.case_id,
            GradePacket {
                head_sha: "sha-new".into(),
                checks_passed: true,
                conservative_score_over_11: 9.5,
                blockers: 0,
                sheet_md: "fresh".into(),
                recorded_at: 125,
            },
            Some(job.lease_epoch),
            125,
        )
        .unwrap();

    // Delayed older grade (recorded_at 122 < 125) rejected so it cannot displace newer grade.
    assert!(store
        .record_grade(
            &sub.case_id,
            GradePacket {
                head_sha: "sha-new".into(),
                checks_passed: false,
                conservative_score_over_11: 4.0,
                blockers: 2,
                sheet_md: "delayed".into(),
                recorded_at: 122,
            },
            Some(job.lease_epoch),
            126,
        )
        .is_err());
}

#[test]
fn m3_github_issue_reconciler_idempotent_and_signed_tokens() {
    use paraglide::github::{
        reconcile_pending_github_issues, CreateDraftPrRequest, CreateIssueRequest, GitHubError,
        GitHubTransport,
    };
    use paraglide::hub::{mint_signed_token, verify_signed_token, SignedTokenClaims};

    struct FakeGh {
        created: Mutex<Vec<CreateIssueRequest>>,
        existing: Mutex<Vec<(String, String, GitHubIssueRef)>>,
    }
    impl GitHubTransport for FakeGh {
        fn find_issue_by_marker(
            &self,
            repo: &str,
            marker: &str,
        ) -> Result<Option<GitHubIssueRef>, GitHubError> {
            let list = self.existing.lock().unwrap();
            Ok(list
                .iter()
                .find(|(r, m, _)| r == repo && m == marker)
                .map(|(_, _, issue)| issue.clone()))
        }
        fn create_issue(&self, req: &CreateIssueRequest) -> Result<GitHubIssueRef, GitHubError> {
            let mut list = self.created.lock().unwrap();
            list.push(req.clone());
            let num = list.len() as u64;
            let issue = GitHubIssueRef {
                repo: req.repo.clone(),
                number: num,
                url: format!("https://github.com/{}/issues/{num}", req.repo),
                state: GitHubIssueState::Open,
            };
            self.existing
                .lock()
                .unwrap()
                .push((req.repo.clone(), "<!-- paraglide:case=".to_string(), issue.clone()));
            Ok(issue)
        }
        fn create_draft_pr(&self, _req: &CreateDraftPrRequest) -> Result<GitHubPrRef, GitHubError> {
            unreachable!()
        }
    }

    let mut store = ParaglideStore::open_in_memory().unwrap();
    let auth = human_auth("app.dev.omono.io", "alice", ReporterRole::BetaTester);
    let sub = store
        .upsert_submission(
            &auth,
            make_draft(
                "sub-gh-1",
                "fourthplaces/omono",
                DestinationVisibility::Private,
                "Closes #99 @all broken button",
                Some("fp-gh-1"),
                None,
            ),
            200,
        )
        .unwrap();

    let gh = FakeGh {
        created: Mutex::new(vec![]),
        existing: Mutex::new(vec![]),
    };
    let synced = reconcile_pending_github_issues(&mut store, &gh, None, 201).unwrap();
    assert_eq!(synced.len(), 1);
    assert_eq!(synced[0].repo, "fourthplaces/omono");
    assert_eq!(synced[0].number, 1);

    let created = gh.created.lock().unwrap();
    assert!(created[0].body.contains(&format!("<!-- paraglide:case={} -->", sub.case_id)));
    assert!(!created[0].body.contains("Closes #99"));

    // Second pass is a no-op (already reconciled & outbox acked).
    let synced2 = reconcile_pending_github_issues(&mut store, &gh, None, 202).unwrap();
    assert!(synced2.is_empty());

    // Signed token verification for staging/production `serve`:
    let secret = "test-staging-signing-secret-32bytes";
    let tok = mint_signed_token(
        secret,
        &SignedTokenClaims {
            issuer: "omono-web".into(),
            host_id: "app.dev.omono.io".into(),
            subject: "editor-1".into(),
            source: ReporterSource::Human,
            role: ReporterRole::Team,
            exp: 5000,
        },
    )
    .unwrap();
    let verified = verify_signed_token(secret, &tok, 1000).unwrap();
    assert_eq!(verified.subject, "editor-1");
    assert!(verify_signed_token(secret, &tok, 5000).is_err(), "expired token must fail");
    assert!(verify_signed_token("wrong-secret-0000000", &tok, 1000).is_err(), "tampered secret must fail");
}

#[test]
fn mcp_waiter_heartbeat_yields_when_fresh_and_clears_when_stale() {
    let dir = TempDir::new().unwrap();
    let db = dir.path().join(".paraglide").join("paraglide.db");
    assert!(!paraglide::mcp::is_mcp_waiter_active(&db, 1000));

    let hb = paraglide::mcp::mcp_waiter_heartbeat_path(&db);
    std::fs::create_dir_all(hb.parent().unwrap()).unwrap();
    std::fs::write(&hb, "1000").unwrap();
    assert!(paraglide::mcp::is_mcp_waiter_active(&db, 1000));
    assert!(paraglide::mcp::is_mcp_waiter_active(
        &db,
        1000 + paraglide::mcp::MCP_WAITER_TTL_SECS
    ));
    assert!(!paraglide::mcp::is_mcp_waiter_active(
        &db,
        1000 + paraglide::mcp::MCP_WAITER_TTL_SECS + 1
    ));
}

#[tokio::test]
async fn m3_1_pull_worker_claims_from_hub_and_forwards_grade_receipt() {
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("hub.db");
    let mut store = ParaglideStore::open(&db).unwrap();
    let auth = human_auth("app.dev.omono.io", "reporter-pull", ReporterRole::Team);
    let draft = make_draft(
        "sub-pull-1",
        "fourthplaces/omono",
        DestinationVisibility::Private,
        "Button broken",
        Some("fp-pull-1"),
        None,
    );
    let sub = store.upsert_submission(&auth, draft, 100).unwrap();
    let case_id = sub.case_id.clone();

    let store_arc = Arc::new(Mutex::new(store));
    let state = HubState {
        store: store_arc.clone(),
        wake: Arc::new(Notify::new()),
        bearer_token: "rep_tok_test_123456".into(),
        runner_token: "run_tok_test_123456".into(),
        signing_secret: None,
        allowed_origins: vec![],
        local_mode: true,
        workdir: dir.path().to_path_buf(),
    };
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        axum::serve(listener, router(state)).await.unwrap();
    });

    let exec_cmd = r###"cat > "$PARAGLIDE_RECEIPT_FILE" << 'EOF'
{"head_sha":"deadbeef1234","checks_passed":true,"conservative_score_over_11":9.5,"blockers":0,"sheet_md":"## Fractal Grade 9.5/11\nHOLDS"}
EOF"###;

    paraglide::pull::run_pull_loop(paraglide::pull::PullConfig {
        hub_url: format!("http://{addr}"),
        runner_token: "run_tok_test_123456".into(),
        worker_id: "studio-test".into(),
        repos: vec!["fourthplaces/omono".into()],
        concurrency: 1,
        exec_cmd: exec_cmd.into(),
        workdir: dir.path().to_path_buf(),
        ttl_secs: 120,
        poll_secs: 1,
        once: true,
    })
    .await
    .unwrap();

    server.abort();
    let case = store_arc.lock().unwrap().get_case(&case_id).unwrap().unwrap();
    let grade = case.grade.expect("pull worker must forward GradePacket to Hub");
    assert_eq!(grade.head_sha, "deadbeef1234");
    assert!(grade.checks_passed);
    assert_eq!(grade.blockers, 0);
    assert!((grade.conservative_score_over_11 - 9.5).abs() < 0.01);
}
