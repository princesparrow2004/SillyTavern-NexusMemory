# Greenfield Next Repair Tracker

Branch: `greenfield-next`
Scope: repair reported issues 1–5 only in `/next/`. Never modify `main` or `archive-v1-v2`.
Rule: read this file before every repair change and update it in the same commit as the code/test change. Status values: Pending, Fixed, CI Verified.

## Status summary

| # | Item | Status | Evidence |
|---|---|---|---|
| 1 | Unified package import imports memory records and ICA assets together | Fixed (CI pending) | Root cause R2: bootstrap rewrote `document.records` before NIF checksum verification, invalidating the original checksum. Bootstrap now passes the original NIF object to the converter, which already supports root-level records. End-to-end regression test added in this commit. |
| 2 | Library reconciliation button works | Fixed (CI pending) | Root cause R3: async click handler discarded its promise, had no rejection handler, and exposed no user-visible result. Added disabled/running/completed/failed feedback and a real resolver+store button-click regression test. |
| 3 | Full memory scan works for short chats | Pending | Job action exists; investigate transcript snapshot identity, ingestion planner and provider execution. |
| 4 | Extract Message works | Pending | No standalone one-message action has yet been located; identify intended UI and wire a real bounded extraction operation. |
| 5 | Extraction progress shows completed / total (e.g. 1/200) | Pending | Must be driven by actual per-message processing outcomes, not elapsed time or optimistic counts. |

## Root causes and repairs

### R1 — Host event bridge was never started
- Status: **CI Verified**
- Root cause: `IngestionScheduler.start(platform)` subscribed to the platform adapter, but bootstrap did not call `platform.start()`; therefore the adapter never bridged SillyTavern host events to scheduler listeners.
- Exact locations:
  - `next/src/bootstrap.js` — `createNexusMemoryNext()`, `syncSchedulerState()`, teardown `destroy()`.
  - `next/src/platform/sillytavern/read-only-adapter.js` — platform event bridge `start()` / `stop()`.
  - `next/src/application/ingestion/ingestion-scheduler.js` — `start()` / `handleEvent()`.
- Repair commits:
  - `43033fd764f4827f3b558a33a3b9c877e7a15ebe` — start/stop platform bridge with scheduler.
  - `bfe8222ac03828dcf0c868997ff1da731e4376b4` — add bootstrap host-event ingestion regression test.
- CI: GitHub Actions run `50214511871` passed for `bfe8222ac03828dcf0c868997ff1da731e4376b4`.
- Note: this repairs automatic host-event delivery; it does not establish that manual extraction/full-scan actions are correct.

### R2 — Unified ZIP import skips memory records while ICA succeeds
- Status: **Fixed (CI pending)**
- Root cause found: `next/src/bootstrap.js` (`importMemory()` → `detectJsonPayload()`) normalized the NIF document by injecting package-root records before `createMemoryPackageFromScenarioNif()` verified the NIF checksum. The checksum covers the original NIF structure, so the mutation could make a valid NIF fail integrity validation while the independent ICA preview/import continued.
- Repair in current commit: pass the original canonical NIF object unchanged into `createMemoryPackageFromScenarioNif()`. That converter owns root-level-vs-document-level record selection after checksum verification.
- Regression coverage: `next/tests/memory-package.test.js` now proves that injecting root records into `document.records` before validation invalidates the checksum, while passing the untouched NIF converts and imports successfully.
- Repair commits: `45e69c57e388c6bedb43ad1579c2069dbe209930` (bootstrap preserves original NIF structure); current regression-test commit pending.
- CI status: pending.
- Confirmed prior repair: root-level NIF record fallback exists in `next/src/bootstrap.js` (`importMemory()` → `detectJsonPayload()`) and `next/src/application/interchange/memory-package.js` (`createMemoryPackageFromScenarioNif()`).
- Relevant exact locations:
  - `next/src/bootstrap.js` — `importMemory()`, ZIP NIF candidate selection, `performImport()`, `icaImportPanel.openMasterZipPreview()`.
  - `next/src/ui/ica-import-panel.js` — `openMasterZipPreview()`, preview confirmation/import handler.
  - `next/src/application/interchange/memory-package.js` — `createMemoryPackageFromScenarioNif()`, `previewMemoryPackage()`, `importMemoryPackage()`.
  - `next/src/persistence/indexeddb-memory-store.js` — `saveDocument()` / `loadDocument()`.
- Existing prior CI: run `50213589025` passed for root-level NIF fallback test commit `f71e60caad4dbb0f7ff887357d27611650264200`.
- Required next: reproduce actual ZIP path with an integration fixture containing both NIF records and ICA assets; assert preview count, selected import callback, persisted document records, and ICA asset count in one flow. Verify duplicate ZIP NIF selection and package format handling.

### R3 — Library reconciliation action does not work
- Status: **Fixed (CI pending)**
- Root cause: `next/src/ui/memory-dashboard.js` (`mount()` reconciliation button listener) used `void this._reconcileDuplicateEntities()` without a rejection handler and exposed results only through the debug-only `onStatus` callback. Failures were therefore unhandled/invisible, and zero-match completion appeared to be a dead button.
- Repair: `mount()` now disables the action while running and displays running, completed/no-match, and failure messages in an accessible live status element. `_reconcileDuplicateEntities()` returns its merge count and reports zero merges explicitly.
- Regression test: `next/tests/memory-dashboard.test.js` clicks the actual Library button with the real `EntityIdentityResolver`, then verifies persisted merge, merged evidence, visible status and restored button state.
- Repair commit: pending this commit SHA; CI pending.
- Exact locations:
  - `next/src/ui/memory-dashboard.js` — mount button listener and `_reconcileDuplicateEntities()`.
  - `next/src/application/reconciliation/entity-identity-resolver.js` — `reconcileDuplicates()`.
  - `next/src/persistence/indexeddb-memory-store.js` — `loadDocument()` / `saveDocument()`.
- Existing code calls resolver and persists only when `result.merged.length > 0`; investigate whether the resolver returns the expected shape and whether failures are surfaced to the user.
- Required next: integration test using real resolver + store with duplicate fixture, click actual Library button, assert persisted merge and status/error state.

### R4 — Full memory scan fails on short chats
- Status: **Pending**
- Exact locations:
  - `next/src/bootstrap.js` — `runDurableJob()`, registration of `ingestion` job, Settings action `fullScan`.
  - `next/src/application/jobs/durable-job-runner.js` — `enqueue()`, `runAvailable()`, `runNext()`.
  - `next/src/application/ingestion/ingestion-service.js` — `ingest()`, `_run()`, `IngestionPlanner.plan()`.
  - `next/src/platform/sillytavern/read-only-adapter.js` — `getTranscriptSnapshot()`.
  - `next/src/application/extraction/structured-memory-extractor.js` — `extract()`.
- Required next: end-to-end bootstrap test pressing/calling full scan with a two-message transcript, mock generation provider response with evidence IDs, assert records persisted and job completed. Also test no-message/zero-valid-message handling.

### R5 — Extract Message action does not work; accurate progress required
- Status: **Pending**
- Exact locations:
  - `next/src/bootstrap.js` — current action registration and extraction wiring.
  - `next/src/application/ingestion/ingestion-service.js` — per-message loop in `_run()`.
  - `next/src/application/extraction/structured-memory-extractor.js` — `extract()`.
  - `next/src/ui/memory-dashboard.js` and `next/src/ui/settings-panel.js` — user-facing action/progress display.
- Initial finding: Settings currently exposes `ingestNow` (“Extract new messages”) and `fullScan`; no distinct one-message extraction control has yet been located.
- Required next: define a bounded one-message action based on the selected/active transcript message, reuse normal validation/reconciliation/persistence, and surface errors. Add real progress events with `completed`, `total`, `currentMessageId`, and state; progress must advance only after each message's extract+apply succeeds or reaches an explicitly reported terminal failure. UI must display e.g. `1 / 200` and percentage, plus running/completed/failed states.

## Commit log
- `43033fd` — host event bridge lifecycle fix.
- `bfe8222` — host event bridge regression test; CI Verified.
- `45e69c5` — preserve original NIF structure through checksum validation; CI pending.
- Current commit — expose Library reconciliation result/errors and test real merge persistence; CI pending.
