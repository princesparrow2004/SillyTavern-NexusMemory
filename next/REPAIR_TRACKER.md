# Greenfield Next Repair Tracker

Branch: `greenfield-next`
Scope: repair reported issues 1–5 only in `/next/`. Never modify `main` or `archive-v1-v2`.
Rule: read this file before every repair change and update it in the same commit as the code/test change. Status values: Pending, Fixed, CI Verified.

## Status summary

| # | Item | Status | Evidence |
|---|---|---|---|
| 1 | Unified package import imports memory records and ICA assets together | CI Verified (code-level) | NIF checksum mutation fix passed runs `50215100074` and `50215131539`. Root-level records convert after original checksum validation. Actual user ZIP retest remains necessary. |
| 2 | Library reconciliation button works | CI Verified | Real resolver+store button-click regression and UI feedback passed runs `50215175573`, `50215179677`, and `50215186358`. |
| 3 | Full memory scan works for short chats | CI Verified | Two-message end-to-end scan and forced-scan concurrency regression pass. Runs `50215452351` (short-chat integration), `50216267498` (forced scan queueing) and `50216274498` (tracker update). |
| 4 | Extract Message works | CI Verified | Unified manual dialog, engine selection, range selection, selected-ID backend and bootstrap end-to-end custom-range persistence pass. Run `50216267498` passed after correcting the `ids` variable wiring defect. |
| 5 | Extraction progress shows completed / total (e.g. 1/200) | CI Verified | Accurate ingestion progress, `1 / 200` UI, failed/deferred counts, per-engine aggregation and full-transcript denominator (including skipped-user accounting) pass runs `50215583305`, `50215939614`, `50215948871`, `50215955078`, `50215961251`, and `50216445004`. |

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
- Status: **CI Verified (code-level; live ZIP retest pending)**
- Root cause found: `next/src/bootstrap.js` (`importMemory()` → `detectJsonPayload()`) normalized the NIF document by injecting package-root records before `createMemoryPackageFromScenarioNif()` verified the NIF checksum. The checksum covers the original NIF structure, so the mutation could make a valid NIF fail integrity validation while the independent ICA preview/import continued.
- Repair in current commit: pass the original canonical NIF object unchanged into `createMemoryPackageFromScenarioNif()`. That converter owns root-level-vs-document-level record selection after checksum verification.
- Regression coverage: `next/tests/memory-package.test.js` now proves that injecting root records into `document.records` before validation invalidates the checksum, while passing the untouched NIF converts and imports successfully.
- Repair commits: `45e69c57e388c6bedb43ad1579c2069dbe209930` (bootstrap preserves original NIF structure), `c2aaf278b9890cc035b4af1991ceb40be72c65ad` (checksum-mutation regression test).
- CI: run `50215100074` passed for bootstrap fix; run `50215131539` passed for regression test.
- Confirmed prior repair: root-level NIF record fallback exists in `next/src/bootstrap.js` (`importMemory()` → `detectJsonPayload()`) and `next/src/application/interchange/memory-package.js` (`createMemoryPackageFromScenarioNif()`).
- Relevant exact locations:
  - `next/src/bootstrap.js` — `importMemory()`, ZIP NIF candidate selection, `performImport()`, `icaImportPanel.openMasterZipPreview()`.
  - `next/src/ui/ica-import-panel.js` — `openMasterZipPreview()`, preview confirmation/import handler.
  - `next/src/application/interchange/memory-package.js` — `createMemoryPackageFromScenarioNif()`, `previewMemoryPackage()`, `importMemoryPackage()`.
  - `next/src/persistence/indexeddb-memory-store.js` — `saveDocument()` / `loadDocument()`.
- Existing prior CI: run `50213589025` passed for root-level NIF fallback test commit `f71e60caad4dbb0f7ff887357d27611650264200`.
- Remaining verification: retest the user's original ZIP in SillyTavern. The CI test proves checksum integrity and root-record conversion but is not a full browser ZIP/ICA end-to-end fixture.

### R3 — Library reconciliation action does not work
- Status: **CI Verified**
- Root cause: `next/src/ui/memory-dashboard.js` (`mount()` reconciliation button listener) used `void this._reconcileDuplicateEntities()` without a rejection handler and exposed results only through the debug-only `onStatus` callback. Failures were therefore unhandled/invisible, and zero-match completion appeared to be a dead button.
- Repair: `mount()` now disables the action while running and displays running, completed/no-match, and failure messages in an accessible live status element. `_reconcileDuplicateEntities()` returns its merge count and reports zero merges explicitly.
- Regression test: `next/tests/memory-dashboard.test.js` clicks the actual Library button with the real `EntityIdentityResolver`, then verifies persisted merge, merged evidence, visible status and restored button state.
- Repair commits: `db8e5052a77257b023878c6f491d6a80679631c3` (visible action feedback), `ff415f36111c3abb093f0a4c271f0200bf2a3d9c` (real resolver persistence test).
- CI: runs `50215175573`, `50215179677`, and `50215186358` passed.
- Exact locations:
  - `next/src/ui/memory-dashboard.js` — mount button listener and `_reconcileDuplicateEntities()`.
  - `next/src/application/reconciliation/entity-identity-resolver.js` — `reconcileDuplicates()`.
  - `next/src/persistence/indexeddb-memory-store.js` — `loadDocument()` / `saveDocument()`.

### R4 — Full memory scan fails on short chats
- Status: **CI Verified**
- CI: two-message bootstrap scan passed run `50215452351`; forced-scan concurrency regression passed run `50216267498`; tracker commit passed run `50216274498`.
- Additional root cause found: `next/src/application/ingestion/ingestion-service.js` (`ingest()`) deduplicated every same-scope call by returning the current promise, ignoring `forceFullScan` and selected-message options. If an automatic incremental job was active when the user requested a full scan, the manual request silently reused the narrower job. The same collision existed in `WkwIncrementalEngine.run()` for forced/manual selected-range runs.
- Repair: forced full scans and explicit selected-message runs now wait for the active same-scope operation to finish, then execute their own requested run. Ordinary incremental duplicate calls still share the in-flight promise.
- Investigation: no short-chat limit was found in `IngestionPlanner.plan()` or `IngestionService.ingest()`. The durable job path is structurally valid, but the Settings action previously hid per-message failures in `result.failed` behind a generic completed label.
- Repair: `next/src/bootstrap.js` (`runDurableJob()`) now summarizes extracted, failed and deferred messages. `next/tests/bootstrap.test.js` exercises a two-message scan through bootstrap, raw generation, extraction, reconciliation and IndexedDB persistence.
- Exact locations:
  - `next/src/bootstrap.js` — `runDurableJob()`, registration of `ingestion` job, Settings action `fullScan`.
  - `next/src/application/jobs/durable-job-runner.js` — `enqueue()`, `runAvailable()`, `runNext()`.
  - `next/src/application/ingestion/ingestion-service.js` — `ingest()`, `_run()`, `IngestionPlanner.plan()`.
  - `next/src/platform/sillytavern/read-only-adapter.js` — `getTranscriptSnapshot()`.
  - `next/src/application/extraction/structured-memory-extractor.js` — `extract()`.
- Regression coverage: `next/tests/bootstrap.test.js` covers a two-message full scan; `next/tests/ingestion-service.test.js` covers a forced scan queued behind incremental ingestion and per-message progress success/failure. First CI pass found a test expectation omission for the terminal progress event; corrected in `b3714cd`.

### R5 — Extract Message action does not work; accurate progress required
- Status: **CI Verified**
- CI: manual extraction dialog/range UI passed run `50215864145`; selected-range end-to-end test plus ID wiring fix passed run `50216267498`; WKW selected-range regression passed run `50215944207`.
- Latest end-to-end test exposed and fixed a bootstrap wiring typo: `runManualExtraction()` created the selected ID list as local variable `ids` but referenced an undefined `selectedMessageIds` identifier for Dynamic Wiki/Character States and total progress. Both paths now use the selected `ids` array.
- Manual range backend: `next/src/application/ingestion/ingestion-service.js` now accepts explicit selected message IDs, bypasses prior processed-state for those selected messages, and suppresses unrelated deletion reconciliation during a bounded manual selection. `next/src/application/extraction/structured-memory-extractor.js` accepts an enabled-category filter. `next/src/application/extraction/wkw-incremental-engine.js` accepts selected message IDs while retaining bounded contextual windows.
- Progress root cause: `next/src/application/ingestion/ingestion-service.js` had no per-message progress callback and `next/src/ui/settings-panel.js` had no progress UI. The initial denominator used only eligible assistant candidates; it now uses the full transcript count for full scans and the explicit selected-range count for manual runs, while separately reporting skipped user messages.
- Repair: `IngestionService._run()` emits completed/attempted/total/failed/deferred progress; `SettingsPanel.setExtractionProgress()` renders a live bar and `completed / total extracted` label; bootstrap connects the callback.
- Exact locations:
  - `next/src/bootstrap.js` — current action registration and extraction wiring.
  - `next/src/application/ingestion/ingestion-service.js` — per-message loop in `_run()`.
  - `next/src/application/extraction/structured-memory-extractor.js` — `extract()`.
  - `next/src/ui/memory-dashboard.js` and `next/src/ui/settings-panel.js` — user-facing action/progress display.
- `next/src/ui/settings-panel.js` (`_openManualExtractionDialog()`) provides one Manual Memory Extraction dialog with All, Dynamic Wiki, Character States, WKW and custom engine selection; First N, Last N and custom inclusive ranges; and Start Extraction. `next/src/bootstrap.js` (`runManualExtraction()`) orchestrates category-filtered ingestion and bounded WKW processing while isolating engine failures. `next/src/application/extraction/wkw-incremental-engine.js` forces explicitly selected messages through even if the WKW checkpoint already marked them processed; progress aggregation counts successful and failed engine/message work rather than claiming every selected message succeeded.

## Commit log
- `43033fd` — host event bridge lifecycle fix.
- `bfe8222` — host event bridge regression test; CI Verified.
- `45e69c5` — preserve original NIF structure through checksum validation; CI Verified (run `50215100074`).
- `c2aaf27` — NIF checksum mutation regression; CI Verified (run `50215131539`).
- `db8e505` / `ff415f3` — Library reconciliation feedback and integration test; CI Verified (runs `50215175573`, `50215179677`, `50215186358`).
- `b3714cd` — correct terminal progress-event expectation; CI Verified (run `50215583305`).
- `150e2cc` / `0df3776` / `bcb4ac7` / `9f6fd05` — selected WKW reprocessing and manual extraction progress aggregation; CI Verified (runs `50215939614`, `50215944207`, `50215948871`, `50215955078`, `50215961251`).
- `b4c6074` / `808086f` / `a6f2f2f` — queue forced full scans and selected-range jobs behind active same-scope work; CI Verified (run `50216267498`).
- `3ca1985` / `90b9822` — manual selected-range integration test and selected-ID variable correction; CI Verified (run `50216267498`).
- `3cdb146` — tracker status update; CI Verified (run `50216274498`).
- `c14603d` / `b0a21da` / `14680bb` / `e3a0c5c` — progress denominator reflects all transcript messages during full scans and reports policy-skipped user messages separately; CI Verified (run `50216445004`).
- `18f7e35` — final repair tracker update; CI Verified (run `50216450535`).
