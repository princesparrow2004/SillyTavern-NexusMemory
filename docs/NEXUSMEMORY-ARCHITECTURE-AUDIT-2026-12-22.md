# Nexus Memory Architecture Audit — 2026-12-22

**Repository:** `princesparrow2004/SillyTavern-NexusMemory`  
**Audit target:** `dev` at `212232322c16d2ccd5917905e36d97cfd23dc9c1`  
**Install/default branch at audit time:** `main` at `854f1c3c06be04a934a5bfb552f419bf3ffc9416`  
**Manifest version on dev:** `4.0.0-dev.1`  
**Audit type:** Read-only source and test-architecture pass; not a complete runtime audit.  
**Scope:** Original Nexus Memory repository only. No implementation files or stored user data are changed by this audit.

> This document is a fresh architecture-audit record. It does not replace the existing WKW-focused findings log or claim that uninspected areas are healthy. Findings below are based on the repository source at the exact baseline above, not conversation recollection.

## Status vocabulary

- **Confirmed** — directly established by source or repository metadata.
- **Automated** — covered by an identified automated test and passing CI at the audited commit.
- **Live check required** — needs execution inside a real SillyTavern/browser session.
- **Not inspected** — not yet traced sufficiently to make a claim.
- **Finding** — a demonstrated defect, limitation, or risk; severity is stated separately.

## 1. Baseline inventory

| Item | Audit observation |
|---|---|
| Main entry point | `index.js`, approximately 13,163 lines / 688,599 bytes on `dev` |
| Settings UI | `settings.html`, approximately 544 lines |
| Styles | `style.css` |
| Manifest | One JavaScript entry point, one stylesheet; no declared runtime dependencies |
| Tests | Eight `tests/*.test.cjs` files |
| CI | `node --test tests/*.test.cjs` and JavaScript module syntax check |
| CI result | Latest push run for audited dev commit: run #50942545030, success |
| Browser integration | No browser/SillyTavern end-to-end test is defined in the inspected workflow |
| Branch relationship | `main` and `dev` are diverged: dev is 5 commits ahead and 1 behind main |
| Open PR | PR #65 targets dev; it is not part of the audited dev commit |

### Existing repository audit documents

- `docs/NEXUSMEMORY-AUDIT-CHECKLIST.md` — broad 926-line checklist, but many areas are explicitly marked **Not planned**, not audited.
- `docs/NEXUSMEMORY-FINDINGS-LOG.md` — detailed WKW/extraction/injection history and later findings.
- `docs/WKW-EPISTEMIC-REDESIGN.md` — WKW knowledge-ledger design reference.

**Documentation drift found:** the master checklist's Section 4.3 still describes Wiki budget selection as unresolved after PR #58, while the findings log records the optimized selection as merged in PR #61 with a 5,000-entry measurement of 44.0 ms. Reconcile this stale checklist text before treating the old master checklist as a current status dashboard.

## 2. Confirmed architecture findings

### NM-ARCH-001 — Static/Dynamic routing exists only at tier level

**Status:** Confirmed  
**Severity:** High product/architecture limitation; no data corruption demonstrated.

**Evidence:**
- `index.js` defaults define `injectionZone` for whole tiers (around lines 1922–1929).
- `settings.html` exposes one Static/Dynamic selector per tier (around lines 288–295).
- `buildInjectionPrompts` reads `zones[tierKey]` and routes the complete rendered tier block to static or dynamic sections (around lines 8249–8257 and 8390–8410).
- Static cache signatures hash the arrays belonging to statically routed tiers, not individual entry routing flags (around lines 8251–8260).
- The inspected entry creation/update paths write fields such as `pinned` and `manualEdited`, but do not write a per-entry static/dynamic routing property (around lines 7338–7395 and 7988–8010).

**Conclusion:** an entry cannot independently override its tier's injection zone. The `pinned` field is not an equivalent override: it has canon/protection/filtering semantics and does not control the route selected by `routeSection`.

**Required design decision:** define per-entry routing as `inherit | static | dynamic` (or an equally explicit model), with the tier setting remaining the default for entries that inherit. Do not implement until migration, edit/reconcile/import/export behavior, and cache semantics are specified.

**Acceptance checks:**
- Mixed static and dynamic entries coexist in every applicable tier.
- Changing an entry override does not mutate its content, identity, provenance, or pinned/manual-edit state.
- Legacy entries without an override inherit the current tier setting.
- New entries inherit the tier default unless explicitly overridden.
- UI displays inherited versus explicit routing clearly.
- Import/export and migration preserve explicit overrides.
- Cache signatures and invalidation respond to entry-level route changes.

### NM-SEC-001 — Static Secrets can reuse a scene-filtered snapshot across different present-character sets

**Status:** Confirmed conditional risk  
**Severity:** High when Secrets is configured Static; default Secrets routing is Dynamic.

**Evidence:**
- Static cache `settingsSig` includes tier zones, static tier data, filter settings, and lookback-window size (around lines 8251–8278).
- Present characters are obtained from the recent chat window and used to filter Secrets and false-belief content later in `buildInjectionPrompts` (around lines 8280 onward and the Secrets filtering block around lines 8311–8350).
- The signature does not include the actual present-character set or a signature of the scene context that affects the rendered Secrets block.
- Cache-Lock can reuse `snapshotText` when the signature matches and the hold window remains active (around lines 8436–8455).
- The Secrets selector is allowed to be Static; its UI tooltip warns that Static caches byte-identical content and recommends Dynamic with hidden-secret omission to avoid leaks (settings around line 294).

**Risk:** if a user selects Static for Secrets, the rendered content can depend on the current scene while the cache identity does not. A cached block may therefore reflect a previous present-character set. This is a conditional configuration risk, not evidence that the default Dynamic Secrets configuration leaks.

**Required correction options:** either prevent scene-sensitive Secrets content from entering a static snapshot, split scene-sensitive material into the dynamic path, or make cache validity account for every scene-dependent input. A tooltip alone is not a robust safety boundary.

**Acceptance checks:**
- A confirmed knower leaving the scene cannot leave their secret visible through a stale static snapshot.
- A newly present eligible knower receives the correct current content.
- False-belief injection follows the same scene freshness rule.
- Cache hits remain byte-stable only for content whose inputs are actually stable.
- Regression tests cover both Cache-Lock enabled and disabled.

### NM-CACHE-001 — Dynamic Chapters/Pinned updates can trigger unnecessary static refreshes

**Status:** Confirmed  
**Severity:** Low; avoidable cache churn/performance cost.

**Evidence:** in `applyDiffItems` and `applyReconciledItems`, `staticTouched` is set when the tier is configured Static **or** when the tier is Chapters/Pinned, regardless of the configured zone (around lines 7338 and 7988). The settings UI allows Chapters and Pinned Canon to be routed Dynamic.

**Impact:** editing a Chapters or Pinned entry while that tier is Dynamic can force a static snapshot refresh even though the changed content is not in the static route.

**Acceptance checks:** static refresh is triggered only when a changed entry affects the static snapshot; tests cover each tier in both routing modes.

### NM-ARCH-002 — Core extension is a large single-file implementation

**Status:** Confirmed architecture characteristic; weakness to evaluate, not an automatic defect.  
**Evidence:** `index.js` is approximately 13,163 lines / 688,599 bytes and contains settings/defaults, storage, extraction, reconciliation, WKW, retrieval/injection, UI, lifecycle, and optional inline-avatar functionality.

**Risk to evaluate:** shared mutable state, initialization ordering, accidental cross-feature coupling, and difficulty isolating tests. Do not split the file solely to reduce line count; first map dependencies and establish behavior-preserving tests.

### NM-TEST-001 — CI does not prove browser/SillyTavern runtime correctness

**Status:** Confirmed coverage gap  
**Severity:** High for release confidence.

**Evidence:**
- The workflow runs Node's test runner over `tests/*.test.cjs` and checks `index.js` syntax.
- Several tests extract pure functions from `index.js` and evaluate them in isolated VM contexts; this is useful for deterministic logic but does not exercise the full extension runtime.
- The performance harness uses mocked SillyTavern APIs and a mock DOM; its own comments exclude browser paint/layout.
- The inspected workflow does not launch SillyTavern or a real browser.

**Acceptance checks:** add targeted integration coverage for prompt injection lifecycle, storage hydration/save, chat switching, extension disable/re-enable, and UI actions; retain a separately recorded manual SillyTavern test gate.

## 3. Audit work completed in this pass

- [x] Read repository metadata, branch list, default branch, and current open PR list.
- [x] Compared `main` and `dev` and recorded divergence.
- [x] Inspected the recursive `dev` tree and manifest.
- [x] Inspected Static/Dynamic defaults and tier-routing UI.
- [x] Traced tier routing through extraction apply, reconciliation apply, cache signature construction, static/dynamic section assembly, and Cache-Lock reuse.
- [x] Inspected existing test files and the CI workflow.
- [x] Compared the existing master checklist with the findings log and identified stale Wiki-budget status text.

## 4. Remaining audit checklist

### A. Data model and lifecycle
- [ ] Inventory every tier's actual record schema, required/optional fields, and legacy variants.
- [ ] Trace create, update, merge, supersede, archive, delete, and manual-edit paths for every tier.
- [ ] Verify stable IDs, provenance, timestamps, revision history, and source references survive every lifecycle operation.
- [ ] Verify tier movement and category changes preserve identity and metadata.
- [ ] Specify and test per-entry Static/Dynamic inheritance and migration before implementation.

### B. Persistence and migration
- [ ] Map all storage backends, namespaces, keys, object stores, and chat/group scoping.
- [ ] Trace save/load/hydration order and every write transaction.
- [ ] Test refresh, chat switch, group switch, concurrent writes, interrupted writes, quota errors, and unavailable IndexedDB.
- [ ] Verify checkpoint creation, restore, corruption handling, and rollback.
- [ ] Audit all schema migrations for idempotence and preservation of unknown/legacy fields.

### C. Extraction and reconciliation
- [ ] Trace every automatic/manual extraction entry point and trigger.
- [ ] Verify message lookback, batch boundaries, retry, cancellation, and partial success.
- [ ] Verify AI backend selection, payload construction, parsing, validation, and failure handling.
- [ ] Test concurrent extraction, chat-switch races, duplicate triggers, and stale writes.
- [ ] Audit conflict detection, pinned-canon protection, manual-edit preservation, and history retention across all tiers.

### D. Retrieval, budgets, and injection
- [ ] Trace every retrieval filter, ranking input, category allocator, and token-budget path.
- [ ] Verify all scene-dependent filters are kept out of stale static snapshots or included in cache validity.
- [ ] Verify static/dynamic placement, depth, role, prompt API arguments, and clearing behavior.
- [ ] Verify cache invalidation after every mutation, setting change, chat change, and roster change.
- [ ] Compare estimated token use against SillyTavern/model tokenizers for English, Indic, CJK, mixed-language, punctuation-heavy, and code content.
- [ ] Test older but important memories, exact rare terms, aliases, paraphrases, contradictions, and superseded states.

### E. WKW and epistemic integrity
- [ ] Run the documented live SillyTavern tests for disclosures, partial knowledge, rumours, suspicion, mistaken beliefs, corrections, and staged revelations.
- [ ] Verify source evidence remains valid after edit, delete, swipe, reorder, import, and migration.
- [ ] Test group chats, large casts, ambiguous aliases, narrator messages, off-scene characters, and changing rosters.
- [ ] Verify no secret crosses character, chat, or group boundaries through any injection path.

### F. UI, lifecycle, and mobile
- [ ] Map every visible control to its handler and persisted setting.
- [ ] Verify settings defaults, normalization, dependent controls, and reload behavior.
- [ ] Audit event subscriptions, observers, timers, pending promises, and cleanup on disable/reinitialize.
- [ ] Test every modal, large list, editor, import/export screen, and diagnostics view on mobile browsers.
- [ ] Verify escaping and safe rendering for imported and model-generated content.

### G. Import/export and integrations
- [ ] Inventory every supported import/export format and compatibility path.
- [ ] Validate root and nested data structures before mutation.
- [ ] Test round trips, merge/overwrite semantics, partial failure, rollback, and cross-version migration.
- [ ] Audit Lorebook synchronization ownership, conflict handling, duplicate prevention, and preservation of manual edits.
- [ ] Trace chapter merge/split behavior and source-content preservation.
- [ ] Audit the embedded ICA boundary and ensure its lifecycle cannot break core memory.

### H. Security, reliability, and release
- [ ] Audit unsafe HTML, URL handling, prototype pollution, regex backtracking, and imported-data trust boundaries.
- [ ] Verify logs and diagnostics do not expose unnecessary private story content or credentials.
- [ ] Test large chat and large database behavior beyond the existing 5,000-entry injection benchmark.
- [ ] Add browser/SillyTavern integration tests for critical flows.
- [ ] Reconcile the old master checklist and findings log so resolved, open, deferred, and live-only work is not contradictory.
- [ ] Recheck `main` and `dev` divergence before any release; do not merge to `main` without explicit release approval.

## 5. Fix priority proposed from this pass

1. **NM-SEC-001:** make scene-sensitive secret injection fail safe under Cache-Lock.
2. **NM-ARCH-001:** specify entry-level Static/Dynamic semantics and backward-compatible inheritance.
3. **NM-CACHE-001:** avoid unnecessary static refreshes for dynamically routed Chapters/Pinned tiers.
4. **NM-TEST-001:** add tests for the complete prompt/cache path and a real SillyTavern integration gate.
5. Continue the remaining audit sections before deciding whether broader modularization or data-model refactoring is justified.

## 6. Audit completion rule

This audit is **not complete** until every remaining checklist item is marked with evidence, tests, or an explicit justified Not Applicable/Deferred decision. Source inspection, automated CI, and live SillyTavern behavior must be reported separately. No broad rewrite or feature expansion should be approved solely from this first-pass report.


## 7. Expanded source audit — additional areas traced

This section records the second source pass against the same `dev` baseline. It is deliberately conservative: source tracing is not equivalent to a live browser test.

### A. Data model and lifecycle — source-traced

**Status:** Partially inspected; live behavior and full tier-by-tier schema matrix remain open.

- [x] Identified the core memory default/normalization layer and the separate WKW chat-data model.
- [x] Traced the main extraction apply path, reconciliation operation classifier/apply path, revision history, archive/inactive helpers, and checkpoint restore entry point.
- [x] Confirmed reconciliation records revision history and caps retained per-entry revisions at 50.
- [x] Confirmed main-tier and WKW lifecycle are separate implementations; they must not be treated as one shared schema.
- [ ] Complete a field-by-field schema table for every tier and all legacy/imported variants.
- [ ] Exercise all create/update/merge/supersede/archive/delete/restore operations against real persisted data, including cross-tier movement.

**Assessment:** No additional data-loss defect was proven by this source pass. The number of distinct tier-specific shapes and operation branches makes schema-contract tests a priority before adding per-entry routing metadata.

### B. Persistence and migration — source-traced

**Status:** Core implementation inspected; concurrency/recovery scenarios not runtime-tested.

Evidence inspected:
- `openScopedDatabase`, `loadStoryData`, `saveStoryData`, and `migrateLegacyStory` (approximately lines 10–155).
- `buildStoryScopeKey`, `hydrateScopedStoryFromIndexedDB`, and `persistScopedMemoryPatch` (approximately lines 157–169 and 2337–2457).
- Settings/local backup hydration and save functions (approximately lines 3074–3158).
- Chat-memory save, checkpoint creation/validation/restore, and chat mutation handlers (approximately lines 5735–6007).

Confirmed implementation characteristics:
- Story data is stored in a dedicated IndexedDB database/object store keyed by a scope key.
- Read/write transactions are used for record access; database connections close on version change.
- Legacy migration uses a read/write transaction, verifies the migrated record, and leaves the original legacy data untouched when verification fails.
- Hydration checks a chat epoch after asynchronous work before applying the loaded data.
- A localStorage backup exists for settings; write failures are caught and logged.
- Checkpoint import validates each imported checkpoint before accepting it.

**Open risk, not a confirmed bug:** IndexedDB transaction serialization does not by itself prove that two independently-created, stale in-memory snapshots cannot overwrite one another at the application level. The audit did not establish a reproducible lost-update case. Add deterministic two-writer tests around overlapping memory/WKW/ICA patches, chat switches during hydration, quota failures, and interrupted writes.

### C. Extraction, reconciliation, and backend calls — source-traced

**Status:** Main control paths inspected; end-to-end backend and race behavior still needs host testing.

- [x] Traced the main scan/extraction entry point, diff construction, protected/duplicate checks, apply path, reconciliation matching/classification, evidence construction, and revision recording.
- [x] Traced WKW extraction staging, evidence validation, incremental commit, cancellation, chat mutation invalidation, and source-reference reconciliation entry points.
- [x] Traced backend selection and direct OpenAI-compatible, Gemini REST, Connection Manager, and SillyTavern fallback paths.
- [x] Confirmed active requests use AbortController where available and that external abort listeners are removed in a finally path in the shared fetch wrapper.
- [ ] Verify backend-specific timeout, retry, malformed response, rate-limit, cancellation, and fallback behavior with mocked contract tests for every provider.
- [ ] Run concurrent scan, chat-switch, duplicate-event, and stale-result tests against the actual extension lifecycle.

**Assessment:** There is meaningful defensive structure (staging, epoch checks, abort paths, save-failure handling, and reconciliation), but no basis to certify provider interoperability or race freedom from source inspection alone.

### D. Retrieval, budgets, and injection — source-traced

**Status:** Main prompt assembly traced; scene-sensitive static-cache risk remains open.

- [x] Traced active-entry selection, spoiler guard, keyword ranking, category budgets, tier rendering, static/dynamic routing, cache signatures, Cache-Lock reuse, and side-prompt construction.
- [x] Confirmed static and dynamic routing is applied to rendered tier blocks, not individual entries.
- [x] Confirmed Secrets filtering and false-belief rendering depend on the current present-character set.
- [x] Confirmed the cache signature records tier-zone settings and static tier data but not the resolved present-character set used by scene-sensitive filtering.
- [ ] Add regression tests for every tier in both routes, including route-setting changes and each mutation path.
- [ ] Resolve NM-SEC-001 before recommending Static Secrets with Cache-Lock.
- [ ] Validate token estimates against the active SillyTavern tokenizer and multilingual/long-context fixtures.

**Assessment:** NM-ARCH-001, NM-SEC-001, and NM-CACHE-001 remain valid findings. The cache issue is conditional on the Static Secrets configuration; default Secrets routing is Dynamic.

### E. WKW and epistemic integrity — source-traced

**Status:** Data model and principal code paths inspected; story-truth validation requires live fixtures.

- [x] Traced the WKW knowledge-state normalization, evidence-window validation, ledger application, roster reconciliation, source references, prompt rendering, and manual editor/import/export paths.
- [x] Confirmed the model distinguishes known, suspected, and explicitly unknown states; absence from a list is not automatically treated as explicit ignorance.
- [x] Confirmed WKW has dedicated prompt-cache invalidation and clears injected prompt text on several reconciliation failure paths.
- [ ] Run the documented live tests for rumours, mistaken beliefs, partial knowledge, corrections, staged revelations, narrator knowledge, and off-scene characters.
- [ ] Prove evidence-reference correctness after message edit/delete/swipe/reorder and after import/migration.
- [ ] Verify no cross-chat/group leakage under rapid switching and large/ambiguous rosters.

**Assessment:** The epistemic model is more deliberate than a simple known/unknown list, but correctness depends on source evidence and roster resolution. Do not infer that every knowledge claim is accurate merely because it passes structural validation.

### F. UI, lifecycle, and mobile — source-traced

**Status:** Main registration/cleanup paths inspected; full control-by-control and mobile verification incomplete.

- [x] Traced delegated document/settings UI event registration, WKW event registration/unregistration, core event registration/unregistration, ICA event registration/unregistration, and extension disable cleanup.
- [x] Confirmed ICA-generated dynamic HTML uses `escapeHtml` for user/import-derived names, IDs, URLs, aliases, and labels at the inspected render sites.
- [x] Confirmed ICA disable clears event subscriptions, decorations, pending timers, and pending upload state through its cleanup path.
- [ ] Map every visible setting/control to the persisted field and verify defaults, normalization, and reload behavior.
- [ ] Test reinitialization and disable/re-enable for duplicate handlers, observers, timers, pending promises, and detached DOM references.
- [ ] Test modals, editors, large lists, file pickers, and all controls on Android Chrome/Edge and desktop browsers.

**Assessment:** No definite XSS was established at the inspected ICA render sites. This is not a full security sign-off: every HTML sink and URL consumer still needs a complete taint review, and mobile layout/interaction has not been executed.

### G. Import/export, Lorebook, and integrations — source-traced

**Status:** Main format entry points inspected; round-trip and malformed-input matrix incomplete.

- [x] Identified package inspection for Scenario Importer/NIF, Scenario Exporter JSON, V1 backup JSON, and ICA portrait packages.
- [x] Traced WKW JSON import validation, main memory JSON export/import, Scenario Exporter import, master package preview/commit, checkpoint validation, and imported ICA asset hydration.
- [x] Traced Lorebook sync/upsert and WKW knowledge-restriction update entry points.
- [x] Traced chapter merge entry point and its separation from ordinary extraction.
- [ ] Run round-trip tests for every supported format and mixed-version package, including partial failure and rollback.
- [ ] Test duplicate Lorebook sync, external/manual edits, ownership changes, missing world-info files, and interrupted writes in SillyTavern.
- [ ] Validate ZIP central-directory edge cases, decompression-size limits, malformed PNG metadata, and oversized asset packs with adversarial fixtures.
- [ ] Verify chapter merge/split preserves original source text and stable entry provenance.

**Assessment:** Import flows contain explicit format detection, normalization, and some checkpoint validation. The audit did not prove every nested schema is validated before mutation, nor did it establish robust resource limits for hostile/oversized archives. These remain security/reliability checks, not asserted vulnerabilities.

### H. Security, reliability, and release — source-traced

**Status:** Partial source review only.

- [x] Inspected the major dynamic ICA HTML render sites and confirmed escaping at those sites.
- [x] Inspected ZIP directory parsing and PNG metadata/decompression entry points.
- [x] Inspected backend request construction and abort handling.
- [ ] Complete a repository-wide sink/source review for HTML, URLs, regexes, imported object keys, prototype-sensitive merges, and diagnostics.
- [ ] Establish explicit compressed/uncompressed size, entry-count, image-dimension, and decompression-work limits for package imports, with tests.
- [ ] Verify diagnostic/log output does not include API keys, authorization headers, or unnecessary private story text.
- [ ] Run large-chat/database stress tests beyond the existing 5,000-entry benchmark.

### 8. Consolidated findings and decisions

| ID | Finding | Severity | Evidence status | Decision |
|---|---|---|---|---|
| NM-ARCH-001 | Entry-level Static/Dynamic override is missing | High product limitation | Confirmed in defaults, UI, entry paths, and prompt router | Design before implementation |
| NM-SEC-001 | Static Secrets cache can be stale across present-character changes | High conditional safety risk | Confirmed cache-input mismatch; default route is Dynamic | Fix before recommending Static Secrets |
| NM-CACHE-001 | Dynamic Chapters/Pinned changes can force static refresh | Low | Confirmed in both apply paths | Correct with targeted tests |
| NM-ARCH-002 | Core extension is a large single-file implementation | Architecture risk, not a defect by itself | Confirmed | Map dependencies and test seams before modularization |
| NM-TEST-001 | CI lacks real browser/SillyTavern integration coverage | High release-confidence gap | Confirmed workflow limitation | Add integration gate |
| NM-PERSIST-001 | Application-level overlapping snapshot writes need deterministic coverage | Unconfirmed risk | Source-traced; no reproduction | Test; do not label as a bug yet |
| NM-IMPORT-001 | Archive/resource-limit and malformed-package matrix is incomplete | Unconfirmed security/reliability risk | Parser entry points inspected; limits not certified | Add bounded adversarial tests |
| NM-DOC-001 | Existing master checklist status conflicts with findings log on Wiki budget optimization | Documentation defect | Confirmed by document comparison | Reconcile both documents |

### 9. What this audit can and cannot certify

**Completed:** first-pass architecture map; source tracing of persistence/migration, extraction/reconciliation, WKW, backend routing, retrieval/cache, Lorebook, import/export entry points, UI/event lifecycle, and ICA cleanup; confirmation of the findings listed above.

**Not certified:** live SillyTavern prompt placement, browser DOM behavior, Android/desktop mobile layout, provider interoperability, long-running race behavior, full import/export round trips, real Lorebook ownership behavior, and story-level epistemic correctness. These require a running SillyTavern instance and controlled test chats.

Accordingly, the source audit is complete to the extent possible from repository access, but the product/runtime audit remains **partially open** until the live checks above are executed. No implementation code is changed by this report.
