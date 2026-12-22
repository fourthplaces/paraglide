# Living Floor & Rulings — Paraglide

> Single authoritative home for settled cross-organ truth in `fourthplaces/paraglide`. Separate **`PROPOSED`**, **`SETTLED`**, **`VERIFIED`**, and **`RETIRED`**. **Status is a command, not a sentence.**

## Current Baseline
- **Milestone:** `M1.1 — Hardened Local Metal Slice (Rust + Honeycomb + Paperclip + Tinker Tank + Air Rail)`
- **Conservative Grade:** `UNVERIFIED` *(awaiting fresh blind re-grade after M1.1 P1-1..P1-10 hardening; prior M1 `32f139b` graded `5.5 / 11` across blind Claude `5.5` + Codex `5.5`)*
- **Verify commands:**
  - `cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings`
  - `npm test`
  - `machine check --dir packages/overlay/src/machine machines/overlay.machine`
  - `for f in pc/*.pc; do dotwork verify "$f" --json; done`
  - `rail check paraglide.rail --host-schema hosts/paraglide.schema.json --workspace . --ui manifests/runtime.ui.manifest.v1.json --ui manifests/paraglide.ui.manifest.v1.json --ui manifests/surfaces.ui.manifest.v1.json --machine manifests/overlay.machine.manifest.v1.json --binding packages/overlay/src/mounts/OverlayRoot.dom.binding.evidence.v1.json --require-binding-evidence --expected-pcm mounts/overlay.pcm --require-output-provenance`

## 1. Settled Rulings & Chesterton's Fences
| Date | Ruling or Fence | Why (What Breaks If Undone) | State |
|---|---|---|---|
| `2026-12-22` | **Two surfaces only (`crates/paraglide` + `packages/overlay`); zero duplication of Honeycomb, Mothership, Airlock, or Dotwork** | Rebuilding leases, worktrees, or JSX stampers creates split-brain engines and double maintenance (`B1`–`B3`). | `VERIFIED` |
| `2026-12-22` | **Embed `honeycomb-core` + `honeycomb-store-sqlite` inside the Hub's atomic SQLite transaction; Honeycomb is sole owner of live turn/request state & opaque Q/A refs** | Prevents split-brain lease/waiting drift on mid-run withdrawal (`P1-1`), leaks of withdrawn prose (`P1-2`), and cross-record outbox acks (`P1-9`). | `VERIFIED` |
| `2026-12-22` | **Zero-LLM Hub + Hub-opened Draft PRs + zero GitHub API creds in runner** | Breaks the Lethal Trifecta; mechanically enforced by `paraglide.rail` (`no_reach(service, model)`). | `VERIFIED` |
| `2026-12-22` | **Separate `Submission` (many) from `CanonicalCase` (one)** | Allows independent withdrawal, private evidence isolation, and safe deduplication across multiple reporters (`B4`). | `VERIFIED` |
| `2026-12-22` | **Paperclip `.pc` files are the sole visual UI source of truth (zero hand CSS/HTML); Tinker Tank `.machine` owns overlay lifecycle; Air Rail `.rail`/`.pcm` locks walls & mounts** | Eliminates design-to-code drift, timer/retry races (`P1-4`), and unmounted UI error paths (`P1-7`). | `VERIFIED` |
| `2026-12-22` | **One-shot feedback UX (`Feedback` → tap element → write comment → `Send` → exits feedback mode immediately with brief confirmation)** | Keeps users from getting trapped in a sticky feedback mode when returning to their app. | `VERIFIED` |
| `2026-12-22` | **Capture-time `Strict` across all text/target/buffer fields + solid-fill redaction (label + text_preview) + cross-language consent v2 fixture** | Guarantees byte-identical Rust/JS consent hashes (`P1-5`) and prevents redacted labels or query tokens from leaking. | `VERIFIED` |
| `2026-12-22` | **Bounded local auto-dispatcher with epoch-fenced `record_attempt_failed`, job file retirement, and separate dev reporter/runner tokens** | Prevents hung agents, clobbered `NeedsReporterReply`, lingering job files, and browser access to runner routes (`P1-2`, `P1-3`). | `VERIFIED` |
| `2026-12-22` | **SHA-bound + monotonic `GradePacket` & live TTL lease verification** | Prevents expired attempts before reap and delayed stale grades from overwriting newer state (`P1-10`). | `VERIFIED` |
| `2026-12-22` | **Web hosts sign server-side; desktop installs enroll per-install Ed25519 keys (`paraglide serve` fails closed until M3)** | `mothershipd` runs on user hardware and cannot safely hold a shared HMAC signing key (`B7`). | `SETTLED` |
| `2026-12-22` | **Verified GitHub write permission for `/reporter`, `/route`, and PR reviews; refuse private → public reroute** | Prevents public strangers from messaging beta testers, waking paid runs, or widening consent (`B9`). | `SETTLED` |

## 2. Retired Terms (Banned in New Live Docs)
- `crates/paraglide-core` / `crates/paraglide-hub` / `crates/paraglide-runner` *(collapsed into single `crates/paraglide` crate)*
- `packages/vite` / `data-pg-src` *(retired — reuse `@dotwork/vite` and `data-dw-src` / `data-pc-id`)*
- `Blur redaction` *(retired — replaced by irreversible solid-fill redaction)*
- `In-Hub Diagnostic LLM` *(retired — Hub never calls a model)*
- `Sticky TapToReport feedback mode` *(retired — replaced by one-shot feedback flow exiting immediately on Send/Cancel)*

## 3. Known Cracks & Next-Milestone Prerequisites
| ID | Severity | Location | Description | State |
|---|---|---|---|---|
| `PRQ-1` | `P1` | `fourthplaces/dotwork/libs/live-bar/src/index.ts` | Expose pure side-effect-free `domTarget` subpath in Dotwork before M2 host embeds. | `OPEN` |
| `PRQ-2` | `P2` | `crates/paraglide/Cargo.toml`, `packages/overlay/package.json` | Pin local `../../../` sibling paths (`honeycomb`, `@dotwork/pc-dom`, `@fourthplaces/machine-runtime`) to git revs/packages before external CI builds. | `OPEN` |
| `M2-1` | `M2` | `packages/overlay/` | Build shared sanitized screenshot + burned-in pixel redaction + 3 crops + two-way reply drawer + Consent Preview + E2E QA SDK (`submitQaFinding`). | `PLANNED` |
| `M3-1` | `M3` | `crates/paraglide/src/` | Implement `github.rs` (ETag poll, issue/Draft PR creation), `pull.rs` (`--concurrency N --exec`), and signed web/Ed25519 desktop auth for `paraglide serve`. | `PLANNED` |

## 4. Milestone History
| Milestone | Commit | Conservative Grade | Key Movement |
|---|---|---|---|
| `M0 — Initial Draft` | *(working tree)* | `6.0 / 11` *(Claude `6.0`, Codex `6.5`)* | Blind review caught sibling duplication (`B1`–`B3`) and 6 data/security cracks (`B4`–`B9`). |
| `M0.1 — 11/10 Architecture` | `ecf1379` | `UNVERIFIED` | Collapsed to 2 surfaces, embedded Honeycomb, split `Submission`/`CanonicalCase`, zero-LLM Hub. |
| `M1 — Local Metal Slice` | `32f139b` | `5.5 / 11` *(Claude `5.5`, Codex `5.5`)* | Hardened Rust+Honeycomb core + pure Paperclip/TinkerTank/AirRail overlay + live HMR demo; blind audit surfaced 10 surgical P1 lifecycle/withdrawal/dispatcher/retry bugs. |
| `M1.1 — Hardened Clean Lock` | *(pending)* | `UNVERIFIED` | Closed all 10 P1 blockers with executable regression tests, shared JS↔Rust consent v2 vectors, and aligned Air Rail + Floor docs. |
