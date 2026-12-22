# Project Charter — Paraglide

> Canonical Height-1 entry point for `fourthplaces/paraglide`. **One authoritative home per fact:** link to `docs/design-homework.md`, `docs/architecture.md`, and `.fractal/FLOOR.md` rather than duplicating them.

## 1. Problem, Edge & Bounds (IS / IS NOT)
- **What Paraglide IS:** One append-only feedback log with a zero-React Shadow-DOM visual overlay (`packages/overlay`) on one side, GitHub on the other, and a Honeycomb-coordinated pull queue (`crates/paraglide`: `dev | serve | pull | mcp | submit`) in the middle—preserving the exact relationship between a visual observation, its reporter, the engineering work it motivates, and verified resolution back in the reporter's actual build (plus instant transparent `localhost` vibe-coding riding host Vite/Tauri HMR).
- **The Edge (where we win):**
  - **Source-aware visual pointing anywhere:** Reuses Dotwork's `LiveHitTarget` inspection (`data-pc-id`, `data-dw-src`, DOM, canvas `__dotworkHitTest`) inside a 10-line zero-React Shadow-DOM drop-in that works identically across React (Omono), Zero-React Direct DOM / Tauri (Mothership), and plain web apps.
  - **Zero-duplication composition:** Embeds **Honeycomb** atomically for coordination, delegates execution to **Mothership + Airlock**, reuses **Dotwork** for targeting/UI authoring, and attaches SHA-bound **Fractal** grade sheets to Hub-opened Draft PRs.
  - **Fail-closed privacy & single-writer honesty:** Capture-time `Strict` enforcement, irreversible solid-fill redaction, private authenticated blob links on all repos, zero-LLM Hub (zero prompt-injection surface next to GitHub creds), separate `Submission` vs. `CanonicalCase` identities, and per-reporter `Shipped` detection.
- **What Paraglide IS NOT:**
  - Not a coordination engine (embeds `fourthplaces/honeycomb`).
  - Not a coding-agent runtime, worktree manager, or OS sandbox (delegates via `paraglide pull --exec` to `fourthplaces/mothership` + `fourthplaces/airlock`).
  - Not a Vite JSX-stamping framework (reuses `@dotwork/vite` and `@dotwork/stage-protocol`).
  - Not an autonomous merge-to-production bot (Hub opens Draft PRs only; humans always merge).
  - Not a public community forum, upvoting portal, CRM, or general live team chat.
- **Lifecycle stance:** `greenfield` *(M0 11/10 architecture locked after blind cross-model review; moving into Dotwork `.pc` UI design & M1 vertical slice)*.
- **Horizon goals (`HORIZON` — leave room in the bones, do NOT build early):** Voice-to-Bug dictation (`UC-H1`), short 5–15s micro-repro clips (`UC-H2`), PR preview deep-links (`UC-H3`), and native SwiftUI/Compose overlays (`UC-H4`).

## 2. Key Domain Nouns
- **`Submission` (many):** A reporter's private relationship—principal `(issuer, host_id, subject)`, `Capture` evidence, `ConsentReceipt` hash, private thread, and independent withdrawal/redaction.
- **`CanonicalCase` (one):** The engineering work item—scoped fingerprint, rebindable target repo (no visibility widening), embedded Honeycomb thread, GitHub issue/PR refs, and SHA-bound `GradePacket`.
- **`Capture`:** Visual + structural evidence (`LiveHitTarget[]`, vector marks, solid-fill redactions baked into a common sanitized image, user-approved redacted context).
- **`GradePacket`:** Current-`head_sha` sign-off bundle (checks + non-optional blind Fractal grade sheet) gating Draft PR readiness.

## 3. Organ Map (2 Strict Surfaces)
1. **`crates/paraglide`** *(one Rust crate & binary: `dev | serve | pull | mcp | submit`)* — Pure zero-I/O `domain.rs` (`Submission`, `CanonicalCase`, privacy policy, allowlisted reporter projection), `hub.rs` (SQLite WAL + embedded `honeycomb-store-sqlite` + private blobs + auth + transparent loopback `dev`), `mcp.rs` (6-tool MCP server with `paraglide_wait`), `github.rs` (ETag reconcile + Hub-opened Draft PRs), and stateless `pull.rs` (`--exec`).
2. **`packages/overlay`** *(zero-React TypeScript: `@fourthplaces/paraglide`)* — Shadow-DOM `<paraglide-channel>` compiled from Paperclip (`pc/*.pc`) + Dotwork target inspection + high-DPI doodle/solid-redact + offline outbox + E2E QA SDK.

## 4. Authoritative Pointers (Zero Duplication)
- **Living Use Cases:** `.fractal/USE-CASES.md`
- **Living Floor & Rulings:** `.fractal/FLOOR.md`
- **Problem-First Homework:** `docs/design-homework.md`
- **11/10 Minimal Architecture:** `docs/architecture.md`
- **Engineering Rules:** `AGENTS.md`
