# Nexus Memory V4 — Master Improvement & Implementation Checklist

**Target:** Nexus Memory V4  
**Active branch:** `main` (development mirror: `greenfield-next`)  
**Checklist path:** `v4/IMPLEMENTATION_CHECKLIST.md`  
**Status:** Stages 1–3 complete and live-verified; Stage 4 administratively closed by explicit user override (not live-verified); Stage 5 complete and CI-verified; Stage 6 automated suite passed 87/87, live acceptance outstanding. Stage 1: commit 12b1ae6; CI Run 50254450550. Stage 2: implementation commit 8462ad1; CI Run 50258089115; user-confirmed live migration of the Lunmere Magic Academy chat into IndexedDB.  
**Last researched:** 2026-12-18

> This is the living master checklist for V4. Keep it in this file and update it as implementation proceeds. Do not mark an item complete because code merely exists: require an identified implementation, tests, and the appropriate acceptance evidence. Record commit/test evidence beside completed items.

## 0. How to use this checklist

### Status rules
- [x] **Done** — the specific audit/planning task is complete and its evidence is recorded.
- [ ] **Pending** — not implemented or not yet verified.
- **CI Verified** — automated tests pass for the relevant commit; not proof of live SillyTavern acceptance.
- **Live Verified** — exercised in an actual supported SillyTavern instance.
- **Blocked** — waiting on a dependency, decision, fixture, or host capability.

Do not change a box to checked until the acceptance criteria for that item are met. For code items, add the commit SHA, test names/run, and whether live verification is still outstanding.

### Project rules
- V4 must preserve V1's proven user-facing capabilities and behaviour wherever they are sound.
- V1 is the functional/behavioural foundation, not a command to copy its old implementation line-for-line.
- Selectively recover V2's richer domain semantics and modular services.
- Retain V3's strongest safety and engineering improvements: transcript-read-only integration, extension-owned scoped persistence, bounded processing, validated settings, durable jobs, explicit import previews, and regression guards.
- **V1 is the actual V4 starting codebase, not merely a behavioural reference.** Stage 1 copies the exact V1 snapshot 52a09bb51b2e4650b48d351a1001c51a51f50d70 files (index.js, settings.html, style.css, manifest.json) directly into v4/ as the working baseline, then applies targeted fixes and upgrades incrementally. Do not replace this with a clean-room rewrite.
- Preserve working features. No feature removal, architectural rewrite, or simplification without a documented reason and explicit acceptance.
- No story-, character-, site-, platform-, provider-, or user's-project-specific hardcoding in universal functionality.
- Every visible setting must have a real runtime consumer and a test.
- Keep V4 runtime changes under `v4/`. `main` is the active V4 branch; `greenfield-next` remains the development branch. The former main head is preserved on `archive/main-before-v4-promotion`; `archive-v1-v2` remains historical. Do not weaken V3 safeguards.
- Keep the existing V3 stability/CI suite intact. V4 work must not weaken or delete V3 tests to make new tests pass.
- Prefer small, reviewable, independently testable implementation steps.
- Never claim live compatibility from unit tests alone.

---

## 1. Version inventory and research baseline

### 1.1 Source versions reviewed
- [x] Locate the original V1 core source snapshot at commit `52a09bb51b2e4650b48d351a1001c51a51f50d70`.
- [x] Confirm the V1 snapshot contains the monolithic extension entry point, settings UI, stylesheet and manifest.
- [x] Inspect V1's core extraction/reconciliation, WKW, persistence/checkpoint, import/export, prompt injection, lorebook and ICA-related code paths at source level.
- [x] Confirm the archived V1/V2 branch is `archive-v1-v2` at `95a1a9bae3b09ed49faea61fa133b3f44a0a91dd`.
- [x] Confirm the archived root entry point boots `createNexusV2()`; it is not a clean V1 checkout.
- [x] Inspect V2's modular architecture and representative canonical, config, reconciliation and prompt services.
- [x] Inspect V3's `greenfield-next` branch, `v3/` runtime, roadmap, repair tracker, feature-parity audit, settings audit, acceptance gates and key implementation modules.
- [x] Read V3's documented remaining parity blockers and distinguish implemented, partial and missing features.
- [ ] Reconcile the V1 source-snapshot references: the V1 core inspected above is at `52a09bb...`, while V3's AUDIT.md identifies a separate V1 ICA reference at `0618b0a343fcf06cbdc9b2a1f7b6ee8105c016f0`. Confirm the exact V1 release snapshot and whether these are different V1 revisions.
- [ ] Inspect the full V1 settings UI and CSS alongside every source-level control; map each visible control to its runtime consumer.
- [ ] Complete a function-by-function V1 source map for all major subsystems, including call sites and persistence boundaries.
- [ ] Complete a V2 module/dependency map, including modules not yet inspected directly.
- [ ] Complete a V3 current-head audit; verify current branch HEAD, current CI result and all post-audit commits before reusing any V3 status claim.
- [ ] Inspect every V3 repair-tracker item and identify which fixes are universal V4 requirements versus V3-specific implementation details.
- [ ] Review all relevant feature branches for useful, unmerged improvements (ICA configuration/assets, V2 AI configuration, V1 backup import, mobile UX), without merging branches blindly.
- [ ] Record source file paths, commit SHAs, relevant functions, tests and known limitations in a V4 source map.

### 1.2 External technical research
- [x] Review official SillyTavern UI extension documentation for context APIs, chat metadata, event listeners, prompt interceptors and generation methods.
- [x] Review official SillyTavern World Info documentation and its activation/budget semantics.
- [x] Review official SillyTavern API Connections documentation.
- [x] Review official SillyTavern prompt construction documentation.
- [ ] Verify every SillyTavern API V4 plans to call against the current supported release source, not only documentation examples.
- [ ] Define the minimum supported SillyTavern version and a tested version matrix.
- [ ] Verify event names, payload shapes, ordering and lifecycle for message sent/received/edited/deleted/swiped, chat changed/loaded, generation and extension disable.
- [ ] Verify current prompt-interceptor signature and constraints, including sequential execution and ephemeral-vs-persistent chat mutation behaviour.
- [ ] Verify native generation APIs and their failure, abort, timeout and provider-configuration behaviour.
- [ ] Verify current extension prompt placement, role, depth, scan and clearing semantics.
- [ ] Verify current World Info load/save APIs, chat-bound books, entry UID behaviour, ordering, recursion, budgets and concurrent edits.
- [ ] Verify current extension-settings persistence and migration behaviour.
- [ ] Verify current character-card and avatar asset formats, ZIP import expectations and image URL/local asset rules.
- [ ] Verify browser support, IndexedDB quota/transaction behaviour, object URL lifecycle and mobile browser constraints.
- [ ] Record all platform-specific code behind tested adapters; no unsupported private API assumptions.
- [ ] Add links, access dates and the exact API/version assumptions to V4 technical notes.

---

## 2. Product scope and non-negotiable invariants

- [ ] Define V4's intended user workflows and release scope before implementation.
- [ ] Define the canonical feature inventory: every V1 capability, every valuable V2 capability, every V3 improvement, and every new V4 feature.
- [ ] For each feature, record: source version, user-visible behaviour, current status, dependencies, data affected, migration implications and acceptance test.
- [ ] Define what V4 means by a story, chat, character, scene, message revision, memory record and knowledge claim.
- [ ] Define story isolation and whether any global/shared memory is permitted; default to no cross-story sharing.
- [ ] Define character identity rules, including duplicate names, aliases, renamed characters and card changes.
- [ ] Define evidence standards for facts, presence, knowledge, chronology, relationships and inferred states.
- [ ] Define what is automatic, what requires review and what is always manual.
- [ ] Define safe defaults for all automation, API usage, token budgets, asset handling and imports.
- [ ] Define explicit user control over automatic extraction, WKW, recaps, chapter merging, ICA and Lorebook sync.
- [ ] Define graceful degradation when no AI provider, no active chat, no character card, no World Info book or no IndexedDB is available.
- [ ] Define data ownership: transcript remains SillyTavern-owned; V4 memory and assets remain extension-owned.
- [ ] Define what V4 must never do to the transcript: mutate, replace, reorder, truncate, rewrite or save transcript messages.
- [ ] Define the exact allowed exception surface, if any, for ephemeral prompt construction; never persist injected memory as chat history.
- [ ] Define privacy boundaries for API keys, prompts, transcript excerpts, debug logs, exports and diagnostics.
- [ ] Define performance targets for short, medium and very long chats on mobile and desktop.
- [ ] Define backward-compatibility promises and what constitutes a breaking change.
- [ ] Define the release acceptance gate; no release based only on a green unit-test suite.

## 3. V4 architecture and module boundaries

### 3.1 Architecture
- [ ] Design a modular architecture with explicit domain, application, persistence, platform, provider, compatibility and UI boundaries.
- [ ] Use V1 as the behavioural baseline; do not preserve V1's accidental coupling or known defects.
- [ ] Recover V2's canonical domain model and specialized engines only where they add real semantic value.
- [ ] Preserve V3's read-only transcript adapter and extension-owned persistence boundary unless research demonstrates a safer, better-tested alternative.
- [ ] Decide whether V4 evolves V1 incrementally or uses a clean V4-native implementation with V1-compatible behaviour; document the decision before coding.
- [ ] Create a dependency graph and prevent circular module dependencies.
- [ ] Define stable interfaces for memory storage, settings, events, AI generation, prompt injection, jobs, assets, Lorebook and import/export.
- [ ] Keep host-specific calls inside SillyTavern adapters.
- [ ] Keep provider-specific request/response handling inside provider adapters.
- [ ] Keep UI components from directly mutating domain records or storage internals.
- [ ] Use dependency injection for platform, clock, IDs, storage, logger, provider and event bus.
- [ ] Ensure every service has explicit startup, shutdown, cancellation and disposal behaviour.
- [ ] Avoid global mutable state where scoped services or repositories are safer.
- [ ] Avoid duplicated parallel implementations of the same memory engine.
- [ ] Document all invariants and service ownership.

### 3.2 Transcript safety and platform isolation
- [ ] Build a read-only SillyTavern transcript adapter.
- [ ] Capture immutable, normalized message snapshots with stable message IDs/revision identifiers.
- [ ] Never retain a stale reference to chat metadata, chat arrays or mutable host objects across chat switches.
- [ ] Use explicit active-chat scope checks before every storage read/write.
- [ ] Keep memory persistence separate from transcript save operations.
- [ ] Prevent memory import, migration, extraction, checkpoint restore or Lorebook sync from invoking transcript-write APIs.
- [ ] Make prompt injection ephemeral and clear stale extension prompts on chat switch, disable and shutdown.
- [ ] Ensure event bridge starts exactly once and stops exactly once.
- [ ] Ensure event listeners are actually unregistered; test disable/re-enable cycles.
- [ ] Ignore or cancel stale asynchronous work after chat switch.
- [ ] Handle absent active chat safely during startup and settings rendering.
- [ ] Handle missing/renamed host APIs with actionable diagnostics rather than silent failure.
- [ ] Add static guards against transcript mutation and save APIs.
- [ ] Add runtime tests proving transcript byte-for-byte immutability through every V4 operation.

### 3.3 Storage architecture
- [ ] Select and document the canonical V4 storage backend.
- [ ] Prefer scoped extension-owned storage for memory, snapshots, jobs, engine state and assets.
- [ ] Define database name, versioning, stores, indexes and upgrade strategy.
- [ ] Partition all story data by a stable chat/story scope key.
- [ ] Separate global extension preferences from per-story memory.
- [ ] Define transaction boundaries for memory changes, checkpoints and imports.
- [ ] Use atomic writes or staged commits for multi-record changes.
- [ ] Preserve last-known-good state on failed writes.
- [ ] Add schema migrations and rollback/recovery strategy for storage upgrades.
- [ ] Add storage corruption detection and safe recovery.
- [ ] Add configurable snapshot retention and storage quotas.
- [ ] Add per-asset and per-story storage limits.
- [ ] Handle quota exceeded, blocked upgrades, unavailable IndexedDB and private browsing gracefully.
- [ ] Ensure concurrent tabs/windows cannot corrupt the same story.
- [ ] Define locking/lease behaviour for jobs and write transactions.
- [ ] Add storage inspection and diagnostic tools without exposing secrets or transcript contents.
- [ ] Test browser reload, tab close, interrupted write, quota exhaustion and database upgrade.

---

## 4. Canonical memory model and data integrity

- [ ] Define the V4 canonical schema and version.
- [ ] Inventory all V1 tiers and V2 canonical record types before finalizing the schema.
- [ ] Preserve V1's six user-facing memory views: Rolling Recaps, Chapter Archives, Dynamic Wiki, Character States, Secrets and Pinned Canon.
- [ ] Support structured entities, facts, events, relationships, rules, character states, scenes, secrets, recaps, chapters and commitments where justified.
- [ ] Define common record fields: stable ID, type, title, content, scope, timestamps, lifecycle, confidence, provenance, evidence, tags and extensions.
- [ ] Define stable IDs and deterministic identity keys without accidental collisions.
- [ ] Preserve unknown extension fields during read, update, migration and round trip.
- [ ] Validate record types and type-specific fields.
- [ ] Validate nested arrays and objects, not merely their outer container.
- [ ] Reject or quarantine malformed records without destroying valid records.
- [ ] Define record lifecycle states and allowed transitions.
- [ ] Define revision history and immutable evidence provenance.
- [ ] Define manual-edit, protected, pinned and locked record semantics.
- [ ] Ensure automated extraction cannot overwrite manually protected records.
- [ ] Define confidence and uncertainty representation; do not convert uncertainty into fact.
- [ ] Define source message IDs, source revision IDs and source ranges.
- [ ] Preserve source evidence through merge, supersede, archive, export and import.
- [ ] Define temporal validity separately from when the system learned a fact.
- [ ] Define knowledge visibility: public, character-specific, unknown, suspected, believed, concealed or other justified states.
- [ ] Define explicit story-scope and character-scope validation.
- [ ] Add schema fixtures for valid, invalid, legacy and forward-compatible records.
- [ ] Add property tests for normalization, serialization, migration and round trips.

## 5. Ingestion and extraction pipeline

### 5.1 Incremental ingestion
- [ ] Reproduce V1's useful automatic and manual extraction workflows.
- [ ] Design one authoritative incremental ingestion planner.
- [ ] Track message IDs and message revisions, not only message counts.
- [ ] Handle append, edit, swipe, delete, regenerate and reordered/replaced messages.
- [ ] Reprocess only affected evidence and dependent records where possible.
- [ ] Make ingestion idempotent.
- [ ] Maintain a durable per-story cursor/checkpoint.
- [ ] Never advance a cursor beyond successfully committed work.
- [ ] Keep failed/deferred batches pending for retry.
- [ ] Support configurable trigger interval, batch size, debounce, lag and maximum backlog.
- [ ] Avoid hardcoding a four-message extraction cycle; defaults may be sensible, but operational values must be configurable.
- [ ] Support manual full scan, selected-range extraction and selected-message extraction.
- [ ] Support forced rescan without duplicate creation or loss of existing records.
- [ ] Handle short chats and chats with zero eligible messages.
- [ ] Handle user-message inclusion/exclusion as a real setting.
- [ ] Ensure extraction can be paused, resumed, stopped and cancelled.
- [ ] Make chat switching cancel or safely isolate in-flight jobs.
- [ ] Report processed, skipped, deferred, failed and remaining messages accurately.
- [ ] Preserve backlog across bounded runs and page reloads.
- [ ] Avoid rescanning the entire conversation on every small update.
- [ ] Avoid repeatedly hashing the entire history; use revision-aware incremental fingerprints where safe.
- [ ] Add configurable operational limits with validation and sensible defaults.
- [ ] Add tests for hundreds of lightweight incremental steps using mocks/fixtures, not large repeated real-AI simulations.

### 5.2 Main memory extraction
- [ ] Preserve V1's tier-specific extraction intent and user controls.
- [ ] Extract durable facts only when supported by source evidence.
- [ ] Extract entities, aliases, relationships, events, rules, locations, items, character states and commitments.
- [ ] Extract rolling recaps and chapter summaries without duplicating full transcript content.
- [ ] Separate observation from inference and mark uncertainty.
- [ ] Require source message IDs for every extracted record.
- [ ] Reject invented or unknown source IDs.
- [ ] Prevent character name mention from establishing physical presence.
- [ ] Prevent model-generated assumptions from becoming canon without evidence.
- [ ] Keep extraction prompt size bounded by configurable message, character and token limits.
- [ ] Use structured output validation and safe JSON repair/normalization.
- [ ] Reject malformed or partially valid AI responses safely.
- [ ] Support retry/backoff and clear failure reporting.
- [ ] Ensure provider failure never advances the ingestion cursor.
- [ ] Ensure partial success is committed explicitly and failed portions remain retryable.
- [ ] Add per-category enable/disable controls with actual runtime consumers.
- [ ] Add regression fixtures for contradictions, duplicate facts, aliases, uncertain statements and narrative time jumps.

### 5.3 Extraction review and manual control
- [ ] Preserve V1's manual scan and clip extraction workflows.
- [ ] Add preview/review before applying high-impact or ambiguous changes.
- [ ] Show source evidence beside proposed changes.
- [ ] Allow accept, reject, edit, protect and defer.
- [ ] Preserve manual edits after subsequent scans.
- [ ] Show extraction progress and current phase.
- [ ] Show actual completed/total counts, not misleading percentages.
- [ ] Surface errors in the UI; no silent failures or unhandled promise rejections.
- [ ] Ensure buttons disable during work and recover on success/failure/cancel.
- [ ] Test double-clicks and duplicate job submission.

---

## 6. Who Knows What (WKW) and epistemic engine

### 6.1 WKW core
- [ ] Preserve WKW as a first-class subsystem with independent settings and controls.
- [ ] Preserve fact-level `knownBy` and `unknownTo` boundaries.
- [ ] Add/retain `suspectedBy`, `hidingFrom`, false beliefs and public knowledge where supported.
- [ ] Track who knows a fact, who does not know it, who suspects it and who has been misled.
- [ ] Track evidence for each character's knowledge state.
- [ ] Distinguish knowledge from belief, suspicion, rumor, deception and mistaken belief.
- [ ] Track how and when knowledge was acquired.
- [ ] Track disclosure, discovery, concealment, correction and loss of knowledge.
- [ ] Preserve character-specific boundaries during extraction, reconciliation, retrieval, prompt construction and import/export.
- [ ] Never infer that every character knows a fact because it exists in global memory.
- [ ] Never infer that a character knows a fact merely because their name is mentioned.
- [ ] Ensure remote communication can transfer knowledge only when evidence supports receipt/understanding.
- [ ] Ensure secrets remain hidden from characters who have not learned them.
- [ ] Add a dedicated WKW editor and knowledge-index browser.
- [ ] Support manual correction of known/unknown/suspected/hiding relationships.
- [ ] Protect manual WKW edits from automatic overwrites.
- [ ] Provide explanations for why a character is considered to know a fact.

### 6.2 Incremental WKW processing
- [ ] Preserve incremental WKW processing and durable checkpoints.
- [ ] Make trigger interval, batch size, context bound, fact cap and tracked-message cap configurable.
- [ ] Keep bounded context; never send the entire accumulated WKW index without a configured cap.
- [ ] Avoid repeated full-chat scans during normal automatic operation.
- [ ] Support explicit manual full-chat scan as a separate action.
- [ ] Persist the correct ending cursor only after a batch is successfully saved.
- [ ] Record failed batches and report them accurately.
- [ ] Ensure failed WKW persistence cannot be reported as successful.
- [ ] Preserve unprocessed backlog after bounded runs.
- [ ] Avoid duplicate facts while allowing legitimate fact revisions.
- [ ] Track source message/revision provenance accurately for every new or updated WKW item.
- [ ] Validate imported WKW facts and character arrays, including item-level types and overlap rules.
- [ ] Test chat switching during WKW import and extraction.
- [ ] Add regression tests for the V1 full-scan cursor and failed-batch reporting defects.
- [ ] Use lightweight mocked extraction tests; do not require large repeated live-AI cycle simulations.

### 6.3 Epistemic transitions
- [ ] Port/reimplement V2's useful epistemic transitions.
- [ ] Model disclosure and discovery.
- [ ] Model deliberate concealment and partial disclosure.
- [ ] Model suspicion and belief without upgrading either to confirmed knowledge.
- [ ] Model misunderstandings and false beliefs.
- [ ] Model correction and belief revision.
- [ ] Model knowledge transfer through dialogue, documents, observation and indirect communication.
- [ ] Require evidence for every transition.
- [ ] Preserve historical knowledge states when a character later learns the truth.
- [ ] Add transition tests for secrets, reveals, lies, mistaken assumptions and corrections.

---

## 7. Scene, character presence and temporal continuity

### 7.1 Character and scene engine
- [ ] Preserve V1 character-state tracking.
- [ ] Use V2/V3 evidence-gated presence semantics.
- [ ] Distinguish physical presence, remote communication, off-screen presence, remembered presence and mere mention.
- [ ] Require narrative evidence for physical presence.
- [ ] Track scene identity and location.
- [ ] Track scene participants and their entry/exit transitions.
- [ ] Support simultaneous or parallel scenes where the narrative supports them.
- [ ] Track scene start/end and uncertain boundaries.
- [ ] Reconstruct scenes from retrospective evidence without inventing transitions.
- [ ] Track character state changes with evidence and time validity.
- [ ] Distinguish current state from historical state.
- [ ] Provide a scene lifecycle editor and scene history.
- [ ] Prevent cross-scene contamination.
- [ ] Add tests for name-only mentions, phone calls, letters, flashbacks, parallel scenes and ambiguous transitions.

### 7.2 Temporal engine and chronology
- [ ] Preserve event ordering and temporal facts.
- [ ] Distinguish story-world time from real message timestamps.
- [ ] Parse explicit dates, relative dates, durations and uncertain time expressions.
- [ ] Represent time intervals and point events.
- [ ] Track before/after/during/overlap relationships where supported.
- [ ] Resolve contradictions without silently rewriting historical facts.
- [ ] Close prior state intervals when evidence supports a state transition.
- [ ] Preserve unknown or approximate dates as uncertain.
- [ ] Build a chronology/timeline browser.
- [ ] Allow manual timeline correction with evidence.
- [ ] Support retrospective corrections without corrupting unrelated records.
- [ ] Test flashbacks, time skips, parallel events, unreliable narration and contradictory dates.

---

## 8. Reconciliation, identity and memory maintenance

- [ ] Preserve V1's reconciliation strengths and operation history.
- [ ] Support CREATE, UPDATE, MERGE, SUPERSEDE, DISPROVE and ARCHIVE with explicit semantics.
- [ ] Preserve evidence and revision history for every operation.
- [ ] Detect duplicate entities using names, aliases and contextual evidence.
- [ ] Avoid merging ambiguous identities automatically.
- [ ] Support manual merge preview, confirmation, undo and redirect records.
- [ ] Preserve character knowledge boundaries during merges.
- [ ] Detect factual contradictions and distinguish true conflicts from time/context differences.
- [ ] Preserve manual edits and pinned canon.
- [ ] Add confidence thresholds and configurable auto-reconciliation policies.
- [ ] Ensure disabling auto-reconcile still applies valid extracted records through a supported non-reconciliation path.
- [ ] Never silently skip valid extracted records because an operation type is missing.
- [ ] Never advance extraction state when records were skipped due to an application-path mismatch.
- [ ] Make reconciliation transactional: either all intended changes commit or the previous state is restored.
- [ ] Add conflict review UI with evidence comparison.
- [ ] Add duplicate detection and maintenance tools.
- [ ] Test idempotence, undo, partial failure, merge cycles and protected records.

---

## 9. Memory views, recaps and chapter workflows

### 9.1 Six core views
- [ ] Preserve Rolling Recaps.
- [ ] Preserve Chapter Archives.
- [ ] Preserve Dynamic Wiki.
- [ ] Preserve Character States.
- [ ] Preserve Secrets.
- [ ] Preserve Pinned Canon.
- [ ] Verify each view's exact V1/V2 semantics before implementation.
- [ ] Ensure views are projections over canonical records, not competing sources of truth.
- [ ] Add bounded caching and correct invalidation.
- [ ] Preserve evidence and links to underlying records.
- [ ] Support filtering, searching, sorting and pagination.
- [ ] Support manual edit/protect/archive operations.
- [ ] Ensure hidden/private facts do not leak into inappropriate views or prompts.

### 9.2 Recaps and chapters
- [ ] Preserve V1 recap generation and chapter archive behaviour.
- [ ] Recover V2 recap/chapter workflow improvements where useful.
- [ ] Support configurable recap scope and output length.
- [ ] Support recap preview, edit, accept and regenerate.
- [ ] Avoid duplicate or overlapping recap content.
- [ ] Preserve chapter boundaries and source evidence.
- [ ] Support chapter extraction and explicit chapter merge.
- [ ] Provide merge preview and conflict report.
- [ ] Preserve original chapters and rollback on failed merge.
- [ ] Make merge chronology-aware.
- [ ] Do not delete source chapters until the merged result is safely committed and user-approved.
- [ ] Add tests for empty chapters, overlapping chapters, out-of-order messages and failed writes.

---

## 10. Retrieval and prompt construction

- [ ] Preserve V1's static/dynamic memory injection concepts and cache-lock behaviour where beneficial.
- [ ] Preserve V2/V3 bounded retrieval and character-aware filtering.
- [ ] Build a deterministic retrieval pipeline with configurable ranking.
- [ ] Rank by relevance, recency, confidence, importance, source evidence and current context.
- [ ] Apply story, character and knowledge visibility filters before formatting prompt content.
- [ ] Enforce per-view and total token budgets.
- [ ] Bound recent-message context and record count.
- [ ] Include uncertainty and evidence references where useful.
- [ ] Avoid injecting contradictory or stale records without qualification.
- [ ] Prevent secrets and private character knowledge from leaking to other characters.
- [ ] Support static, dynamic and scene-aware prompt sections.
- [ ] Support configurable prompt placement, depth, role and scan behaviour.
- [ ] Clear stale prompt slots when memory is disabled, chat changes or extension shuts down.
- [ ] Keep injected content clearly marked as continuity reference, not higher-priority instruction.
- [ ] Provide prompt preview and diagnostics showing selected/excluded records and reasons.
- [ ] Add token-budget accounting and truncation tests.
- [ ] Test retrieval for each character in the same story and across separate stories.
- [ ] Test no-context, low-budget, conflicting-memory and long-chat cases.

---

## 11. AI Connection Manager and provider routing

- [ ] Design one shared V4 Connection Manager.
- [ ] Provide one clear active profile by default.
- [ ] Allow explicit per-operation/per-feature overrides only where useful and understandable.
- [ ] Centralize connection validation, request construction, timeout, retry, abort, response parsing and error reporting.
- [ ] Keep provider-specific code behind adapters.
- [ ] Support SillyTavern's active generation connection where appropriate.
- [ ] Support the required direct providers only after verifying their current APIs.
- [ ] Preserve valuable V1/V2 provider support where it is still maintained and useful.
- [ ] Ensure WKW and main memory can share connection configuration without losing independent operational settings.
- [ ] Allow users to choose fast vs high-quality profiles where justified.
- [ ] Do not silently switch providers or models on failure.
- [ ] If fallback is supported, make it explicit, visible and configurable.
- [ ] Do not route non-AI operations through an AI connection.
- [ ] Validate endpoint, model, authentication and capability before use.
- [ ] Never expose API keys in UI diagnostics, logs, package exports or error messages.
- [ ] Avoid storing raw credentials in portable backups.
- [ ] Document credential storage limitations and use the safest supported host mechanism.
- [ ] Make provider capability differences visible rather than pretending all providers support the same features.
- [ ] Test malformed responses, rate limits, auth failures, timeouts, cancellation and provider switching.
- [ ] Test that a failed connection never loses or advances uncommitted work.

---

## 12. Inline Character Avatars (ICA) and asset management

- [ ] Preserve V1's working inline-avatar experience.
- [ ] Preserve separate ICA settings/storage namespace where migration compatibility requires it.
- [ ] Support PNG character-card metadata.
- [ ] Support ZIP image/asset packs with safe limits.
- [ ] Support standalone image import.
- [ ] Support default and alternate portraits/variants.
- [ ] Support per-character aliases and matching settings.
- [ ] Provide a complete per-character override editor.
- [ ] Make image source priority configurable.
- [ ] Support local avatar sources and imported package assets.
- [ ] Ensure asset IDs are stable and scoped correctly.
- [ ] Validate image type, size, dimensions and archive entry paths.
- [ ] Reject path traversal, malformed archives and unsupported payloads.
- [ ] Prevent remote image loading unless explicitly permitted.
- [ ] Use safe DOM APIs; never inject untrusted imported names or metadata as HTML.
- [ ] Ensure decoration is idempotent and does not duplicate images.
- [ ] Prevent repeated unchanged-message processing.
- [ ] Clean up listeners, observers, timers and object URLs on disable, chat switch and reinitialization.
- [ ] Handle message rerender, swipe, edit, group chat and character changes.
- [ ] Provide fallback placeholders for missing/blocked/invalid images.
- [ ] Keep mobile image dimensions and layout usable.
- [ ] Test all supported asset import and render paths in a real SillyTavern browser.

---

## 13. Lorebook / World Info integration

- [ ] Preserve V1 memory-to-Lorebook sync capabilities.
- [ ] Review V2's bidirectional sync and conflict handling before deciding the V4 direction.
- [ ] Make the default direction explicit and safe.
- [ ] Support preview before any cross-system write.
- [ ] Show create/update/skip/delete counts and exact affected entries.
- [ ] Detect external edits and conflicts.
- [ ] Track managed entries with stable identifiers and hashes.
- [ ] Never overwrite unrelated user-managed entries.
- [ ] Never delete stale entries without explicit preview and confirmation.
- [ ] Make selected memory categories configurable.
- [ ] Preserve World Info activation settings and user ownership.
- [ ] Handle missing books, renamed books, duplicate UIDs and concurrent edits.
- [ ] Avoid rewriting unchanged entries.
- [ ] Roll back or report partial failures accurately.
- [ ] Test real SillyTavern World Info load/save and chat-bound books.
- [ ] Ensure Lorebook sync cannot mutate transcript messages.

---

## 14. Import, export, NIF and migration

### 14.1 V1/V2 compatibility
- [ ] Preserve import of V1 full backups.
- [ ] Preserve import of V1 memory-only backups.
- [ ] Preserve all six V1 memory tiers.
- [ ] Preserve WKW facts and knowledge boundaries.
- [ ] Preserve settings only with explicit user confirmation.
- [ ] Preserve ICA settings and approved assets.
- [ ] Preserve unknown legacy fields where safe.
- [ ] Preserve source payload for audit/recovery without importing runtime cursors.
- [ ] Support V2 canonical records and supported extension fields.
- [ ] Document every lossy conversion and let the user preview it.
- [ ] Never silently discard records during migration.
- [ ] Never import transcript messages as memory.
- [ ] Never import source chat IDs, ingestion cursors, processed hashes, queued jobs or credentials into a destination story.
- [ ] Test migration from multiple real V1 backup samples and V2 package samples.

### 14.2 NIF and portable packages
- [ ] Define the V4 package schema and versioning policy.
- [ ] Preserve NIF compatibility where required.
- [ ] Verify checksums before normalizing or mutating imported payloads.
- [ ] Support documented root-level and document-level record layouts where applicable.
- [ ] Validate package manifests and every nested record.
- [ ] Support preview-first merge and replace.
- [ ] Show conflicts, duplicates, protected records and skipped items.
- [ ] Allow destination-safe ID remapping.
- [ ] Support optional ICA asset inclusion.
- [ ] Enforce file, image, ZIP entry, decompressed size and record-count limits.
- [ ] Prevent zip bombs, path traversal and unsafe content.
- [ ] Exclude credentials and transcript data by default.
- [ ] Ensure imported data cannot overwrite protected manual records without explicit confirmation.
- [ ] Verify persistence after import before reporting success.
- [ ] Provide rollback if any stage of import fails.
- [ ] Ensure package import does not overwrite destination ingestion state.
- [ ] Test full export/import round trips across V1, V2, V3/NIF and V4 formats.
- [ ] Add corrupted checksum, truncated archive, duplicate IDs and malformed schema fixtures.
- [ ] Test original user-supplied packages in live SillyTavern, not only generated fixtures.

---

## 15. Jobs, queues, cancellation and automation

- [ ] Use one durable job framework for extraction, WKW, recaps, chapter merge, reconciliation, indexing, maintenance and imports where appropriate.
- [ ] Define job types, payload schemas, statuses and ownership.
- [ ] Support bounded queue length and configurable concurrency.
- [ ] Support leases/claims to avoid duplicate execution across tabs.
- [ ] Support timeout, cancellation, retry and exponential backoff.
- [ ] Preserve failed jobs for inspection/retry without looping indefinitely.
- [ ] Distinguish retryable and permanent failures.
- [ ] Persist progress safely.
- [ ] Prevent a cancelled or stale job from committing after chat switch.
- [ ] Ensure one failed subsystem does not falsely report whole-job success.
- [ ] Expose queue status, phase, progress, retry and cancellation controls.
- [ ] Keep automatic memory extraction and WKW extraction independently configurable.
- [ ] Apply live settings changes where promised.
- [ ] Avoid unnecessary AI calls when all relevant automatic engines are disabled.
- [ ] Test page reload during jobs, duplicate events, concurrent jobs, cancellation and persistence failure.

---

## 16. Settings, UI and user workflows

### 16.1 Settings architecture
- [ ] Build schema-driven settings with type/range validation.
- [ ] Migrate existing V1 and V2 settings without losing supported values.
- [ ] Keep settings namespaces isolated where needed for backward compatibility.
- [ ] Ensure every visible setting has a runtime consumer.
- [ ] Ensure every setting has a test proving it changes behaviour.
- [ ] Remove placeholders and inert controls.
- [ ] Document defaults, ranges, units and restart requirements.
- [ ] Propagate live changes to long-lived services where supported.
- [ ] Keep operational limits configurable, with sensible safe defaults.
- [ ] Keep safety invariants fixed where exposing a toggle would make behaviour unsafe.
- [ ] Provide reset-to-default and import/export settings actions.
- [ ] Never export secrets by default.

### 16.2 Main UI
- [ ] Preserve the useful V1 feature set and workflows.
- [ ] Provide clear Overview, Memory, WKW, Scenes/Timeline, ICA, Jobs, Import/Export and Diagnostics surfaces as justified.
- [ ] Provide all six memory views.
- [ ] Provide record editor with evidence, provenance, confidence, visibility, revisions and protection.
- [ ] Provide dedicated WKW editor and index browser.
- [ ] Provide scene lifecycle and timeline tools.
- [ ] Provide recap/chapter review and merge tools.
- [ ] Provide conflict and duplicate review.
- [ ] Provide prompt preview and retrieval explanation.
- [ ] Provide job progress and actionable error messages.
- [ ] Make destructive actions confirmable and reversible where possible.
- [ ] Avoid modal stacking and inaccessible focus behaviour.
- [ ] Ensure all controls work by keyboard and touch.
- [ ] Prevent duplicate click handlers and duplicate actions.
- [ ] Ensure UI always reflects persisted state, not just optimistic local state.
- [ ] Make mobile layout a first-class requirement.
- [ ] Test on narrow mobile viewports and actual Android browser/SillyTavern use.

### 16.3 Slash commands and manual actions
- [ ] Preserve V1 slash commands that users rely on.
- [ ] Review V2/V3 `/nm` and `/nm-clip` commands for useful coverage.
- [ ] Provide help and status commands.
- [ ] Provide manual ingest, selected-message, WKW, recap, chapter merge, sync, migration, preview, reset and reconciliation commands where supported.
- [ ] Validate command arguments and report errors clearly.
- [ ] Ensure commands call the same application services as the UI.
- [ ] Ensure no command bypasses preview/confirmation or story-scope protections.

---

## 17. Reliability, performance, security and diagnostics

### 17.1 Reliability
- [ ] Add explicit startup/shutdown lifecycle tests.
- [ ] Test enable/disable/re-enable repeatedly.
- [ ] Test chat switching during every asynchronous operation.
- [ ] Test storage failures at each commit boundary.
- [ ] Test partial provider failures and malformed AI output.
- [ ] Test import failure after preview and during commit.
- [ ] Test rollback and last-known-good recovery.
- [ ] Test message edits, swipes, deletions and regenerations.
- [ ] Test multiple browser tabs and stale jobs.
- [ ] Test missing host APIs and absent active chat.
- [ ] Test settings corruption and migration failures.
- [ ] Ensure errors are visible and actionable.
- [ ] Ensure no unhandled promise rejections or orphaned listeners.

### 17.2 Performance
- [ ] Establish baseline extraction and retrieval performance on short, medium and long chats.
- [ ] Bound every AI prompt by configurable message/token/character limits.
- [ ] Bound every in-memory collection, cache and job queue.
- [ ] Avoid O(n²) repeated transcript processing where incremental alternatives exist.
- [ ] Avoid hashing or serializing full history unnecessarily.
- [ ] Add indexes for frequently queried records and evidence.
- [ ] Add bounded retrieval candidate selection.
- [ ] Add cache invalidation tests.
- [ ] Add asset size and memory limits.
- [ ] Ensure UI pagination does not render the entire memory database.
- [ ] Measure mobile memory use and interaction responsiveness.
- [ ] Provide diagnostics for slow operations without logging private transcript text.

### 17.3 Security and privacy
- [ ] Treat AI output, imported packages, PNG metadata, ZIP entries and Lorebook content as untrusted.
- [ ] Validate all imported and AI-generated structures.
- [ ] Prevent HTML/script injection.
- [ ] Prevent archive path traversal and decompression abuse.
- [ ] Avoid leaking private character knowledge in prompt construction.
- [ ] Avoid logging API keys, credentials, full prompts or raw transcript excerpts by default.
- [ ] Redact sensitive fields from diagnostics and bug reports.
- [ ] Keep package exports free of secrets and runtime state.
- [ ] Document what data is sent to each AI provider.
- [ ] Provide a clear way to disable all automatic AI processing.
- [ ] Ensure deletion/reset removes the intended story data and associated assets/jobs/snapshots according to user choice.

---

## 18. Testing strategy and regression ledger

### 18.1 Test layers
- [ ] Unit tests for domain validation, reconciliation, WKW, temporal, scene and identity logic.
- [ ] Property tests for schema normalization, serialization, IDs and migration.
- [ ] Integration tests for storage transactions, jobs, extraction and retrieval.
- [ ] Provider tests using mocks/fixtures; do not require paid real-AI calls in CI.
- [ ] SillyTavern adapter tests with realistic host event payloads.
- [ ] Full mocked-runtime boot and shutdown tests.
- [ ] Browser UI tests for every important button/action.
- [ ] Mobile viewport tests.
- [ ] Import/export and migration round-trip tests.
- [ ] Transcript immutability tests for all workflows.
- [ ] Live SillyTavern acceptance tests on a clean installation.
- [ ] Real-story acceptance tests with long conversations and multiple characters.
- [ ] Cross-story isolation tests.
- [ ] Failure injection tests for storage, provider, host and import errors.

### 18.2 Required regression cases from V1 audit
- [ ] Fix and test V1 event unregistration: current V1 `onDisable()` clears registration flags before unregister helpers, causing those helpers to return early; prove all listeners are removed.
- [ ] Fix and test V1 Auto-Reconcile disabled path: ordinary diff items must not be sent to an operation-based reconciler that skips unknown operations; prove records persist and cursor advances only after commit.
- [ ] Fix and test V1 WKW manual full-scan cursor persistence: persisted checkpoint must reflect the successfully committed batch end.
- [ ] Fix and test V1 WKW failed-batch reporting: save failures must remain failed/deferred and must never produce a false success result.
- [ ] Fix and test WKW context growth with large existing knowledge indexes.
- [ ] Fix and test WKW source-message provenance; source indices must refer to the correct processed batch/message revision.
- [ ] Fix and test name-mention vs physical-presence inference.
- [ ] Fix and test repeated full-history hashing/performance on long chats.
- [ ] Fix and test chapter merge rollback after failed persistence.
- [ ] Fix and test Lorebook no-op sync; unchanged entries should not be rewritten.
- [ ] Strengthen checkpoint/import validation for nested entries and malformed values.
- [ ] Review plaintext credential storage and ensure portable exports/diagnostics never include credentials.
- [ ] Review implicit provider fallback; no invisible provider/model switch.
- [ ] Test that disable/stop actually halts both main memory and WKW work.

### 18.3 Required V3 regression cases to retain
- [ ] Preserve all V3 transcript-write static guards.
- [ ] Preserve V3 mocked full-runtime transcript immutability tests.
- [ ] Preserve chat/story scope isolation tests.
- [ ] Preserve durable job retry/timeout/cancellation tests.
- [ ] Preserve WKW incremental bounded-context tests.
- [ ] Preserve V3 NIF checksum validation order and root-level record compatibility.
- [ ] Preserve scenario import destination-ingestion-state isolation.
- [ ] Preserve ICA asset package import and selected portrait persistence tests.
- [ ] Preserve extraction progress and short-chat/full-scan tests.
- [ ] Preserve UI feedback/error handling tests for real button actions.
- [ ] Preserve all existing CI suites; add V4 tests rather than deleting or weakening old ones.

### 18.4 Regression ledger process
- [ ] Create a V4 regression ledger with ID, severity, reproduction, root cause, affected versions, fix, tests and acceptance status.
- [ ] Reproduce before fixing.
- [ ] Add a failing regression test before or alongside the fix.
- [ ] Keep the original failing fixture.
- [ ] Record the commit and CI run that proves the fix.
- [ ] Keep live-host verification separate from CI verification.
- [ ] Re-run the relevant regression suite after any change to shared services.
- [ ] Do not close issues based only on code inspection.

---

## 19. Live acceptance and release gates

### 19.1 Clean installation and upgrade
- [ ] Install V4 from a clean SillyTavern instance.
- [ ] Upgrade from supported V1 installation/data.
- [ ] Upgrade from supported V2 data.
- [ ] Upgrade/import from V3 packages where supported.
- [ ] Verify no old extension listeners or prompt slots remain.
- [ ] Verify no duplicate extension UI or settings panels.
- [ ] Verify disable/re-enable and browser reload.
- [ ] Verify uninstall/reinstall does not silently destroy exported user data.

### 19.2 Real-world workflows
- [ ] Test a brand-new story from the first message.
- [ ] Test a long-running story with many characters and locations.
- [ ] Test several stories with overlapping character names.
- [ ] Test group chats and multiple active character cards.
- [ ] Test secrets revealed to only some characters.
- [ ] Test false beliefs, suspicion, deception and later correction.
- [ ] Test remote communications and off-screen character references.
- [ ] Test scene transitions, time skips and flashbacks.
- [ ] Test message edit, swipe, delete and regeneration.
- [ ] Test manual extraction, automatic extraction and forced full scan.
- [ ] Test WKW incremental and manual full scan.
- [ ] Test recap generation and chapter merge.
- [ ] Test retrieval and prompt injection with each responding character.
- [ ] Test ICA with local avatars, PNG cards, ZIP packs, alternate portraits and missing images.
- [ ] Test Lorebook preview, sync, conflict and rollback.
- [ ] Test V1 backup import, V2/NIF import, V4 export and re-import.
- [ ] Test storage recovery after simulated interrupted writes.
- [ ] Test actual mobile use, including Android viewport, scroll, touch, modal and image behaviour.
- [ ] Verify transcript content is unchanged after every workflow.

### 19.3 Release criteria
- [ ] All release-blocking regression cases are fixed.
- [ ] All supported migration paths pass.
- [ ] All visible settings are wired and tested.
- [ ] All critical user workflows pass live SillyTavern acceptance.
- [ ] No known data-loss, cross-story leakage or transcript-mutation defect remains.
- [ ] Long-session processing remains bounded and configurable.
- [ ] Mobile UI and ICA are usable.
- [ ] Security/privacy review passes.
- [ ] Release notes and known limitations are accurate.
- [ ] Installation, backup, migration and rollback instructions are tested.
- [ ] V4 version number and manifest metadata are correct.
- [ ] V4 release candidate is tagged only after all gates pass.
- [ ] Keep V1/V2/V3 references recoverable; do not delete archives after V4 release.

---

## 20. Documentation deliverables

Keep project planning, implementation status, regression cases, decisions and acceptance evidence inside only these two V4 documents:

- [ ] v4/IMPLEMENTATION_CHECKLIST.md — the single source of truth for requirements, stage progress, regression ledger and acceptance evidence.
- [ ] v4/README.md — concise project entry point, baseline commit, six-stage plan, current status and links to relevant repository documents.

Do not generate the nine additional standalone documents previously listed here. Update these two files as work proceeds; add code/tests/assets only when required by implementation.

## 21. Initial V1 audit findings to carry into V4

These are source-level findings from the V1 snapshot, not all live-reproduced. Keep them open until reproduced and tested in V4.

1. **Event teardown:** V1 `onDisable()` sets registration flags false before calling unregister functions that return early when flags are false. Verify exact call order and fix listener lifecycle.
2. **Auto-Reconcile off:** V1's ordinary diff path can feed non-operation records to an operation-based apply function; unknown operations are skipped. Verify cursor advancement and data loss risk.
3. **WKW manual full scan:** checkpoint persistence appears to occur before the in-memory cursor is advanced to the current batch end. Verify save ordering.
4. **WKW failed batches:** save errors are surfaced but may not be included in the final failed-batch accounting. Verify reported success counts.
5. **WKW context:** existing WKW facts are included without a distinct hard bound in the reviewed prompt builder. Add configurable bounded context.
6. **WKW provenance:** incremental source message indexing appears to use a prior cursor value in at least one path. Verify and correct evidence attribution.
7. **Presence inference:** name mentions are used too loosely as evidence of physical presence. Use narrative evidence and distinguish remote/off-screen mentions.
8. **Long-chat cost:** chat content hashing is called repeatedly across processing and checkpoint paths. Profile before replacing with incremental fingerprints.
9. **Chapter merge atomicity:** failure rollback is weaker than the main reconciliation path. Make multi-step merges transactional.
10. **Lorebook no-op writes:** sync may rewrite/save unchanged entries. Add stable diffing and avoid unnecessary host writes.
11. **Checkpoint validation:** top-level shape checks do not guarantee every nested record is valid. Validate recursively.
12. **Credentials/fallback:** direct credentials are stored in extension settings and fallback can change provider behaviour. Improve protection and transparency.

---

### 21.2 Mandatory live SillyTavern acceptance requirements

These release-blocking requirements must be verified in an actual SillyTavern instance. Verify them in an actual SillyTavern instance with reproduction fixtures and evidence recorded here. Unit tests alone do not satisfy them.

- [ ] **Scenario Importer two-manifest ZIP + NIF:** Import a ZIP containing root manifest.json, ica/manifest.json, and all five supported record types. Verify every record imports correctly and ICA portrait assets are grouped to the correct character. Explicit negative checks: intimacy_seraphine_rothwell.webp and intimacy_pieter_hoogstraten.webp must never be attached to unrelated characters such as Leopold Holl Sy or Priya Chettiar.
- [ ] **Extraction-time canonical entity and ICA grounding + safe reconciliation:** Supply existing workspace entities, their source_key values, and ICA character keys in extraction context. Resolve unique first names (Celeste → Celeste Rothwell), unique surnames (Rothwell → Celeste Rothwell), and source_key; block surname-only resolution only when two or more workspace characters share that surname. Resolve multi-message scene speaker pronouns (for example, “he threw a boot at her” → Julian / Celeste Rothwell) only with sufficient contextual evidence. Never automatically merge two distinct imported ZIP canonical entities; include a regression for the House Sisodia merge defect.
- [ ] **Connection Manager profile sync and reasoning/flash compatibility:** Sync model and execution configuration directly from the selected SillyTavern Connection Manager profile. Do not leak unrelated OpenAI defaults or send unsupported response_format / artificially low max_tokens values. Verify non-empty responses using reasoning/flash models, including Sarvam AI · deepseekv4.1-flash.
- [ ] **Modal portal:** Every modal dialog must be mounted directly under document.body, not inside SillyTavern’s CSS-transformed extension drawer. Verify no top clipping on mobile.
- [ ] **Mobile UI at 390×844:** Action-button rows wrap with flex-wrap: wrap; portrait cards become single-column at widths <= 640px; no duplicate filter dropdowns appear. Verify on a real mobile viewport and device.
- [ ] **Operation status cleanup:** Every scan/operation resets its visible status pill to System ready in finally and error paths. Verify successful, failed, cancelled, retried and chat-switched operations never remain stuck at running....
- [ ] **Master Import Package (ZIP / NIF / Backup):** The main Tools/Overview panel has a prominent button. It auto-detects Scenario Importer two-manifest ZIPs, NIF packages, V1 backups and ICA portrait packs; builds one unified preview covering records, settings, portraits, mapping/conflicts and skipped items; then imports records plus portraits in one confirmed action. Verify mixed packages, malformed/partial packages, duplicate assets, character mapping, no unintended entity merges, atomic/rollback-safe persistence and accurate final counts.
- [ ] **Scenario/card-title disambiguation (Stage 5):** provide `character_card_title` and `scenario_title` separately from character identities. Regression fixture: title `Kaito Punched Julian` yields no character entity with that full title; Kaito and Julian remain individually resolvable from explicit character metadata/narrative evidence, and the punch is an event only with narrative evidence. Case differences and genuine explicit character identity must be covered.
## 22. Version comparison: what V4 should take from each generation

### V1 — behavioural foundation
- [x] Confirm V1 includes the six memory tiers/views.
- [x] Confirm V1 includes incremental extraction, reconciliation, manual protection and checkpoints.
- [x] Confirm V1 includes a separate WKW subsystem.
- [x] Confirm V1 includes chapter merging, Lorebook sync, import/export, prompt injection and ICA.
- [ ] Revalidate each V1 behaviour against real user workflows before treating it as required parity.
- [ ] Preserve useful UI and feature semantics while replacing defective internals.
- [ ] Keep V1 backup import compatibility.

### V2 — richer domain and modular service reference
- [x] Confirm V2 contains canonical record/schema modules and modular services.
- [x] Confirm V2 contains specialized WKW, epistemic, temporal, scene, identity and reconciliation modules.
- [x] Confirm V2 contains jobs, retrieval, prompt services, NIF/interchange, migration and SillyTavern compatibility layers.
- [ ] Port only the semantics V4 can validate and support.
- [ ] Compare V2 identity/epistemic/temporal/scene transitions against V1 behaviour and V3 implementation.
- [ ] Avoid V2 complexity that does not materially improve user-visible correctness or maintainability.

### V3 — safety, storage and implementation lessons
- [x] Confirm V3's read-only transcript adapter and static transcript-write guard.
- [x] Confirm V3's extension-owned IndexedDB storage, snapshots, assets and durable jobs.
- [x] Confirm V3's bounded ingestion/WKW configuration and validated settings.
- [x] Confirm V3's memory package, V1 backup migration, NIF support and ICA importer/rendering work are documented.
- [x] Confirm V3's feature-parity and release blockers are documented in `v3/FEATURE_PARITY.md`, `v3/ROADMAP.md` and `v3/ACCEPTANCE.md`.
- [ ] Verify the latest V3 code and CI state before porting each component.
- [ ] Retain V3's transcript safety and data isolation invariants in V4.
- [ ] Reuse V3 modules only after code review, dependency review and V4-specific tests.

---

## 23. Six-stage implementation plan

Execute these stages in order. Do not create a parallel clean-room V4. Keep all status and evidence in this checklist and v4/README.md.

- [x] **Stage 1 — Restore and repair the V1 baseline.** Restored the exact V1 snapshot `52a09bb51b2e4650b48d351a1001c51a51f50d70` into `v4/` and applied the targeted repairs. **Evidence:** commit `12b1ae6`; `nexus-v4.yml` CI Run `50254450550` passed (syntax + Stage 1 regression guards). User-confirmed live SillyTavern acceptance at `127.0.0.1:8000`: V4 loaded cleanly; `Scan / Update` processed both batches (`Done:9 Skip:3`); `Inspector & Wiki` modal was centered on mobile with zero clipping; `Celeste Rothwell` (`Aliases: Celeste`) extracted accurately. Stage 1 is complete; do not reopen absent a reproduced regression.
- [x] **Stage 2 — Scoped IndexedDB storage and V1 migration.** Complete and live-verified. Added `v4/scoped-storage.js` with a versioned `nexus-memory-v4` IndexedDB database, chat/group scope keys, atomic story-record updates, first-write migration, partial-record completion and read-back verification while retaining V1 `chat_metadata` unchanged. Integrated boot/chat-switch hydration and routed main-memory/WKW saves to scoped storage. V1 main-memory JSON and WKW backup imports persist through the same scoped adapters. Removed V1 transcript-object writes and all transcript save API dependencies from V4; auto-hide/unhide now only changes rendered DOM attributes. **CI evidence:** commit `8462ad1`; `nexus-v4.yml` Run `50258089115` passed — syntax check and 20/20 tests. **Live evidence:** user confirmed that the existing `Lunmere Magic Academy` chat migrated into IndexedDB in SillyTavern and retained its memory, WKW, recaps, secrets, wiki and cache statistics. This records the successful active-chat migration test; it does not claim separate backup-import, cross-chat-isolation or transcript-diff tests were independently exercised.
- [x] **Stage 3 — Connection Manager preservation and operation status.** Preserved V1's existing Connection Manager request execution and extraction pipeline unchanged; no V3 request wrapper replacement. Startup before chat selection is neutral idle with no storage error toast; active-chat IndexedDB hydration succeeds; operation status cleanup and the visible `v4.0.0` badge are in place. **CI evidence:** implementation commit `1c418a7a`; `nexus-v4.yml` Run `50259849329` passed syntax and 25/25 tests. **Live acceptance (user-confirmed, SillyTavern `127.0.0.1:8000`):** V4 header shows `v4.0.0`; restarting before selecting a chat produces zero red startup storage-error toasts; opening `Lunmere Magic Academy` hydrates its IndexedDB data cleanly. Stage 3 complete.
- [x] **Stage 4 — Scenario Importer interoperability, NIF and ICA (administratively closed by explicit user override; not live-verified).** Implemented inside `v4/`: prominent Tools action; auto-detection of Scenario Importer root + `ica/manifest.json` ZIPs, standalone NIF JSON, V1 backup JSON, ICA portrait ZIPs and Scenario Exporter v6.1 JSON; unified preview with all five record-type counts, settings, portrait mappings, destination duplicate conflicts and skipped assets; one confirmed import into the active story's scoped IndexedDB row. Stored NIF/Scenario Importer records project idempotently into V1 `Dynamic Wiki`, `Pinned Canon`, `Character States` and `Secrets` on import and chat-load hydration; imported scenario events are categorized as `Event` in Dynamic Wiki and are never added to transcript-only `Rolling Recaps`. Existing imported event recap entries are moved into Dynamic Wiki on load while genuine transcript recaps remain untouched. Secret titles use descriptive title/name/keys/summary/first-sentence text rather than raw record IDs, and older raw-ID titles are healed on load. Dynamic Wiki titles are repaired from entry content when they contain raw internal IDs, using concise titles capped at 56 characters. Dynamic Wiki has `All`, `Entity`, `Location`, `Event`, `Faction`, `Rule`, `Schedule & Routine`, `Culture & Customs`, `Relationship`, `Item & Artifact`, `History`, `Worldbuilding` and `Magic & Tech` filters; the unused `Scenario & Opening` pill is removed. Dynamic Wiki classification now asks the configured heavy extraction backend to read each complete memory entry (all paragraphs and sections) and return its semantic category and a concise title; keyword and alias metadata are deliberately excluded from the classification input. The deterministic fallback uses only explicit record types, structured source metadata and character-profile section structure, never words found in titles or body text. A memory is split only when the semantic classifier identifies genuinely independent subjects and returns ordered verbatim segments whose concatenation exactly reproduces the complete original content; invalid or incomplete splits are rejected and the original entry remains intact. The same one-time semantic repair runs for older unedited Wiki entries during chat hydration, while manually edited entries are left untouched. Imported and legacy titles that copied their full content are replaced with concise semantic titles (maximum 56 characters), without shortening or discarding the memory body. Imported same-character Entity biographies are merged idempotently on import/load while preserving source keys, aliases and provenance. OOC card READMEs/model recommendations, blank character-sheet templates and interactive start-menu/greeting templates are excluded on import and load-time hydration. Dynamic Wiki filter counts and selection use the hydrated category stored on each entry, preserving explicit/manual category choices. Character profile cards are split into biography-only Entity, relationship-only Relationship and secrets-only Secrets slices; legacy whole-card projections are re-sliced on load. Character States consolidates mutable fields into one entry per character and migrates static biography cards into the correct Wiki slices. Regression coverage includes primary-structure precedence, section slicing, strict tier separation, state consolidation, legacy migration, title repair, secret Known By inference/repair, cross-category Dynamic Wiki deduplication, ICA secondary-owner normalization and duplicate-character cleanup, and idempotent re-hydration. Secret slices now infer the owning character plus explicitly named knowers, repair older empty Known By fields on load, and display a visible Known by line. Dynamic Wiki deduplicates imported records by normalized title, same-category source identity, identical content and conservative near-duplicate content while preserving richer text, aliases, keywords, provenance and source keys. ICA manifest and filename-only ZIP imports strip intimacy/character prefixes and classify intimacy-prefixed portraits into the secondary slot; load-time cleanup merges or renames legacy Intimacy-prefixed character entries without leaving an Intimacy trigger, and the UI slot label is Alternate / Secondary. Stage 4 was administratively closed by explicit user override; live verification was waived and is not claimed. Evidence, provenance, source keys, aliases and state fields remain preserved. Stored binary ICA portraits and Scenario Exporter v6.1 `resolvedImages` references are rebound into the active ICA character manager and inline avatar renderer with exact character ownership. The Scenario Exporter import action and Master Import both normalize v6.1 lore collections and persist records to the same scoped IndexedDB store. The Master Import preview portal remains viewport-centred and internally scrollable on mobile. V1 backup tiers/checkpoints merge without replacing destination ingestion cursors; duplicate canonical IDs are skipped, not merged; transcript write APIs remain unused. **Latest code regression evidence:** commit `0951de1696bc5d94b019c3abc0326324d710124a`; `nexus-v4.yml` Run `50291920954` (#161) passed JavaScript syntax and all 66 tests (0 failures). Added regression coverage for secret Known By inference and legacy load repair; Dynamic Wiki deduplication across normalized titles, source identity, identical and near-duplicate content with metadata preservation; ICA manifest and filename-only ZIP secondary portrait ownership; and pruning/merging legacy Intimacy-prefixed character entries. Earlier CI runs exposed and corrected a secret-slice ownership omission, cross-category source-key collisions between Entity and Relationship slices, and test-fixture threshold assumptions; the final run passed. Stage 4 was administratively closed by explicit user override; live verification was waived and is not claimed.
- [x] **Stage 5 — Canonical extraction and safe reconciliation (implemented and CI-verified).** Injects canonical workspace entities, imported source keys and ICA keys into extraction context; resolves stable keys before exact names and unique first/surnames; constrains cross-message pronouns to unique transcript-supported antecedents; preserves ambiguity; blocks title-only identity and exact/fuzzy reconciliation merges across conflicting imported identities; retains provenance on Wiki/State create/update/merge. Regressions cover `Kaito Punched Julian`, House Sisodia duplicate ZIP identities, source-key mismatch, shared ICA identity and ambiguous references. **Evidence:** commit `42166c742de652ca403868fa0751e7811ff8dfe4`; CI Run `50343326325` passed syntax and 87/87 tests. Inject existing workspace entities, source_key and ICA character keys into extraction context. Resolve unique first names, unique surnames, source keys and context-grounded multi-message pronouns. Prevent automatic merging of distinct imported ZIP canonical entities; preserve ambiguity when identity is not proven. **Scenario/card-title separation:** pass `character_card_title` and `scenario_title` as separately labelled metadata, never as character identities. A title such as `Kaito Punched Julian` must not become a canonical character; extract Kaito and Julian only when supported by character-card identity metadata or narrative evidence, and represent the punch as an event only when narrative evidence supports it. Reconciliation must reject/flag title-only character candidates without suppressing genuine characters merely because their names are title substrings. Add case-insensitive title-duplication, event-vs-entity, provenance and explicit-card-identity regression fixtures.
- [ ] **Stage 6 — Regression suite and live acceptance (automated CI complete; live host acceptance outstanding).** Run the full automated regression suite, then verify all Section 21.2 gates in a clean/live SillyTavern instance at 127.0.0.1:8000. Record exact build/commit, fixtures, steps, results and remaining blockers. Do not claim release readiness until every release-blocking live gate passes.

- 2026-12-18 — Stage 5 rule recorded: card/scenario titles are metadata, not character identities. The `Kaito Punched Julian` regression must keep the title out of canonical character entities while preserving evidence-grounded Kaito/Julian identities and a separately represented event. Added a tested title-normalization guard contract in `v4/identity-grounding.js`; wiring it into the live extraction/context/reconciliation pipeline remains Stage 5 work.
- 2026-12-18 — Stage 4 post-live defect correction implemented on commit `1442085`; CI Run `50268337428` passed syntax and 42/42 regression tests. Added idempotent V1 tier projection and chat-load healing for stored NIF records, ICA rehydration for stored binary portraits and Scenario Exporter v6.1 external image references, direct v6.1 JSON support in both import paths, and centered mobile preview layout. Live SillyTavern acceptance remains pending.

- 2026-12-18 — Stage 4 Dynamic Wiki sorting and cleanup refinements implemented on `greenfield-next` commit `7e467dfe58fe12e870a035ae8ae754b88f1f5a5a`; `nexus-v4.yml` Run `50288017999` (#142) passed syntax and 58/58 tests. Added primary-subject classification with `Magic & Tech`, stale-category reclassification, idempotent same-character Entity biography merging, OOC/blank-template/greeting exclusion on import and hydration, removed `Scenario & Opening` from the filter/editor, and made filter counts/selections respect the hydrated category so manual category choices remain effective. Stage 4 remains `[ ]` pending user live verification; Stage 5 has not started.

- 2026-12-18 — Remaining Stage 4 projection fixes implemented on `greenfield-next` commit `0951de1696bc5d94b019c3abc0326324d710124a`; `nexus-v4.yml` Run `50291920954` (#161) passed syntax and 66/66 tests. Added owning-character and text-grounded Known By inference for secret slices plus load-time repair of older entries; general Dynamic Wiki deduplication across categories with richer content, aliases, keywords, evidence, provenance and source keys retained; ICA manifest/ZIP prefix normalization and secondary-slot classification; and load-time cleanup of legacy Intimacy-prefixed duplicate character entries, with the UI label changed to `Alternate / Secondary`. Stage 4 remains `[ ]` pending user live verification; Stage 5 has not started.

## 24. Progress log

- 2026-12-18 — Stage 1 completed and live-verified by the user on commit `12b1ae6`; CI Run `50254450550` passed. Live checks: V4 clean load, two successful `Scan / Update` batches (`Done:9 Skip:3`), mobile `Inspector & Wiki` modal centered with zero clipping, and accurate `Celeste Rothwell` / `Celeste` alias extraction.

- 2026-12-18 — Stage 2 completed: chat/group-scoped IndexedDB persistence, non-destructive V1 migration, backup-import adapters and transcript immutability guards. Implementation evidence: commit `8462ad1`; CI Run `50258089115` passed syntax and 20/20 tests. User live-verified the `Lunmere Magic Academy` active-chat migration and confirmed memory, WKW, recaps, secrets, wiki and cache statistics were preserved. Startup with no selected chat was separately reported as a UI issue and is being corrected in Stage 3.

| Date | Stage / item | Change | Evidence (commit, tests, live check) |
|---|---|---|---|
- 2026-12-18 — Stage 3 completed and live-accepted by the user at SillyTavern `127.0.0.1:8000` on commit `1c418a7a`; CI Run `50259849329` passed syntax and 25/25 tests. Confirmed `v4.0.0` header badge, zero red startup storage-error toasts before chat selection, and clean IndexedDB hydration for `Lunmere Magic Academy`. V1 Connection Manager request execution and extraction entry points remain unchanged.

| 2026-12-18 | Planning baseline | Created V4 master checklist after first-pass V1/V2/V3 source and documentation review. | Planning file commit: `aff423717017d8b7f2fc3eabd4931dcccf907a0e`. |

**Current overall status:** Stages 1–3 complete and live-verified. Stage 4 administratively closed by explicit user override (live acceptance waived, not verified). Stages 5–6 are in progress together; automated CI is pending and live acceptance remains outstanding.  
**Current release status:** Not release-ready; later stages and full acceptance remain outstanding.


## 25. External research references

These are the official/current references reviewed for the initial plan. Re-check them against the exact SillyTavern release supported by V4 before implementation.

- [SillyTavern UI Extensions — official contributor documentation](https://docs.sillytavern.app/for-contributors/writing-extensions/) — extension context, settings, chat metadata, events, prompt interceptors and generation APIs.
- [SillyTavern Extensions — official documentation](https://docs.sillytavern.app/extensions/) — extension installation and compatibility context.
- [SillyTavern World Info — official documentation](https://docs.sillytavern.app/usage/worldinfo/) — lorebook activation, scan depth, context budget and recursion behaviour.
- [SillyTavern API Connections — official documentation](https://docs.sillytavern.app/usage/api-connections/) — supported API families and request model distinctions.
- [SillyTavern Prompts — official documentation](https://docs.sillytavern.app/usage/prompts/) — prompt construction and context composition.
- [SillyTavern Function Calling — official contributor documentation](https://docs.sillytavern.app/for-contributors/function-calling/) — structured function/tool support and provider limitations.
- [SillyTavern Prompt Inspector — official extension repository](https://github.com/SillyTavern/Extension-PromptInspector) — useful reference for observing and validating constructed prompts.

Research note: the documentation describes supported extension surfaces, but V4 must still verify actual event payloads, API signatures and behaviour against the tested SillyTavern source version. Documentation alone is not runtime acceptance evidence.

- 2026-12-18 — Dynamic Wiki keyword-independent classification correction implemented on `greenfield-next` commit `b91b9987fe99a1f42f388c68170aa475cf24692a`; `nexus-v4.yml` Run `50300372487` (#195) passed syntax and 71/71 regression tests. Import and one-time chat hydration now use full-entry semantic classification; keyword/alias metadata is excluded from classifier input; selective splits require exact verbatim coverage of the original content; copied-body titles are replaced with concise titles; legacy unedited Wiki entries are repaired while manual edits are preserved. Stage 4 remains unchecked pending live SillyTavern verification; Stage 5 has not started.

- 2026-12-18 — Live extraction was brought onto the same keyword-independent path: extraction prompts require complete-entry semantic classification, optional exact-verbatim `segments` are supported in compact/balanced/rich presets, and `computeDiffItems` accepts a split only when concatenated segments reproduce the entire original content. Newly extracted Wiki entries persist their semantic category/title markers and use the shared 56-character title normalizer. Final implementation commit `84fca11a120d7c6031f77af5d5dd2c7658e36fd9`; `nexus-v4.yml` Run `50300941320` (#206) passed syntax and 71/71 regression tests. Stage 4 remains unchecked pending live SillyTavern acceptance; Stage 5 has not started.


- 2026-12-18 — User explicitly overrode the Stage 4 live-acceptance gate and directed Stages 5 and 6 to proceed together. Stage 4 is administratively closed only; this is not a claim of live verification. Stage 5 now builds a bounded canonical identity index from Dynamic Wiki Entity entries, Character States and ICA character records; carries aliases, imported source keys and ICA keys into extraction context; labels card/scenario titles separately from character identity; rejects title-only Entity/State candidates; resolves stable source/ICA keys before exact names and unique first/surnames; preserves ambiguity and blocks exact/fuzzy merges across conflicting imported identities; retains source-key provenance on created/updated/merged Wiki and State entries. Pronoun resolution instructions require a unique transcript-grounded antecedent. Stage 6 automated regression passed 87/87 tests with zero failures on commit `f5f97b099b858d4a34567f8b7bc5fac6808302c4`; CI Run `50343169090` passed syntax and the full V4 suite. Live SillyTavern checks remain outstanding until exercised in an actual host instance.

- 2026-12-18 — Stage 5/6 initial implementation CI: commit `5a72ec7a94ddea41c4000d40e49cad116ad82edf`; [Run 50341571502](https://github.com/princesparrow2004/SillyTavern-NexusMemory/actions/runs/50341571502) passed JavaScript syntax and 82/82 tests (0 failures). Superseded by the final 87/87 CI result recorded below.

- 2026-12-18 — Stage 5 reconciliation integration expanded: canonical identity resolution now prioritizes stable imported source-record and ICA keys, preserves duplicate-name entities with conflicting stable keys, prevents fuzzy reconciliation across distinct imported identities, retains provenance on Wiki/State create/update/merge, and blocks automatic reconciliation of unresolved ambiguous candidates. Extraction context explicitly constrains cross-message pronoun resolution to unique transcript-supported antecedents. Added regressions for same-name House Sisodia ZIP records, shared ICA identity keys, stable-key mismatches and ambiguous candidates. Latest CI result will be recorded after the current run completes; live SillyTavern acceptance remains outstanding.

- 2026-12-18 — Stage 5 identity reconciliation implementation passed CI with Stage 6 regression suite: commit `f5f97b099b858d4a34567f8b7bc5fac6808302c4`; [Run 50343169090](https://github.com/princesparrow2004/SillyTavern-NexusMemory/actions/runs/50343169090) passed JavaScript syntax and 87/87 tests (0 failures). Stage 6's automated portion is complete; live acceptance at `127.0.0.1:8000` remains unverified because this environment cannot access the user's local SillyTavern host.
