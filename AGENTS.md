# Paraglide Engineering Rules (`AGENTS.md`)

- **Project charter, use cases & Floor:** `.fractal/PROJECT.md`, `.fractal/USE-CASES.md`, `.fractal/FLOOR.md`
- **Executable contracts:** `contracts/README.md`
- **Design foundation:** `docs/design-homework.md` (zero-solutioning requirements) and `docs/architecture.md` (11/10 two-surface architecture)

## Hard Architectural Walls

1. **Zero duplication of sibling organs.**
   - Coordination (`TurnLease`, `Request`, `Action`, `RevokeAuthority`, `ready_at`, outbox) comes strictly from embedded `fourthplaces/honeycomb`.
   - Execution (worktrees, Airlock containment, `claude`/`codex`/`agy`) delegates via `paraglide pull --exec` to `fourthplaces/mothership` or CI.
   - Element targeting & JSX stamping reuse `fourthplaces/dotwork` (`LiveHitTarget`, `data-pc-id`, `data-dw-src`); never invent `data-pg-src` or fork a Vite plugin.
2. **Pure zero-I/O domain (`crates/paraglide/src/domain.rs`).**
   - `#![forbid(unsafe_code)]`, injected timestamps, zero host product names, zero UI frameworks, zero HTTP/SQL/GitHub/LLM calls.
   - Separate `Submission` (many) from `CanonicalCase` (one); build reporter views strictly from an explicit allowlist.
3. **Zero-LLM Hub & zero GitHub API creds in runner.**
   - `paraglide serve` never invokes an LLM.
   - Runners push conditionally (`--force-with-lease` / expected-SHA only) to `paraglide/<case_id>`; only the Hub opens Draft PRs after verifying lease epoch and live GitHub state.
4. **Capture-time fail-closed privacy & solid-fill redaction.**
   - `packages/overlay` runs in Shadow DOM (`:host { all: initial }`, zero React), enforces `Strict` before serialization across all text/target/buffer fields, clears error buffers on scope change, burns solid-fill redactions into a shared base image before generating crops, and uses authenticated Hub links on all repos.
5. **Verified authority on every actor.**
   - Web hosts sign server-side; desktop installs enroll per-install Ed25519 keys; principals are `(issuer, host_id, subject)`; `source` comes strictly from the token; GitHub `/reporter`, `/route`, and PR reviews require verified write permission; private → public reroutes are refused.
6. **UI designs authored in Dotwork (`.pc`).**
   - All visual surfaces live under `pc/` and verify clean via `dotwork verify` before compiling to zero-React Direct DOM (`@dotwork/pc-dom`).

## Verification Commands

```bash
for f in pc/*.pc; do dotwork verify "$f" --json; done
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
npm test
machine check --dir packages/overlay/src/machine machines/overlay.machine
rail check paraglide.rail --host-schema hosts/paraglide.schema.json --workspace . \
  --ui manifests/runtime.ui.manifest.v1.json --ui manifests/paraglide.ui.manifest.v1.json --ui manifests/surfaces.ui.manifest.v1.json \
  --machine manifests/overlay.machine.manifest.v1.json \
  --binding packages/overlay/src/mounts/OverlayRoot.dom.binding.evidence.v1.json \
  --require-binding-evidence --expected-pcm mounts/overlay.pcm --require-output-provenance
```
