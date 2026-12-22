# Executable Contracts — Paraglide

> Visible, runnable determinism anchor outside `.fractal/`. Status is a runnable command, never a stale sentence.

## 1. External Boundaries & Wire / Storage Formats
| Contract | File | What It Locks | Verify Command |
|---|---|---|---|
| Pure zero-I/O domain & consent v2 | `crates/paraglide/src/domain.rs`, `packages/overlay/src/consent.js` | `#![forbid(unsafe_code)]`, injected timestamps, zero host/HTTP/SQL/LLM coupling, allowlisted reporter projection, label + text_preview solid-fill redaction | `cargo test --workspace && npm test` |
| Shared cross-language consent vectors | `contracts/consent-vectors.v1.json` | Byte-identical Rust & JS SHA-256 consent digests across all wire fields, emoji, strict mode, and clamped `[0,1]` coordinates | `cargo test --workspace --test acceptance p1_5_shared_consent_vectors_and_label_redaction && node --test packages/overlay/test/consent-parity.test.mjs` |
| Paperclip UI surfaces (single source of truth) | `pc/{tokens,surfaces,paraglide,runtime,host,workspace,board}.pc` | Zero hand CSS/HTML, `100%` token adoption, `0` errors / `0` warnings before `pc-dom` compilation | `for f in pc/*.pc; do dotwork verify "$f" --json; done` |
| Overlay statechart & Direct-DOM mount | `machines/overlay.machine`, `mounts/overlay.pcm` | One-shot feedback lifecycle, scoped 3s confirmation timer, idempotent `draftSeq` retry, visible send errors, zero-`any` closed-world pure contract | `machine check --dir packages/overlay/src/machine machines/overlay.machine && npm test` |
| Closed-mode architecture, taint & zero-LLM policy | `paraglide.rail`, `hosts/paraglide.schema.json`, `policy/build.manifest.v1.json` | `no_dep(service, app)`, `no_reach(service, model)`, `no_lethal_trifecta`, `secret_never_mounted`, `.pcm` binding evidence & output provenance | `rail check paraglide.rail --host-schema hosts/paraglide.schema.json --workspace . --ui manifests/runtime.ui.manifest.v1.json --ui manifests/paraglide.ui.manifest.v1.json --ui manifests/surfaces.ui.manifest.v1.json --machine manifests/overlay.machine.manifest.v1.json --binding packages/overlay/src/mounts/OverlayRoot.dom.binding.evidence.v1.json --require-binding-evidence --expected-pcm mounts/overlay.pcm --require-output-provenance` |

## 2. Golden Test Vectors & Boundary Suites
| Suite | File | Scope | Verify Command |
|---|---|---|---|
| Rust + Honeycomb acceptance & P1 suite | `crates/paraglide/tests/acceptance.rs` | 14 deterministic tests: Honeycomb coordination, mid-run withdrawal, opaque Q/A scrub, epoch-fenced retries, consent v2 parity, outbox isolation, lease expiry, grade fencing, HTTP/MCP auth | `cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings` |
| Overlay statechart, consent & Vite plugin suite | `packages/overlay/test/` | 500-step Tinker Tank chaos fuzzer, idempotent retry, visible errors, JS/Rust consent parity, surrogate-safe truncation, Vite `ENOENT` safety | `npm test` |

## 3. Visual References & Eval Bars
- **Visual references:** `pc/paraglide.pc`, `pc/board.pc`, `pc/host.pc`, `pc/surfaces.pc`, `pc/workspace.pc`, `pc/runtime.pc`
- **Model / taste eval set:** `N/A` (Hub is strictly zero-LLM)
