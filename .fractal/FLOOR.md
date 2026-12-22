# Living Floor & Rulings — Paraglide

> Single authoritative home for settled cross-organ truth in `fourthplaces/paraglide`. Separate **`PROPOSED`**, **`SETTLED`**, **`VERIFIED`**, and **`RETIRED`**. **Status is a command, not a sentence.**

## Current Baseline
- **Milestone:** `M0.1 — 11/10 Architecture Locked (Post Blind Cross-Model Review)`
- **Conservative Grade:** `UNVERIFIED` *(pre-code; M0 v0 draft graded `6.0 / 11` across blind Claude `6.0` + Codex `6.5` + Separate-Room Clean-Room; all 9 blockers resolved in `docs/architecture.md`)*
- **Verify commands:** *(to be pinned on M1 scaffold: `cargo test --workspace`, `cargo clippy --workspace --all-targets -- -D warnings`, `dotwork verify`)*

## 1. Settled Rulings & Chesterton's Fences
| Date | Ruling or Fence | Why (What Breaks If Undone) | State |
|---|---|---|---|
| `2026-12-22` | **Two surfaces only (`crates/paraglide` + `packages/overlay`); zero duplication of Honeycomb, Mothership, Airlock, or Dotwork** | Rebuilding leases, worktrees, or JSX stampers creates split-brain engines and double maintenance (`B1`–`B3`). | `SETTLED` |
| `2026-12-22` | **Embed `honeycomb-core` + `honeycomb-store-sqlite` inside the Hub's atomic SQLite transaction** | Verified in `honeycomb-store-sqlite/src/lib.rs:3-7`: gives one atomic commit for domain tables + coordination outbox. | `SETTLED` |
| `2026-12-22` | **Zero-LLM Hub + Hub-opened Draft PRs + zero GitHub API creds in runner** | Breaks the Lethal Trifecta: Hub holds GitHub creds & private blobs with zero prompt-injection surface; runner pushes conditionally to `paraglide/<case_id>` only. | `SETTLED` |
| `2026-12-22` | **Separate `Submission` (many) from `CanonicalCase` (one)** | Allows independent withdrawal, private evidence isolation, and safe deduplication across multiple reporters (`B4`). | `SETTLED` |
| `2026-12-22` | **Single writer per fact; GitHub observed via conditional ETag polling + crash-safe outbox markers** | Eliminates bidirectional sync split-brain and duplicate issue creation on crash (`B5`). | `SETTLED` |
| `2026-12-22` | **Web hosts sign server-side; desktop installs enroll per-install Ed25519 keys; principals `(issuer, host_id, subject)`** | `mothershipd` runs on user hardware and cannot safely hold a shared HMAC signing key (`B7`). | `SETTLED` |
| `2026-12-22` | **Capture-time `Strict` across all text/target/buffer fields + solid-fill redaction + private Hub blob links on ALL repos** | Blur is reversible, GitHub image proxy caches inline URLs, and labels/buffers leak private names (`B8`). | `SETTLED` |
| `2026-12-22` | **Verified GitHub write permission for `/reporter`, `/route`, and PR reviews; refuse private → public reroute** | Prevents public strangers from messaging beta testers, waking paid runs, or widening consent (`B9`). | `SETTLED` |
| `2026-12-22` | **SHA-bound non-optional Fractal `GradePacket` + per-reporter `Shipped` from build commit ancestry** | Prevents stale grades from clearing new commits and stops lying "Shipped" to users on older builds (`B6`). | `SETTLED` |
| `2026-12-22` | **Transparent local `paraglide dev` + 6-tool `paraglide mcp` (`paraglide_wait`), riding host Vite/Tauri HMR** | Zero extra terminal or GitHub tokens for local vibe-coding; zero duplicate bundler; replaces Dotwork's virtual Draft-Take Live Bar cleanly after M2. | `SETTLED` |
| `2026-12-22` | **Triage bugs/polish straight to Draft PR (`kind:bug`/`kind:polish`); park large features behind `paraglide:backlog` → `paraglide:go`** | Zero triage drag on real bugs while preventing blind 1,500-line speculative feature PRs. | `SETTLED` |

## 2. Retired Terms (Banned in New Live Docs)
- `crates/paraglide-core` / `crates/paraglide-hub` / `crates/paraglide-runner` *(collapsed into single `crates/paraglide` crate + Honeycomb embedding + `paraglide pull --exec`)*
- `packages/vite` / `data-pg-src` *(retired — reuse `@dotwork/vite` and `data-dw-src` / `data-pc-id`)*
- `Blur redaction` *(retired — replaced by irreversible solid-fill redaction)*
- `In-Hub Diagnostic LLM` *(retired — Hub never calls a model)*

## 3. Known Cracks & Prerequisites
| ID | Severity | Location | Description | State |
|---|---|---|---|---|
| `PRQ-1` | `P1` | `fourthplaces/dotwork/libs/live-bar/src/index.ts` | Importing `@dotwork/live-bar` executes `entry.ts:50-56` auto-mount side effect; expose a pure side-effect-free `domTarget` subpath in Dotwork before M2. | `OPEN` |

## 4. Milestone History
| Milestone | Commit | Conservative Grade | Key Movement |
|---|---|---|---|
| `M0 — Initial Draft` | *(working tree)* | `6.0 / 11` *(Claude `6.0`, Codex `6.5`)* | Blind cross-model review caught sibling duplication (`B1`–`B3`) and 6 data/security cracks (`B4`–`B9`). |
| `M0.1 — 11/10 Architecture` | *(working tree)* | `UNVERIFIED` | Collapsed to 2 surfaces, embedded Honeycomb, split `Submission`/`CanonicalCase`, zero-LLM Hub, solid-fill redaction, per-install desktop auth, 10 acceptance scenarios. |
