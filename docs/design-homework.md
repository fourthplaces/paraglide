# Design Homework: Paraglide — Embeddable Feedback-to-PR Channel

> **Stage:** Homework first — zero architecture, zero storage/protocol picks, zero implementation assumptions. Every primitive in [`docs/architecture.md`](architecture.md) traces directly back to the affordances, flows, edge cases, and invariants below.

---

## 1. Problem & Non-Goals

### The Real Job
When someone using **Omono**, **Mothership**, or any other host UI hits friction—a bug, a confusing edge case, a visual glitch, or a rough corner—today they have to context-switch out of the app, take a screenshot manually, remember what screen/version they were on, write a GitHub issue, and lose track of what happened. Even better: automated **end-to-end QA agents** testing the live UI hit the exact same class of visual and behavioral bugs and need the exact same way to point at what broke.

**Paraglide** owns **the visual feedback channel and its closed ticket-to-graded-PR flywheel**:
- Drops a lightweight **floating corner button** (lower-right or upper-right, plus freeze hotkey) into any host UI (Omono, Mothership, or any future web/desktop app) without framework lock-in.
- Lets a human **highlight physical UI elements**, **doodle/draw directly over the captured page**, **blur private regions**, and **pin clear comments**—either grouped into a single ticket or queued as multiple separate tickets from one session.
- Accepts the **exact same visual + structured ticket format from automated E2E QA agents**, so human dogfooders and automated testing agents feed one unified intake.
- Files clean GitHub issues (with annotated screenshots, element targets, and user-approved context) that a **pull-based worker on the Mac Studio** (or any external Mothership/Honeycomb/CI runner) automatically picks up, implements in isolation, runs repo checks + a **Fractal review & grade sheet** on the resulting **Draft PR**, and hands to an engineer for calm final sign-off.
- Keeps the reporter calmly informed inside the host UI from submission through clarifying questions, Draft PR + grade sheet, merge, and actual availability in their build.

### Explicit Non-Goals (v1)
- **Not a coding-agent runtime or sandbox.** Execution, git worktrees, LLM sessions, and OS containment live in external runners (Claude Code, Codex, Antigravity, Mothership, Honeycomb, Airlock, CI). Paraglide hands work off, receives structured progress/questions/PR links, and enforces lifecycle state.
- **Not a public community forum, upvoting board, or feature-voting portal.** Feedback is a direct private/scoped channel per reporter (or authorized team), not a social feed.
- **Not an autonomous merge-to-production bot.** Agents stop strictly at a **Draft PR** (or hand off early if blocked). Humans always own code review, approval, and merge/deploy.
- **Not a general customer-support helpdesk, CRM, or live team chat.** Conversations are bounded to actionable product feedback and the ticket/PR lifecycle.
- **Not tied to one UI framework or one product domain.** Neither Omono nor Mothership concepts leak into Paraglide's core contract.
- **Not open to anonymous public internet traffic on day one.** v1 serves trusted team members, dogfooders, and invited beta testers—*while treating every submission as untrusted input to coding agents from day one* so opening to broader audiences later does not require a trust-model rewrite.

---

## 2. Required User Affordances

### A. For the Reporter — Human or Automated E2E QA Agent
1. **Floating "Help & Feedback" corner entry (zero-friction):** A subtle floating button docked in a configurable corner (bottom-right or top-right) of any host UI—plus a freeze hotkey (`⌘⇧.`) for transient menus/tooltips—accessible from any screen without losing scroll position, draft text, or in-progress work.
2. **Visual pointing & annotation over the live page:**
   - **Element highlighter:** Toggle an inspect/highlight mode that physically outlines UI elements under the cursor and lets the user click to lock onto one or more elements (recording visual bounds plus structural element identity/source provenance when available—including `.pc` nodes, JSX/DOM hints, or custom canvas sub-layers).
   - **Freehand doodle / markup + redact brush:** Draw directly on the captured page (circles, arrows, underlines, boxes) and blur/redact private regions client-side with simple undo/clear so visual issues are unmistakable and safe in the screenshot.
   - **Anchored comments:** Pin a concise text note directly onto a highlighted element or doodle, producing a crystal-clear annotated screenshot (plus a clean unannotated original when helpful for diffing).
3. **Diagnostic assistant (only when more detail is actually needed):**
   - Never blocks or forces a chat before filing—if the visual markup and note are already clear, it files straight away.
   - When critical diagnostic info is missing (or matches an already-fixed release or open ticket), an in-channel diagnostic agent asks 1–2 concise, targeted questions right in the drawer (or offers a one-click prompt to attach host-approved read-only diagnostics such as recent client errors/state) so the ticket arrives at the Mac Studio repro-ready.
4. **Single ticket vs. multi-issue batching on one screen:**
   - Add multiple doodles/highlights that belong to **one** issue (e.g., *"this header and this footer disagree"*), **or**
   - Drop multiple distinct pins/notes during a single walkthrough and submit them as **separate queued tickets**—each automatically receiving its own focused highlight/crop + full-page context so unrelated fixes never tangle into one giant PR.
5. **Uniform automated E2E QA intake:** An E2E test agent (browser/desktop QA runner or Sputnik check) can submit the exact same artifact—annotated screenshot, highlighted element bounds/selector, repro steps, failure fingerprint, and host context—tagged clearly as automated QA rather than human-authored, entering the same deduplication and ticket queue.
6. **Inspect & edit context before sending (Consent Preview):** See a clear, human-readable summary of *everything* about to leave the app (the annotated screenshot, selected elements, app version/commit, current view/route, passive error ring buffer)—with one-click toggles to mask/redact areas of the screenshot, exclude context fields, or send text-only.
7. **Clear visibility notice:** Before submitting, know plainly who can see the submission (e.g., *"Creates an issue in private repo `fourthplaces/omono`"* vs. *"public repo — screenshots kept private"*), especially when working inside private or local-only areas of the host app.
8. **Live, calm ticket timeline:** View all of their own open and past feedback items right inside the app, each showing a plain-language milestone state:
   - *Queued / Submitted* → *Ticket filed (#142)* → *Agent investigating* → *Needs your reply* → *Checks & Fractal grade running* → *Draft PR ready (#148)* → *Merged* → *Live in your app* (or *Paused / Needs maintainer* / *Closed*).
9. **Two-way clarifying replies:** When an agent or maintainer needs one more detail, receive a quiet in-app indicator, read the specific question, and reply inline without needing a GitHub account or leaving the host app.
10. **Withdraw, redact, or follow up:**
    - Cancel/withdraw a submission filed by mistake (stopping in-flight automated work).
    - Redact/delete a screenshot or message if it accidentally exposed sensitive info.
    - Reopen or start a linked follow-up (*"Still happening after the update"* / *"Close, but one edge case remains"*) directly from the original thread.
11. **Optional deep link:** Team members who *do* have GitHub access can jump straight to the underlying GitHub issue or Draft PR in one click; beta testers without GitHub repo access still get the full two-way experience in-app without hitting 404s.

### B. For the Maintainer (Primarily on GitHub + Studio Runner)
1. **Rich, visually unmistakable GitHub issue:** Every submission lands as a clean GitHub issue containing the reporter's words, the annotated screenshot (or private authenticated link for public repos), structured element/route/build metadata, and a stable link back to the in-app thread.
2. **Pull-based Studio execution & queue visibility:** A worker running on the Mac Studio (or another authorized runner) pulls queued tickets without needing inbound public ports, claims work atomically, and surfaces clear status (*queued*, *claimed by Studio*, *attempt 2/3*, *grading*, *ready for sign-off*).
3. **Graded Draft PR ready for calm sign-off:** Before asking an engineer for sign-off, the runner verifies all repo checks *and* attaches a **Fractal review + conservative grade sheet** right on the Draft PR—showing before/after verification, edge cases checked, and any remaining caveats so human review is fast and grounded.
4. **Steering & override from GitHub:** Pause/stop the agent, re-route the issue to another repo, redirect the agent with a review comment on the Draft PR, mark it duplicate/won't-fix, or take over the branch manually—and have the agent immediately respect that override.
5. **Deliberate reporter-facing replies vs. internal engineering talk:** Comment freely on the GitHub issue/PR with other maintainers or agents *without* leaking internal discussion to the beta tester; explicitly mark a message when it is meant to cross back to the reporter in-app.

### C. For the Host App Owner (Embedding into Omono, Mothership, etc.)
1. **Drop-in host integration without framework lock-in:** Embed the feedback channel into a React app (Omono), a Zero-React Straight Metal DOM desktop app (Mothership), or a new UI using a small host contract (current user identity, repo routing target, optional context/diagnostic collector, privacy guard, optional native screenshot hook).
2. **Host-controlled privacy rules:** The host app can declare *"this screen/folder is local-only or contains private draft prose—strip automatic context and disable automatic screenshots here"* and the channel enforces it unconditionally.
3. **Graceful degradation:** If the feedback service or GitHub is unreachable, the host app continues running normally with zero errors or layout breakage.

---

## 3. End-to-End User Flows

### Flow 1 — Floating Bug Button → Visual Markup → Graded Draft PR (Happy Path)
1. A tester in Omono (or Mothership) notices a broken button and taps the floating bug button in the corner (or presses `⌘⇧.` to freeze an open menu).
2. The page freezes/overlays cleanly without losing their place. They tap **Highlight element** to click the broken `Compare` button, draw a quick doodle circle around the empty panel beside it, and add a comment: *"Clicking 'Compare' on a folder with 1 item flashes an empty panel."*
3. The preview drawer shows the exact annotated screenshot + host context (`app: omono-workbench`, `commit: 72a16561`, `route: /folders/:id/compare`, `target: CompareButton (compare.pc#n12)`, `item_count: 1`—with zero private folder names or draft text). They click **Send**.
4. Immediately, the channel confirms receipt (*"Submitted — filing ticket…"*), closes unobtrusively, and lets them keep working.
5. A GitHub issue is created in the target repo with the annotated screenshot and structured target metadata; the in-app item updates to *Ticket #412 filed → Queued for Studio*.
6. The pull-based worker on the **Mac Studio** claims `#412`, reproduces the issue in an isolated worktree, writes a fix + regression test, iterates through repo checks until green, opens **Draft PR #415** linked to `#412`, and runs a **Fractal review & grade sheet** attached directly to the PR.
7. The in-app item updates to *Draft PR #415 ready — waiting for maintainer sign-off*.
8. The engineer reads the grade sheet + diff, approves, and merges `#415`. Once the fix lands in the channel the reporter actually uses (e.g. staging deploy or new desktop release), the item updates to *Shipped in v0.4.2* (with a quiet notification, not a modal popup).

### Flow 1b — Multi-Issue Walkthrough & Automated E2E QA Submission
- **Multi-issue batch:** During a 2-minute dogfood pass on one screen, a user drops 3 pinned comments/doodles on 3 unrelated rough edges. Before sending, they can keep related marks grouped in one ticket or click **File as 3 separate tickets** so each issue enters the queue independently and gets its own clean, small Draft PR.
- **Automated E2E QA agent:** A scheduled E2E test agent hits an overflowing layout or broken flow, captures the page, highlights the offending element bounds, attaches repro steps + console/network summary + fingerprint, and submits into the exact same channel tagged `source: e2e-qa`. Deduplication prevents spamming the same failure on every test run, and novel findings wake the Studio flywheel automatically.

### Flow 2 — Clarifying Question Round-Trip (Two-Way Channel)
1. A tester submits a brief report: *"Search feels broken after I switch folders."*
2. The Diagnostic Agent (or Studio coding agent) inspects the issue and realizes it cannot reproduce without knowing whether the search bar cleared or kept stale results.
3. Instead of guessing or writing a speculative PR, it pauses and posts **one concise clarifying question** back to the channel (optionally with a one-click **"Share recent client errors?"** card).
4. The reporter sees a subtle badge (*"1 question on your feedback"*) inside the host app and replies inline (*"Old results stay stuck until I refresh"*).
5. The reply appends to the GitHub issue, automatically wakes the paused work with the new information, and runs through to a Draft PR.
6. *Recovery path (no reply):* If the reporter does not answer within a bounded window (e.g., 7 days), the ticket does not spin or nag repeatedly; it transitions cleanly to *Waiting on reporter (paused)* and can be woken later if they reply, or handled by a maintainer.

### Flow 3 — CI / Verification Failure & Self-Iteration Ceiling
1. The agent opens a branch/Draft PR and runs the repo's checks (walls, clippy/typecheck, unit tests).
2. A wall check or test fails. The agent automatically receives the failure output and iterates (attempt 2, attempt 3) without bothering the reporter or paging the maintainer.
3. **If checks turn green:** Fractal grade sheet runs and the Draft PR is marked ready for maintainer sign-off.
4. **If the retry/spend ceiling is hit:** The agent stops cleanly, posts a plain-English diagnostic on the GitHub issue/Draft PR (*"Stopped after 3 attempts; failing check X because Y"*), marks it *Needs maintainer*, and shows the reporter *Under maintainer review*.

### Flow 4 — Maintainer Review Comments & Recursive Refinement
1. The maintainer reviews Draft PR #415 on GitHub and leaves feedback (*"Good catch, but move this guard into the pure kernel rather than the view layer"*).
2. The agent wakes on the maintainer's review feedback, revises the Draft PR, re-runs checks + Fractal grade sheet, and posts a concise reply summarizing what changed.
3. Alternatively, if the maintainer pushes commits directly to the branch or adds a *manual-takeover* / *pause-agent* signal, the agent immediately yields and does not overwrite human commits.

### Flow 5 — Post-Ship Recursive Follow-Up
1. After a ticket reaches *Shipped*, the reporter tries it in the updated app and hits a related edge case (*"Fixed for 1 item, but still flashes when the folder has 0 items"*).
2. From the same feedback thread, they click **Still broken / Follow up** and describe the remaining case.
3. Paraglide creates a cleanly linked follow-up ticket referencing the previous issue + merged PR so the agent starts with full lineage instead of repeating prior work.

### Flow 6 — Cancellation, Mistaken Submit & Offline Recovery
1. **Mistaken submit / immediate cancel:** User clicks **Withdraw**. Any queued or active agent run is cancelled immediately; the GitHub issue is closed as *Withdrawn by reporter* (or never created if withdrawn before sync), and no orphan Draft PR is opened.
2. **Offline / flaky network:** User submits feedback while offline (e.g., in Mothership desktop on a plane). The submission is saved locally with an explicit *Saved locally — will send when back online* state, editable or cancellable until sent, and flushes exactly once on reconnect without duplicates.

---

## 4. Adversarial & Edge Scenarios

1. **Prompt injection via feedback:** Feedback text, attachments, and replies are **always strictly untrusted data**, never trusted instructions—even in v1 with trusted testers. Coding runners execute inside containment with zero production secrets, cannot modify protected CI/wall files without human signing, and can only ever propose a Draft PR.
2. **Private host data leaking onto GitHub:** In `LocalOnly` or private-draft contexts, automatic context capture and screenshots fail closed to **off**, users see a pre-send Consent Preview + destination visibility notice, and private screenshots for public repos live behind authenticated links rather than uploading raw to public GitHub.
3. **Duplicate reports & concurrent collision:** Double-submits from one user are strictly idempotent (`idempotency_key`). Multiple users or E2E runs hitting the same failure collapse onto one canonical ticket/PR via fingerprint/duplicate linking while keeping *every* affected reporter subscribed for ship notifications.
4. **Infinite loops, bot ping-pong & runaway spend:** Hard ceilings on attempts per ticket, clarifying-question rounds per ticket, and spend/time per cycle. Bot-authored comments never trigger unbounded agent-to-bot ping-pong.
5. **Maintainer vs. agent races on GitHub:** Before pushing or opening a PR—and while running—the runner checks current issue/PR ownership and human override state. If a human closed the issue, paused automation, or pushed commits, the agent aborts gracefully without force-pushing or reopening.
6. **Wrong target repository / cross-repo root cause:** A maintainer (or agent diagnosis) can re-route a ticket to another repo (e.g. `omono` → `rootsignal` or `mothership` → `honeycomb`) while preserving one coherent reporter thread.
7. **Stale reporter build ("already fixed on `main`"):** Comparing `context.commit` / version against recent releases catches already-fixed bugs before spawning redundant PRs.
8. **Internal GitHub chatter vs. reporter clarity:** GitHub comments default to internal-only and never mirror verbatim into the reporter drawer; only explicit reporter-addressed replies and sanitized milestones cross back.
9. **Immediate redaction & access revocation:** Deleting an attachment scrubs the private blob immediately (plus best-effort GitHub body scrub with honest history warning); revoking reporter access cuts off replies and live stream immediately.
10. **Self-hosting recursion hazard:** A ticket filed against `fourthplaces/paraglide` itself produces a normal Draft PR in an isolated worktree—the runner never hot-patches and restarts itself mid-flight.
11. **Page capture & Retina alignment quirks:** Element coordinates and doodles normalize cleanly across `devicePixelRatio`, scroll offset, zoom, modals/dropdowns (via freeze hotkey), and Tauri desktop webviews (via native screenshot hook).
12. **Automated E2E QA storms:** Automated QA tickets carry mandatory failure fingerprints, stricter rate caps, and lower queue priority than human feedback so flaky tests never flood GitHub or starve human dogfooders.

---

## 5. Behavioral Quirks & Hard Invariants

1. **Calm milestones, never raw agent firehose:** Reporters see human-level states and deliberate questions—never raw LLM transcripts or noisy CI stack traces dumped into the host app.
2. **Honest lifecycle semantics (no premature "Fixed"):** *Draft PR opened*, *Merged*, and *Shipped to your build* are strictly distinct states.
3. **Explicit consent before egress:** Nothing leaves the host app invisibly; host privacy boundaries (`strict`) cannot be overridden by the widget.
4. **Feedback is always untrusted data:** Never carries execution privilege, never bypasses repo walls or human PR review, and never unlocks secrets.
5. **One submission = at most one active ticket & one active coding run:** Retries, double-clicks, reconnects, and missed webhooks never duplicate tickets or PRs.
6. **Human override always wins immediately:** Closing an issue, pausing automation, or pushing a human commit supersedes in-flight agent work immediately.
7. **Bounded loops with honest handoff:** Every automated attempt, clarification, and spend loop has a hard ceiling and hands off cleanly with a plain-English diagnostic.
8. **Zero leakage across the Maintainer ↔ Reporter wall:** Internal GitHub discussion never auto-broadcasts to external/beta reporters.
9. **Non-invasive, fault-isolated host embedding:** Host apps stay 100% responsive and unaffected if Paraglide is slow or offline.
10. **Host-UI & runner agnosticism:** One framework-free Shadow-DOM contract across React, Zero-React Direct DOM, and CLI; one pull-queue contract across Studio, Mothership, Honeycomb, or CI runners.
