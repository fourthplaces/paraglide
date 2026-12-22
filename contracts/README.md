# Executable Contracts — Paraglide

> Visible, runnable determinism anchor outside `.fractal/`. Status is a runnable command, never a stale sentence.

## 1. External Boundaries & Wire / Storage Formats
| Contract | File | What It Locks | Verify Command |
|---|---|---|---|
| Pure zero-I/O domain (`Submission`, `CanonicalCase`, reporter allowlist) | `crates/paraglide/src/domain.rs` | `#![forbid(unsafe_code)]`, injected timestamps, zero host/HTTP/SQL/LLM coupling, explicit reporter projection allowlist | `cargo test --workspace` |
| Dotwork visual surfaces & Direct-DOM contract | `pc/paraglide.pc`, `pc/board.pc`, `pc/tokens.pc` | Verified `.pc` design surfaces before `@dotwork/pc-dom` compilation | `dotwork verify pc/paraglide.pc --json` |
| Coordination & execution seams | `AGENTS.md` | Embedded `fourthplaces/honeycomb` coordination, `paraglide pull --exec` delegation, `dotwork` targeting (`data-pc-id` / `data-dw-src`) | `cargo clippy --workspace --all-targets -- -D warnings` |

## 2. Golden Test Vectors & Boundary Examples
| Suite | File | Scope | Verify Command |
|---|---|---|---|
| Workspace test & clippy suite | `crates/` | Domain invariants, capture-time privacy redaction, verified actor authority | `cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings` |

## 3. Visual References, Simulators & Eval Bars
- **Visual references:** `pc/paraglide.pc`, `pc/board.pc`, `pc/host.pc`, `pc/surfaces.pc`, `pc/workspace.pc`
- **Fault / chaos simulator:** `N/A`
- **Model / taste eval set:** `N/A` (Hub is 100% zero-LLM)
