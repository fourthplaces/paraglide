# Living Use Cases — Paraglide

> Demand-side anchor for `fourthplaces/paraglide`. Every primitive in `docs/architecture.md` must earn its weight against one or more use cases below.

## Core v1 Use Cases

1. **UC-1 — Visual Bug Report in Omono Workbench (React/Prism Web App):**
   An editor or beta tester on `app.dev.omono.io` taps the floating corner button (or hits `⌘⇧.` to freeze an open menu), highlights a broken control (capturing `.pc` `data-pc-id` + bounding box), doodles a circle, solid-fill redacts a confidential folder title, writes one sentence, checks the Consent Preview, and sends. A GitHub issue opens on `fourthplaces/omono`, the Mac Studio pulls it, verifies `$0` walls + tests, attaches a Fractal grade sheet, and opens a Draft PR.
2. **UC-2 — Visual Bug Report in Mothership Desktop (Zero-React Tauri App + `LocalOnly` Guard):**
   A dogfooder in `/Applications/Mothership.app` triggers Paraglide. Inside a `LocalOnly` private folder, automatic context and screenshots default to off (`strict` mode). Outside private folders, Mothership provides its native Tauri window capture hook so canvas/webview surfaces render cleanly, and screenshots stay behind private authenticated Hub links rather than leaking onto public `fourthplaces/mothership`.
3. **UC-3 — Multi-Issue Dogfood Walkthrough (Combine or Split):**
   During a 2-minute UI review pass on one screen, Craig drops 3 pinned comments/doodles on 3 unrelated rough edges and clicks **File as 3 separate tickets**. Each gets its own focused crop + full-page context and queues cleanly into the Studio so each fix lands as its own small Draft PR.
4. **UC-4 — Non-Blocking Clarifying Follow-Up & Reply:**
   A reporter files a terse note (*"Search breaks after switching folders"*). It submits immediately with zero pre-submit chatbot gate. The Studio coding agent detects missing repro info, posts 1 concise question back into the in-app drawer (or offers a 1-click **"Share recent client errors?"** button), and wakes the coding run the moment the reporter replies.
5. **UC-5 — Automated E2E QA Agent Filing the Exact Same Ticket:**
   A Playwright / Sputnik visual E2E QA run detects an overflow or broken interaction, calls `submitQaFinding(...)` with screenshot + highlighted element bounds + failure fingerprint, deduplicates cleanly against open tickets, and queues behind human reports for the Mac Studio.
6. **UC-6 — Maintainer Review, Steering & Human Override on GitHub:**
   Craig reads the Draft PR's Fractal grade sheet + before/after screenshots, leaves a review comment (*"Move this guard into the pure kernel"*), and the Studio wakes to revise the PR—or Craig pushes a commit / pauses automation / closes the issue and any in-flight agent aborts immediately without clobbering human work.
7. **UC-7 — Recursive Post-Ship Verification:**
   After `#415` merges and ships to the user's build, the thread gently asks *"Look good now?"*. Clicking **Still broken / One more tweak** opens a linked follow-up carrying full lineage to the prior issue and PR.
8. **UC-8 — Transparent Local Dev Vibe-Coding (`paraglide dev` + Host HMR):**
   While running an app locally (`npm run dev` or `cargo tauri dev`), the developer clicks the floating pill, highlights a live component, doodles/redacts, and hits Send. `paraglide dev` auto-spawns transparently over loopback with per-run Bearer auth, dispatches the local agent to edit source files directly, and rides host Vite/Tauri HMR so the live UI updates in place with **`Updated locally · Tweak again · Looks good`**.

## Horizon Use Cases (Leave Room in Bones, Do Not Build Early)
- **UC-H1 — Voice-to-Bug Dictation:** Dictate an 8-second explanation while pointing and doodling on screen; transcript attaches directly to the marks.
- **UC-H2 — Short Micro-Repro Clip (5–15s):** Capture transient animation glitches or race conditions a still frame cannot show.
- **UC-H3 — Preview Deployment Handoff:** Drop a *"Try Draft PR preview"* link into trusted testers' threads before merge.
- **UC-H4 — Native SwiftUI / Jetpack Compose Overlay:** Reuse the exact same `TargetHit` + `Capture` wire schema from Apple/Android apps.
