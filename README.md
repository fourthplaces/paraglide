# Paraglide

**A framework-free visual feedback channel and ticket-to-graded-PR flywheel for any UI (and any E2E QA agent).**

Tap a floating corner button (or hit `⌘⇧.`) inside **Omono**, **Mothership**, or any web/desktop app → highlight live elements, doodle, solid-fill redact private regions, and comment → file a structured GitHub ticket → wake a pull-based **Mac Studio** runner that fixes, verifies, attaches a SHA-bound **Fractal grade sheet**, and lets the Hub open a **Draft PR** ready for calm human sign-off—while keeping each reporter honestly updated through actual availability in their build.

---

## Architecture in One Breath (2 Surfaces, Zero Duplication)

1. **`crates/paraglide`** (`paraglide dev | serve | pull | mcp | submit`):
   - Pure zero-I/O `Submission` ↔ `CanonicalCase` domain + allowlisted reporter projections.
   - Zero-LLM SQLite WAL Hub embedding **`fourthplaces/honeycomb`** atomically, private authenticated screenshot blobs, conditional ETag GitHub sync, Hub-opened Draft PRs, and transparent loopback `paraglide dev` riding host Vite/Tauri HMR.
   - 6-tool MCP server (`paraglide mcp` with `paraglide_wait`) + stateless outbound poller (`paraglide pull --concurrency N --exec "<mothership/CI command>"`)—zero inbound ports, zero GitHub API credentials inside coding sandboxes.
2. **`packages/overlay`** (`@fourthplaces/paraglide`):
   - Zero-React Shadow-DOM Web Component (`<paraglide-channel>`) compiled from Paperclip (`pc/`), reusing **`fourthplaces/dotwork`**'s `LiveHitTarget` inspection (`data-pc-id`, `data-dw-src`, DOM, canvas `__dotworkHitTest`).
   - Capture-time `Strict` privacy, irreversible solid-fill redaction, multi-pin combine/split, Consent Preview, offline outbox, calm two-way drawer, and `submitQaFinding` E2E SDK.

---

## 10-Line Host Integration (Target DX)

```ts
import { mountParaglide } from '@fourthplaces/paraglide';

mountParaglide({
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

---

## Docs & Charter

- [`.fractal/PROJECT.md`](.fractal/PROJECT.md) — Charter, IS / IS NOT bounds, 2-surface organ map
- [`.fractal/USE-CASES.md`](.fractal/USE-CASES.md) — Core v1 & Horizon use cases
- [`.fractal/FLOOR.md`](.fractal/FLOOR.md) — Settled rulings, Chesterton's fences & milestone ledger
- [`docs/design-homework.md`](docs/design-homework.md) — Problem-first homework (affordances, flows, 12 edge scenarios, 10 invariants)
- [`docs/architecture.md`](docs/architecture.md) — 11/10 minimal architecture & 10 mandatory acceptance scenarios
- [`AGENTS.md`](AGENTS.md) — Hard walls & verification commands
