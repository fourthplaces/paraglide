# Paraglide — 11/10 Minimal Architecture

> Derived strictly from [`docs/design-homework.md`](design-homework.md) and reconciled against blind cross-model review (Claude + Codex + Separate-Room Clean-Room). Every fact has **one sole writer**, zero sibling capabilities are duplicated, and the Hub never calls an LLM.

---

## 1. Thesis & Ownership Ledger (Zero Duplication)

**Paraglide is one append-only feedback log with a zero-React Shadow-DOM overlay on one side, GitHub on the other, and a Honeycomb-coordinated pull queue in the middle.**

It ships as **two surfaces**:
1. **One Rust crate & binary** (`crates/paraglide`: `paraglide dev | serve | pull | mcp | submit`)
2. **One zero-React npm package** (`packages/overlay`: `@fourthplaces/paraglide`)

| Concern | Authoritative Owner | Paraglide's Exact Role |
|---|---|---|
| Visual capture, solid-fill redaction, doodle, multi-pin, consent preview, offline outbox, calm drawer | **Paraglide** (`packages/overlay`) | Owns all of it |
| `Submission` ↔ `CanonicalCase` model, privacy policy, private blobs, allowlisted reporter projection, milestones | **Paraglide** (`crates/paraglide/src/domain.rs`, `hub.rs`) | Owns all of it |
| Live element inspection, source maps, `LiveHitTarget`, `data-pc-id` / `data-dw-src` JSX stamping | **Dotwork** (`@dotwork/stage-protocol`, `@dotwork/vite`, pure inspect subpath) | Imports `LiveHitTarget` verbatim; zero forked Vite plugin or rival `data-pg-src` |
| Turn leases, clarifying `Request`s, retries, ceilings, taint, revocation, gated `Action`s, `ready_at` pull scheduling | **Honeycomb** (`honeycomb-core` + `honeycomb-store-sqlite`) | Embeds Honeycomb atomically inside the Hub's SQLite transaction |
| Git worktrees, coding-agent runtimes (`claude` / `codex` / `agy`), interactive execution | **Mothership** (or any `--exec` runner) | `paraglide pull --exec "<cmd>"` writes `job.json` and relays `RunEvent`s |
| OS sandbox, blind secret proxy, spend caps, Ed25519 `protected_files` seal | **Airlock** | Passes budget/taint envelope; never re-implements containment |
| Read-only anomaly detection & visual biopsies | **Sputnik** / Playwright E2E | Accepts `paraglide submit` / `submitQaFinding` with QA token + fingerprint |
| Review methodology & `/11` grade-sheet semantics | **Fractal** | Stores SHA-bound `GradePacket` and enforces current-head readiness |
| Code, issues, PRs, commits, CI checks, reviews, merges | **GitHub** | Observes via ETag polling; writes only its own issue, status comment, and Draft PR |
| Installed build & deployment channel | **Host App / Release System** | Widget reports build commit; Hub derives per-reporter `Shipped` from commit ancestry |

---

## 2. System Topology

```text
┌────────────────────────────────────────────────────────────────────────────┐
│  ANY HOST UI (Omono React/Prism · Mothership Zero-React Tauri · Web · E2E) │
│  ┌──────────────────────────────────────────────────────────────────────┐  │
│  │ packages/overlay (@fourthplaces/paraglide)                           │  │
│  │ • Shadow-DOM <paraglide-channel> (zero React, :host { all: initial })│  │
│  │ • Reuses Dotwork LiveHitTarget + plain DOM fallback (zero Vite req.) │  │
│  │ • High-DPI doodle + arrow + SOLID-FILL redaction + multi-pin split   │  │
│  │ • Strict privacy enforced BEFORE capture + scope-isolated error ring │  │
│  │ • Consent Preview (hashes exact frozen payload) + offline outbox     │  │
│  │ • Calm 2-way Help & Feedback drawer (allowlisted milestones/replies) │  │
│  └──────────────────────────┬───────────────────────────────────────────┘  │
└─────────────────────────────┼──────────────────────────────────────────────┘
                              │ HTTPS (Host server token OR per-install Ed25519 desktop key)
                              ▼
┌────────────────────────────────────────────────────────────────────────────┐
│  crates/paraglide (`paraglide serve` — ZERO LLM calls in Hub!)             │
│  • domain.rs   — pure zero-I/O Submission, CanonicalCase, privacy, project │
│  • hub.rs      — SQLite WAL + embedded honeycomb-store-sqlite (1 atomic tx)│
│                  + private authenticated blob store + grant/revocation wall │
│  • github.rs   — sole GitHub adapter (ETag polling, outbox markers,        │
│                  Hub-opened Draft PRs, verified write-permission commands) │
└─────────────────────────────▲──────────────────────────────────────────────┘
                              │ Outbound HTTPS polling ONLY (`paraglide pull --exec`)
                              │ (Zero inbound ports · Zero GitHub API creds in runner!)
┌─────────────────────────────┴──────────────────────────────────────────────┐
│  MAC STUDIO / EXTERNAL RUNNER (Mothership + Airlock + Fractal)             │
│  • `paraglide pull --exec "<mothership/CI command>"` writes job.json       │
│  • Runs coding & diagnostic triage inside Airlock (UntrustedInbound taint) │
│  • Pushes ONLY to `paraglide/<case_id>` (conditional expected-SHA push)    │
│  • Runs `$0` checks + blind Fractal grade bound to `head_sha`              │
│  • Hub verifies lease epoch + live GitHub state → opens Draft PR           │
└────────────────────────────────────────────────────────────────────────────┘
```

---

## 3. Single Source of Truth (One Sole Writer Per Fact)

Nothing syncs bidirectionally. Every fact has **exactly one authoritative writer**:

| Fact | Sole Authoritative Writer | How Others See It |
|---|---|---|
| Unsent / offline draft | Widget local outbox (scoped to `(issuer, host_id, subject)`) | Deleted on Hub `200`/`201`; `DELETE` leaves a Hub tombstone against late offline `PUT` |
| `Submission`, consent hash, private blobs, reporter conversation, `CanonicalCase` mapping, Honeycomb leases/ceilings, `GradePacket` | **Hub SQLite WAL** (Paraglide tables + `honeycomb_rooms`/`honeycomb_outbox` in **one atomic tx**) | Read via authorized reporter API or runner claim API |
| GitHub issue open/closed, labels, PR branch head, CI checks, maintainer reviews, merge SHA | **GitHub** | Hub observes via conditional ETag polling (webhooks strictly optional wake hints, never carry state) |
| Working tree, git branches, LLM session scratch | **Runner** (disposable) | Only structured `RunEvent`s + branch push cross back |
| Reporter's installed build / environment | **Host App** (reported per request/poll) | Hub derives per-reporter `Shipped` honestly against PR merge SHA |

**Status is computed, never stored:** `milestone = project(submission, case, honeycomb_state, github_obs, reporter_build_commit)`.

---

## 4. Core Domain Model (`crates/paraglide/src/domain.rs` — Pure Zero-I/O)

### 1. Two Distinct Durable Identities (Many-to-One)

```text
Submission (many — reporter's private relationship)
  ├── submission_id (client-minted UUID; idempotency key for PUT /v1/submissions/{id})
  ├── principal: PrincipalId { issuer, host_id, subject }   // derived strictly from auth token
  ├── source: ReporterSource (Human | E2eQa)                // derived strictly from auth token
  ├── session_id: Option<SessionId>                         // groups a multi-pin walkthrough
  ├── follows_case_id: Option<CaseId>                       // post-ship recursive follow-up lineage
  ├── privacy_mode: PrivacyMode (Standard | Strict)
  ├── capture: Capture { note, marks, targets: Vec<LiveHitTarget>, shots, context }
  ├── consent: ConsentReceipt { payload_sha256, target_repo, destination_visibility }
  ├── case_id: CaseId                                       // pointer to CanonicalCase
  └── status: Active | Withdrawn

CanonicalCase (one — engineering work item)
  ├── case_id
  ├── target_repo: RepoRef                                  // rebindable if visibility does not widen
  ├── destination_visibility: Private | Public
  ├── fingerprint: Option<ScopedFingerprint>                // scoped by (repo, app, privacy_boundary)
  ├── honeycomb_room_id / thread_id                         // owns leases, requests, ceilings, taint
  ├── github_issue: Option<GitHubIssueRef>                  // written once via crash-safe outbox
  ├── github_pr: Option<GitHubPrRef>                        // deterministic branch `paraglide/<case_id>`
  └── grade: Option<GradePacket>                            // bound strictly to exact `head_sha`
```

- **Why the split matters:** If Alice, Bob, and E2E QA report the same bug (sharing one `CanonicalCase`) and Alice withdraws or deletes her screenshot, her `Submission` and private blobs disappear cleanly while the `CanonicalCase` stays alive for Bob—and Bob never gains read access to Alice's evidence or private clarifying replies.
- **Fingerprint collapse rule:** Matches collapse **only onto open `CanonicalCase`s** within the same `(repo, app, privacy_boundary)`. Matching a `Merged`/`Shipped` case opens a **new regression `CanonicalCase`** with `follows_case_id` lineage.

### 2. Honeycomb Mapping (Zero Parallel State Machine)

| Paraglide Need | Honeycomb Primitive (Embedded in Same SQLite Tx) |
|---|---|
| Host / repo scope | `Room` |
| Canonical engineering case | `Thread` (tainted `UntrustedInbound`) |
| Clarifying question to a specific reporter | `Request` (bound to that `Submission`'s principal, with `ready_at` 7-day expiry) |
| Studio coding attempt | `TurnLease` (monotonic lease epoch + `ready_at` scheduling) |
| Draft PR readiness gate | Gated `Action`: `$0` checks → blind Fractal grade (different model, no builder transcript) → human sign-off |
| GitHub issue/PR delivery | Durable `honeycomb_outbox` + `external_ref` + `RecordExternalDelivery` |
| Withdrawal (last active submission) or human override | `RevokeAuthority` |

- **Allowlisted Reporter Projection:** Never rely on a denylist or `Visibility::Sealed` for the reporter drawer. `project_for_submission()` builds the reporter's timeline strictly from an explicit **allowlist** of `ReporterVisible` entry kinds bound to that `submission_id`—any new internal or GitHub entry kind is invisible to reporters by default.

### 3. Honest Lifecycle & SHA-Bound Readiness
- **Required transitions:**
  - `Queued → Ticketed → ReadyForRunner → Running → Grading → DraftPrReady → Merged → Shipped` (computed per reporter!)
  - **Mid-run clarification:** `Running → NeedsReporterReply → ReadyForRunner` (releases lease cleanly while waiting; max 2 questions per case).
  - **Maintainer PR review revision:** `DraftPrReady → ReadyForRunner` (grants a fresh bounded attempt budget—default 3—while preserving the case's cumulative Airlock spend cap).
  - **Clean halt exits:** `PausedNeedsMaintainer { reason }`, `Withdrawn`, `Closed`.
- **SHA-bound `GradePacket`:** `DraftPrReady` (ready for sign-off) requires **both** passing checks **and** a non-optional, blocker-free Fractal grade sheet recorded for the **exact current `head_sha`**. Any new commit immediately invalidates readiness until re-verified.
- **Per-reporter `Shipped`:** The widget reports `{ app, build_commit }`. The Hub checks whether `build_commit` contains the PR's recorded merge SHA (handles squash merges). If yes → *Shipped in your build*; if merged into a newer release not yet installed → *Available in newer build*; otherwise → *Merged*. Never lies.

---

## 5. Crash Consistency, Publication Fences & Runner Protocol

### Crash-Safe External Delivery (Hub → GitHub)
1. Every Hub-created GitHub issue body begins with a hidden marker `<!-- paraglide:case=<case_id> -->`.
2. Creating an issue writes an outbox intent atomically inside the SQLite transaction.
3. If the Hub crashes mid-HTTP call and wakes with an uncertain create, it **lists recent bot-authored issues** (avoiding GitHub Search indexing lag) for `paraglide:case=<case_id>` before ever issuing a second `POST /issues`.
4. **Polling is authoritative; webhooks are optional wake hints.** Conditional ETag polling reconciles missed or out-of-order GitHub events cleanly.

### Zero-Config Transparent Local Dev (`paraglide dev` — "Just Works Locally")
- **Zero separate terminal, zero GitHub tokens, zero dual overlay code:** `paraglide dev` is literally `paraglide serve` bound strictly to `127.0.0.1` (default `:4321`, persisted in gitignored `.paraglide/paraglide.db`) with the GitHub adapter disabled.
- **Transparent auto-start:**
  - In local Vite/Tauri dev builds, a tiny dev-server middleware hook (or `paraglide mcp` on first call) **auto-spawns `paraglide dev` headlessly** on demand and shuts it down cleanly—no extra terminal tab to remember.
  - The overlay speaks the **exact same `PUT /v1/submissions/{id}` API** whether pointed at loopback `127.0.0.1:4321` locally or `https://feedback.fourthplaces.dev` in staging/prod.
- **Instant HMR vibe-coding loop (rides host HMR — never rebuilds a bundler):**
  1. Tap the floating pill (or `⌘⇧.`) on `localhost` → highlight element + doodle + note → **Send**.
  2. Viewport unfreezes immediately into a calm *"Working on #1…"* pill.
  3. Your open local coding agent (Antigravity, Claude Code, Codex, or Mothership) connected via `paraglide mcp` wakes immediately from **`paraglide_wait`**, receives the annotated screenshot + `LiveHitTarget` GPS, and edits files directly in your working tree.
  4. **The host app's existing Vite / `@dotwork/vite` / Tauri HMR hot-reloads the live UI in `< 500ms`.**
  5. Agent calls `paraglide_resolve` (or `paraglide_ask`) → floating pill flashes **"Updated — looks good / Tweak again"** (with an optional escape hatch to promote bigger findings into a real GitHub ticket later).

### Zero-Credential Runner Publication (`paraglide pull` + 6-Tool `paraglide mcp`)
```sh
paraglide pull --hub https://hub.example --repos fourthplaces/omono --concurrency 3 --exec "mothership run-job"
```
- **Deterministic `$0` queue dispatcher:** Even when 30 tickets flood in at once, 27 wait safely in SQLite at `$0` while up to `--concurrency N` (e.g. `3`) isolated worker sessions run in parallel (`Human > E2eQa` priority). An LLM session is never used as the durable job queue.
- **6-Tool MCP Server (`paraglide mcp`)** (same pattern as `fourthplaces/sputnik`, works identically in both local `paraglide dev` and unattended `paraglide pull`):
  1. `paraglide_list` — list queued/active cases *(interactive / local mode only; disabled for single-case unattended workers)*
  2. `paraglide_wait` — block cleanly until a new local capture or reporter reply arrives *(instant wake for local vibe-coding!)*
  3. `paraglide_get` — fetch one case's annotated screenshot path, `LiveHitTarget`s, host context, and thread history
  4. `paraglide_ask` — post one concise clarifying question back to the reporter and pause cleanly while waiting
  5. `paraglide_propose` — submit `{ branch, head_sha, summary }` (Hub opens Draft PR) — or mark updated in local `paraglide dev` (`paraglide_resolve`)
  6. `paraglide_grade` — record the SHA-bound Fractal grade sheet from a fresh blind second-model session
- **Single-case MCP scoping for unattended workers:** When `paraglide pull` spawns a worker (Antigravity `agy`, `codex`, `claude`, or Mothership) inside Airlock, it hands that worker an MCP handle scoped strictly to `(case_id, lease_epoch)` so an untrusted ticket cannot list or mutate other cases. Interactive sessions (`paraglide mcp` on a developer machine) expose the full 5-tool set for hands-on triage.
- **Triage & Bug-vs-Feature Routing (Step 1 of every worker turn, inside Airlock):**
  1. **Diagnose ambiguity first:** Before editing code, inspect the screenshot, targets, codebase, and `.fractal/PROJECT.md`. If critical repro details are missing, call `paraglide_ask` and release the lease.
  2. **Classify via GitHub labels (no new subsystem):**
     - `kind:bug` / `kind:polish` (clear bug or small wholeness fix): implement immediately → `$0` checks + blind Fractal grade sheet → Draft PR for human sign-off.
     - `kind:feature` / larger scope or `IS NOT` boundary question: label `paraglide:backlog`, post a concise Fractal fit note on the GitHub issue, and pause cleanly—flipping to `paraglide:go` wakes the Studio whenever a human wants it built.
- Every runner event (`Heartbeat`, `Ask`, `Proposed { branch, head_sha }`, `Graded { head_sha, sheet_md, blockers }`, `Stopped { reason, diagnosis_md }`) carries `lease_epoch`; every Hub response returns `{ continue }` or `{ stop, reason }` so cancellation needs no inbound channel.
- **The runner NEVER holds GitHub API credentials and NEVER opens PRs:**
  - Inside Airlock, the coding/diagnostic agent has zero Git credentials.
  - Outside the sandbox, the thin git wrapper pushes **only** to deterministic branch `paraglide/<case_id>` using a **conditional expected-SHA push** (zero unconditional force-pushes—if a human pushed first, Git itself atomically rejects the push!).
  - **The Hub** verifies `lease_epoch` is still current, checks live GitHub issue/PR state (not closed, not `paraglide:hold`, no human commits), and opens/updates the single **Draft PR** for `paraglide/<case_id>`.

---

## 6. Security, Privacy & Authorization Walls

1. **Zero-LLM Hub (Lethal Trifecta Broken by Construction):**
   - The Hub holds GitHub credentials and private blobs, so **the Hub never invokes an LLM**.
   - Deterministic `$0` checks (exact QA fingerprint match, version-age hint) run in the Hub. Any LLM diagnostic triage or coding runs inside Airlock as an ordinary worker turn receiving **only that case's data** and zero GitHub API tokens.
2. **Host-Appropriate Authentication (Web vs. Desktop):**
   - **Web hosts (Omono):** Host backend (Nebari) signs short-lived reporter tokens server-side with a registered per-host key.
   - **Desktop hosts (Mothership):** Never ship a shared signing key in `mothershipd`! Each desktop install enrolls a **per-install Ed25519 keypair** with Hub-assigned repo allowlist and role (`Team | BetaTester`).
   - **QA & Runners:** Separate dedicated tokens. `ReporterSource` (`Human | E2eQa`) and `role` are derived strictly from the authenticated token—never trusted from the request JSON.
   - **Namespaced principals & live revocation:** Every identity is `(issuer, host_id, subject)`. Object-level authorization binds reads, replies, blobs, and deletion strictly to the owning `Submission`'s principal, checking live Hub grant state on every request/poll so revocation is immediate.
3. **Capture-Wide Privacy & Irreversible Solid-Fill Redaction:**
   - `privacy()` runs at **capture time** and again at **send time** (and on offline flush); any thrown error fails closed to `Strict`.
   - In `Strict` mode (`LocalOnly` folders, Omono private drafts), the overlay strips automatic context, screenshots, `TargetHit.label`, `selector`, `breadcrumbs[]`, `textPreview`, `route`, and `recent_errors[]` **before serialization** (leaving only user-authored text + geometry/opaque source IDs if explicitly enabled).
   - **Scope-segregated diagnostic ring buffer:** Whenever `privacy()` transitions or host scope changes, the in-memory 30s error ring buffer is immediately cleared so a `LocalOnly` error can never leak into a later `Standard` report.
   - **Solid-fill redaction (never reversible blur):** Painted as opaque black/ink boxes onto a **common sanitized base image** *before* generating any annotated, clean, or split multi-pin crops—and drops `textPreview` from any target element overlapping a redaction rect.
   - **Consent covers exact bytes:** The Consent Preview renders the frozen outgoing payload per destination, hashes it (`payload_sha256`), and sends that exact hash.
4. **Public Repo & GitHub Command Hardening:**
   - **Private authenticated Hub links on ALL repos** (never inline signed image URLs that GitHub's image proxy caches) so `DELETE /v1/blobs/{id}` genuinely erases screenshots.
   - **Verified write-permission gate:** Hub honors `/reporter <text>`, `/route owner/repo`, `paraglide:hold`, issue close, and PR reviews **only** from GitHub users with verified repo write access. Bot comments and public strangers stay inert `Internal`.
   - **No silent visibility widening:** Refuse `/route` from a `Private` destination to a `Public` repo (reporter never consented to public disclosure).
   - **Markdown sanitization:** Neutralize `@mentions`, `Closes #N`, remote tracking images, and HTML comments in reporter text before posting to GitHub.
   - **Anti-exfiltration on `Ask`:** Agent questions are short plain text with zero links; auto-delivered for `Team` reporters, maintainer-approved before crossing to external `BetaTester`s.
   - **CI secret isolation:** Repo CI secrets live in branch-restricted environments that exclude `paraglide/*`.

---

## 7. Host Integration DX (10 Lines, Zero React, Zero Forked Vite Plugin)

```ts
import { mountParaglide } from '@fourthplaces/paraglide';

const unmount = mountParaglide({
  hub: 'https://feedback.fourthplaces.dev',
  app: 'omono-workbench',
  repo: 'fourthplaces/omono',
  build: { commit: __COMMIT_SHA__ },
  position: 'bottom-right',
  hotkey: 'Mod+Shift+.',
  getToken: () => api.mintFeedbackToken(),
  privacy: () => (isPrivateOrLocalOnly() ? 'strict' : 'standard'),
  context: () => ({ route: routePattern() }),
  capture: isTauri ? tauriNativeWindowCapture : undefined,
});
```

- **Zero framework lock-in:** Lazy-loaded closed Shadow DOM (`:host { all: initial }`); `mountParaglide` never throws into the host.
- **Dotwork reuse:** Consumes `@dotwork/stage-protocol` (`LiveHitTarget`) + a pure side-effect-free inspection subpath from `dotwork` (extracting `domTarget.ts` cleanly away from `live-bar/src/entry.ts`'s auto-mount side effect). Optional source-location stamping uses existing `@dotwork/vite` (`data-dw-src`) and Paperclip (`data-pc-id`)—never required.
- **Multi-pin batching:** Client-side convenience—3 split pins on one frozen canvas emit 3 `PUT /v1/submissions/{id}` calls sharing `session_id` and the same solid-redacted base image.
- **Automated E2E QA:** `paraglide submit report.json` or `submitQaFinding(...)` hits the exact same `PUT /v1/submissions/{id}` contract with a QA token and required `fingerprint`.

---

## 8. Mandatory M0 Acceptance Scenarios (Verified Before Shipping v0.1)

Every scenario below has one sole owner, an explicit recovery path, and becomes a deterministic automated test in `crates/paraglide`:

1. **Multi-reporter dedup & withdrawal:** Alice, Bob, and E2E QA share one `CanonicalCase`; Alice withdraws and deletes her blob; Bob answers a private question and receives resolution without ever seeing Alice's evidence.
2. **Crash mid-GitHub-create:** Hub calls `POST /issues` (creating `#412`) and crashes before recording it; restart reconciles via hidden `paraglide:case=<id>` marker without creating `#413`.
3. **Stale lease publication fence:** Worker A's lease expires, Worker B claims epoch `N+1`, Worker A returns and attempts `Proposed` → Hub rejects stale epoch `N`.
4. **Human override racing publication:** Maintainer pushes a commit or closes `#412` while Worker A is pushing → conditional expected-SHA push fails atomically and/or Hub refuses to open Draft PR.
5. **Stale Fractal grade invalidation:** Passing grade recorded at commit `A`; maintainer pushes commit `B` → readiness clears until commit `B` is checked and re-graded.
6. **Cross-scope error ring buffer:** Private error occurs inside `LocalOnly` folder; user navigates to `Standard` view and submits → buffer cleared on scope transition, zero private error leaked.
7. **Multi-pin shared redaction:** Three split tickets share one screenshot with a solid-fill redaction box → redacted pixels and underlying element `textPreview` are absent from *all* three crops and clean/annotated derivatives.
8. **Offline replay after revocation:** Offline draft flushes after reporter's token/grant was revoked or `DELETE` tombstone was recorded → rejected / dropped cleanly without creating an issue.
9. **Private → public reroute refusal:** Maintainer runs `/route fourthplaces/mothership` on a private-consent submission → refused cleanly because destination visibility widens.
10. **Per-reporter honest `Shipped`:** Fix merges and deploys to Omono staging while Omono prod and an older Mothership desktop binary lag → staging reporter sees *Shipped*, prod sees *Merged*, older desktop sees *Available in newer build*.

---

## 9. Vertical-Slice Build Order

1. **M1 — Transparent Local Loop (`paraglide dev` + `paraglide mcp` + Pure Domain & 10 Acceptance Tests):**
   - Build `crates/paraglide` (`domain.rs` pure zero-I/O `Submission`/`CanonicalCase`/privacy/allowlisted projection + `hub.rs` SQLite WAL + embedded `honeycomb-store-sqlite` + private blobs + loopback `paraglide dev` + 6-tool `paraglide mcp` with `paraglide_wait`).
   - Prove all 10 crash/race/privacy acceptance scenarios deterministically in `cargo test`.
2. **M2 — Overlay Compiled From `pc/paraglide.pc` + Instant Local Vibe-Coding & HMR:**
   - Expose pure side-effect-free `domTarget` subpath from Dotwork (`PRQ-1`); build `packages/overlay` from our verified `.pc` designs (`dotwork pc-dom`); test live local pointing/doodling/solid-redact → `paraglide mcp` → instant Vite/Tauri HMR on Omono & Mothership!
   - Once proven live, retire Dotwork's ~4,500-line Live Bar + Virtual Draft-Take HMR overlay cleanly.
3. **M3 — Shared Hub, GitHub Adapter, Mac Studio Pull & Fractal Grading:**
   - Add `github.rs` (ETag reconcile, crash-safe outbox markers, verified write-permission commands, Hub-opened Draft PRs) + `pull.rs` (`paraglide pull --concurrency N --exec`) + SHA-bound Fractal grade sheet + per-install Ed25519 desktop auth.
4. **M4 — Staging/Prod Embeds, Per-Reporter `Shipped` & E2E QA Intake:**
   - Wire production/staging host token signers (Omono Nebari + Mothership desktop), enable `build_commit` ancestry `Shipped` detection, and connect Playwright/Sputnik `submitQaFinding`.
