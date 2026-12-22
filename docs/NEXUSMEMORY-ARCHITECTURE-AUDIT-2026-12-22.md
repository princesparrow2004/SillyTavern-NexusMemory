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
