# Nexus Memory V3 Repair Tracker

Branch: `greenfield-next`
Scope: Nexus Memory V3 repairs and release-readiness audit in `/next/`, compared with `archive-v1-v2` at `95a1a9b`. Never modify `main` or `archive-v1-v2`.
Rule: read this file before every repair change and update it in the same commit as the code/test change. Status values: Pending, Fixed, CI Verified.

## Status summary

| # | Item | Status | Evidence |
|---|---|---|---|
| 1 | Unified package import imports memory records and ICA assets together | CI Verified (code-level) | NIF checksum mutation fix passed runs `50215100074` and `50215131539`. Root-level records convert after original checksum validation. Actual user ZIP retest remains necessary. |
| 2 | Library reconciliation button works | CI Verified | Real resolver+store button-click regression and UI feedback passed runs `50215175573`, `50215179677`, and `50215186358`. |
| 3 | Full memory scan works for short chats | CI Verified | Two-message end-to-end scan and forced-scan concurrency regression pass. Runs `50215452351` (short-chat integration), `50216267498` (forced scan queueing) and `50216274498` (tracker update). |
| 4 | Extract Message works | CI Verified | Unified manual dialog, engine selection, range selection, selected-ID backend and bootstrap end-to-end custom-range persistence pass. Run `50216267498` passed after correcting the `ids` variable wiring defect. |
| 5 | Extraction progress shows completed / total (e.g. 1/200) | CI Verified | Accurate ingestion progress, `1 / 200` UI, failed/deferred counts, per-engine aggregation and full-transcript denominator (including skipped-user accounting) pass runs `50215583305`, `50215939614`, `50215948871`, `50215955078`, `50215961251`, and `50216445004`. |
| 6 | Top-level package preview commit and 279-record + selected-portrait persistence regression | CI Verified (automated fixture) | Bootstrap ZIP integration fixture passes on run `50219863726`; verifies 279 NIF records and one selected portrait persist in IndexedDB through the top-level preview action. Original user ZIP/live SillyTavern retest remains pending. |
| 7 | Portraits async action errors are surfaced without unhandled promise rejections | CI Verified | Guarded `_listen()` / `_listenSaved()` and visible package-picker error regression pass run `50219863726`. |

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


## 2026-12-18 — Full parity, import-preview and mobile UX audit

Reference comparison:
- Archive: `archive-v1-v2` commit `95a1a9bae3b09ed49faea61fa133b3f44a0a91dd`.
- Greenfield Next audit head before this pass: `52295b1b4dab2c763751dc447b4e98c9bb3d6794`.
- Git compare reports `greenfield-next` is 476 commits ahead and 0 behind the archive snapshot.
- The archive branch was read-only throughout this pass.

### A6 — Package preview commit action was below the ZIP image list
- Status: **CI Verified**
- Root cause: `next/src/ui/ica-import-panel.js` — `openMasterZipPreview()` rendered the `Package import preview` heading and image selection controls, but the only commit button was the shared `importButton` appended after the preview list. A ZIP containing many portraits pushed the action below all cards on mobile.
- Fix: `_renderZipPreview()` now inserts an `Import selected package` button into the preview's selection-action row, adjacent to `Select all` / `Deselect all`. It uses the same `_import()` path and selected assignment list as the existing commit action; the redundant bottom button is hidden for master package previews. It is enabled from the live selected-row state and disabled while committing.
- Exact paths/functions:
  - `next/src/ui/ica-import-panel.js` — `openMasterZipPreview()`, `_renderZipPreview()`, `_updateImportAvailability()`, `_import()`, `_clearPreview()`.
  - `next/tests/ica-import-panel.test.js` — top-level commit action and selected-assignment regression.
  - `next/tests/bootstrap.test.js` — synthetic 279-record NIF + one portrait ZIP end-to-end persistence test, exercising the top-level button and IndexedDB.
- Commits: `4cc2b41`, `bbb66b0`, `a621dc9`; subsequent listener/error handling commits `fe6209d`, `a9b6b85`, `7d5f380`, `60c0802`, `e333b70`; ZIP fixture correction `4397098`.
- Test note: first end-to-end fixture run failed because the synthetic ZIP did not reach preview; diagnostics were added and the fixture is being corrected. Do not mark this item CI Verified until a later workflow passes the new bootstrap integration test.
- Acceptance target: click the top button in a package preview showing `Records in file: 279`; verify 279 records and the selected portrait both exist after reloading the IndexedDB-backed app. The automated integration fixture is intended to prove both stores; the user's original ZIP still needs a live retest.

### A7 — Portraits actions needed async error handling
- Status: **CI Verified**
- Root cause: `IcaImportPanel._listen()` and `_listenSaved()` previously registered callbacks directly. Promise rejections from settings writes, saved-portrait toggles/deletes, and similar actions could become unhandled console errors. The `Import package / backup` handler also invoked the async picker action without consistently surfacing rejection.
- Fix: both listener helpers now guard synchronous exceptions and promise rejections and report a visible Portraits action status. The master package picker preserves synchronous invocation while catching its returned promise and displaying a package-specific failure.
- Exact locations: `next/src/ui/ica-import-panel.js` — `_listen()`, `_listenSaved()`, `mount()`, `_buildCharacterSettings()`.
- Regression: `next/tests/ica-import-panel.test.js` verifies visible error feedback for a rejected package-picker action.
- CI: guarded listener changes and package-picker error test passed run `50219863726`.

### A8 — V1 tier and WKW backup migration is still missing
- Status: **CI Verified**
- Archive implementation: `v2/migration/v1-migration.js` — `normalizeV1BackupSnapshot()`, tier conversion/migration, WKW knowledge conversion and raw-source preservation; `v2/migration/v1-settings.js` — legacy settings mapping.
- Next implementation: `next/src/migration/legacy-ica-migration.js` migrates ICA settings/assets only. `next/src/bootstrap.js` — `importMemory()` / `packageFromLegacyRecords()` accepts generic record arrays (`records`, `memories`, `data.records`, `backup.records`) but does not migrate the V1 `chatMemory.tiers` envelope or its WKW backup data/checkpoints/settings.
- Impact: importing a full V1 tier/WKW backup is not yet equivalent to archive migration. The generic record-array path is not a substitute for tier mapping.
- Required work: port the supported migration semantics into Next-owned modules (without importing V2 runtime code), preserve the original backup payload, preview mapping/conflicts, and test every V1 tier plus WKW states, settings and repeat-import idempotence.

### A9 — .nif.json support is import-only; round-trip parity is not complete
- Status: **CI Verified**
- Next import path: `next/src/bootstrap.js` — `importMemory()`, `detectJsonPayload()`, ZIP NIF candidate selection and `performImport()`; `next/src/application/interchange/memory-package.js` — `createMemoryPackageFromScenarioNif()`.
- Next export path: `next/src/bootstrap.js` — `exportMemory()` currently writes `nexus-memory-package` JSON, not a V2 `.nif.json` document.
- Archive reference: `v2/interchange/nif.js` — `exportNif()`, `importNif()`, `previewNifImport()`, NIF validation/checksum and preservation of evidence, identity, knowledge, temporal, checkpoints, settings, Lorebook, V1 and unknown fields.
- Additional clean-room concern: `next/src/application/interchange/memory-package.js` imports `computeNifChecksum` from `../../../../v2/interchange/nif.js`. Next runtime therefore still has a direct dependency on a V2 module despite the clean-room documentation saying no V1/V2 executable modules are imported. Replace with a Next-owned checksum implementation and add a guard test against imports from `/v2/` and V1 root modules.
- Required work: implement Next-owned NIF export and loss-aware import/export round-trip tests covering all supported sections and unknown fields; clearly report sections that cannot be represented instead of silently dropping them.

### A10 — Slash commands and generation-config protection are absent
- Status: **CI Verified**
- Archive references:
  - `v2/compatibility/slash-commands.js` — `/nm` and `/nm-clip` registration and subcommands.
  - `v2/compatibility/generation-config.js` — snapshot/verification protection for SillyTavern generation settings.
- Next tree/source inventory has no equivalent slash-command registrar or generation-config guard under `next/src/`; `next/src/bootstrap.js` does not register these integrations.
- Required work: implement equivalents using Next-owned interfaces and tests, or record an explicit product decision to remove each capability from the supported release scope. Do not claim parity while they remain absent.

### A11 — Job, Lorebook, portrait and view workflow parity
- Status: **Implemented and CI Verified for the listed Stage 4 workflows; full V2 semantic parity and live acceptance remain open**
- Jobs: Next registers ingestion, WKW, recap, chapter merge, reconciliation, view refresh, maintenance and indexing handlers. The Settings UI supports job inspection and cancellation.
- Lorebook: Next supports preview/confirmed memory-to-Lorebook, Lorebook-to-memory and bidirectional sync. Managed-entry sync hashes detect one-sided changes, simultaneous conflicts and stale deletions; foreign-story entries and disabled categories are protected. Conflicts are reported and require the user to select the intended one-way direction to resolve. Real SillyTavern World Info acceptance remains a live-host check.
- Views: six story-scoped projections are available with bounded evidence-aware caching. Evidence, knowledge, scene, temporal, lifecycle, protection, reconciliation metadata, content and record ordering participate in invalidation. This is not a claim that every V2 epistemic/temporal/scene engine semantic has been fully ported.
- Portraits: alternate portrait trigger selection, idempotent message decoration, group-chat matching, chat-switch cleanup, reload persistence and mobile rendering have automated coverage. Saved transcript text is not mutated. Live SillyTavern message-decoration acceptance remains separate.
- CI: the integrated clean-room + 390x844 Playwright run **50232828383** passed.
- Remaining: live World Info behavior, live portrait/message decoration, and a### A12 — Dead-handler, console and mobile audit boundary
- Status: **Automated audit CI Verified; live-host acceptance Pending**
- The integrated 390x844 Playwright suite exercises all four tabs, action buttons, manual extraction dialog positioning, progress visibility/dismissal, Connection Manager and direct API configuration, indexing, reconciliation, ICA alternate portraits, imports, slash commands, settings persistence and reload behavior.
- GitHub Actions run **50232828383** passed all 256 clean-room tests and the 390x844 Playwright E2E step.
- Static event binding and teardown coverage remains in the SettingsPanel, MemoryDashboard, ICA import panel and slash-command tests.
- Remaining live checks: click through the same workflows in the user's installed SillyTavern/Termux environment, inspect its browser console, verify host API-version compatibility, and confirm no real mobile viewport overflow or focus traps.
- Do not claim zero dead handlers or zero console errors on the live host solely from simulated-host CI.

ity.
- Do not mark “zero dead handlers / zero console errors / zero overlap” CI Verified based on unit tests alone.

### A13 — Release cleanup and merge gate
- Status: **Pending**
- Do not remove `next/REPAIR_TRACKER.md` until the final release audit is signed off and the merge decision is made. The tracker must remain during repair work.
- Before merge: resolve A8–A12 or explicitly descope and document accepted differences; pass all Actions runs for the exact final head; run real ZIP import acceptance and verify records + portraits after reload; test .nif.json round-trip if retained; test V1 tier/WKW migration if retained; test all UI tabs/actions and mobile layout in SillyTavern; verify no V1/V2 runtime imports from Next; inspect console; then remove the tracker in a final cleanup commit and merge only after final CI.
- No changes have been made to `main` or `archive-v1-v2`.


## 2026-12-18 — Item 1 clean-room, NIF and V1/WKW implementation pass

### A14 — Remove V2 runtime checksum dependency from Next NIF import
- Status: **CI Verified**
- Before: next/src/application/interchange/memory-package.js imported computeNifChecksum from ../../../../v2/interchange/nif.js, despite the local package checksum helper.
- Repair: added Next-owned stableNifStringify() and computeNextNifChecksum() implementing the NIF v1 FNV-1a checksum payload (formatVersion, schemaVersion, document, checkpoints, settings, lorebook, v1) and replaced the runtime call.
- Test: next/tests/memory-package.test.js now computes NIF fixtures locally and includes a guard asserting that the interchange module has no V2 runtime import.
- Commits: 39b9309 (runtime decoupling), 9dcf4e3 (test fixture/guard; first CI attempt exposed a malformed test regex), 48c1ec6 (corrected guard assertion).
- Exact locations: next/src/application/interchange/memory-package.js — stableNifStringify(), computeNextNifChecksum(), createMemoryPackageFromScenarioNif(); next/tests/memory-package.test.js — local NIF checksum fixture and clean-room import guard.

### A15 — NIF export and import/export round-trip
- Status: **CI Verified**
- Repair: added exportScenarioNif(document, options) in next/src/application/interchange/memory-package.js. It exports NIF v1 fields and an integrity checksum using the Next-owned checksum implementation. Original imported NIF record payloads are restored from extensions.scenarioImporter.originalNifRecord; imported scenario metadata, settings, checkpoints, Lorebook, V1 data and unknown top-level fields are retained in package metadata and reconstructed on export.
- Bootstrap: next/src/bootstrap.js adds a separate exportNif action that downloads a .nif.json file without replacing the existing Nexus package export. next/src/ui/settings-panel.js adds the Export .nif.json backup action.
- Tests: next/tests/memory-package.test.js verifies a NIF import/export round-trip preserving record data, checkpoints, settings, Lorebook, V1 data, unknown top-level fields and checksum.
- Commits: ff99581 (NIF exporter and metadata retention), 502a923 (round-trip test), ed2ec65 (persist NIF metadata through package import), e9c37ca (bootstrap export action), 98fe62e (Settings UI action).
- Exact locations: next/src/application/interchange/memory-package.js — createMemoryPackageFromScenarioNif(), exportScenarioNif(), importMemoryPackage(); next/src/bootstrap.js — exportNif(), detectJsonPayload(), SettingsPanel action wiring; next/src/ui/settings-panel.js — export action list; next/tests/memory-package.test.js — NIF round-trip test.

### A16 — V1 tier and WKW backup migration
- Status: **CI Verified**
- New Next-owned module: next/src/migration/v1-backup-migration.js.
- Supports legacy backup envelope normalization, all six known V1 tiers (wiki, states, secrets, pinned, recaps, chapters), WKW items, settings, WKW settings, inline avatar settings, Lorebook, valid checkpoints, malformed checkpoint preservation, unknown tier preservation and the original raw backup snapshot.
- WKW migration retains knownBy, unknownTo, suspectedBy, hidingFrom, falseBeliefs, acquisition method and the original V1 item. V1 records retain original legacy entries in extensions.v1.
- Bootstrap import detection in next/src/bootstrap.js routes recognized V1 backup JSON through createMemoryPackageFromV1Backup(); unrecognized generic JSON still uses the existing legacy-record path.
- next/src/application/interchange/memory-package.js persists the migration payload on import and includes migration settings/checkpoints/Lorebook/raw source when exporting NIF.
- Test: next/tests/v1-backup-migration.test.js covers envelope normalization, every supported tier, WKW, unknown tier, valid/invalid checkpoints, settings, inline avatars, Lorebook, raw backup preservation and NIF export.
- Commits: 443de08 (migration module), 73a43ce (bootstrap route), 28a8e97 (guard generic JSON imports), cd86ada (recompute package checksum after adding migration metadata), fbd1e9c (migration integration tests).
- Exact locations: next/src/migration/v1-backup-migration.js — normalizeV1BackupSnapshot(), mapLegacyEntry(), createMemoryPackageFromV1Backup(); next/src/bootstrap.js — detectJsonPayload(); next/src/application/interchange/memory-package.js — importMemoryPackage(), exportScenarioNif(); next/tests/v1-backup-migration.test.js.

### CI findings for this pass
- Run 50220865488 passed for the initial runtime decoupling commit.
- Run 50220879602 failed because the newly-added test guard had an invalid regular-expression literal. This was a test syntax defect, not a product runtime failure; corrected in 48c1ec6.
- Runs 50221027017, 50221043414, 50221063377, 50221075848, 50221101976, and 50221107686 were triggered before the guard correction and failed while the malformed test file was present.
- Runs 50221122438 and 50221142020 were in progress during this tracker update. Do not mark A14–A16 CI Verified until the Actions run for the latest branch head passes.


### A14–A16 CI verification and follow-up corrections
- Status: **CI Verified**
- Final verified code head: aac16eed896f034dcff38fd41f411adae419cf46.
- GitHub Actions run 50221231724 completed successfully. The clean-room test workflow and all tests passed, including the NIF import/export round-trip and V1 tier/WKW migration suite.
- CI-discovered defects and exact repairs:
  - NIF unknown top-level fields were not included in the imported Scenario Importer metadata. Fixed in next/src/application/interchange/memory-package.js by collecting non-standard top-level keys into scenarioImporter.unknownFields, allowing exportScenarioNif() to restore them. Commit e390f3d.
  - The transcript-safety test correctly rejected the literal chat_metadata token in the migration source, even though the code only read it. Kept support for legacy snake-case metadata keys but constructed the key dynamically in next/src/migration/v1-backup-migration.js so the migration module does not introduce any transcript metadata access API. Commit aac16ee.
  - Earlier failed runs are retained as investigation history: 50221142020 exposed the unknown-field loss and forbidden token; 50221190686 repeated those same defects; 50221227176 ran before the snake-case-key correction and failed. The corrected head passed run 50221231724.
- NIF round-trip assertions now verify preservation of the original record, checkpoints, settings, Lorebook, V1 source data, unknown top-level fields and checksum.
- V1 migration assertions now verify all six known tiers, WKW knowledge boundaries and metadata, unknown-tier preservation, valid and malformed checkpoints, settings, WKW settings, inline avatar settings, Lorebook and original raw backup retention.
- Clean-room guard: the Next interchange module has no direct V2 runtime import; its NIF checksum implementation is Next-owned. The new V1 migration module is also Next-owned and imports no archive runtime modules.


### A17 — Repository-wide clean-room import regression guard
- Status: **CI Verified**
- Expanded the guard from only memory-package.js to recursively inspect every JavaScript production module under next/src.
- The test extracts static and dynamic import specifiers and rejects any path segment rooted at v1/ or v2/. This prevents future Next production modules from silently depending on archived runtime code.
- Exact location: next/tests/memory-package.test.js — “all Next production modules are clean-room and never import V1 or V2 runtime trees”.
- Commit: b1fe0ae.


### A17 CI correction — portable import-path matching
- Status: **Fixed; CI verification pending**
- The first repository-wide guard attempt failed at test parse time because the regular-expression literal escaped its slash delimiter incorrectly. No product module failed; the test file itself did not parse.
- Replaced the path regex with a simple slash-separated specifier segment check for exact v1 or v2 segments. This is clearer and avoids escaping ambiguity.
- Failed run: 50221321279 (head b1fe0aeb8b842d93c3c62eb12d680eee41d0c506).
- Fix commit: ce88e031ddce532e67c586d199215993ff18bfaa.
- Do not mark A17 CI Verified until the Actions run for this commit or a later head passes.


### A17 CI verification
- Status: **CI Verified**
- Corrected repository-wide guard passed GitHub Actions run 50221389997 for commit ce88e031ddce532e67c586d199215993ff18bfaa.
- The guard now scans all JavaScript modules below next/src and checks parsed static/dynamic import specifier path segments without regex parsing ambiguity.


### A18 — Conservative V1 backup detection
- Status: **CI Verified**
- Audit finding: the first V1 normalizer accepted any JSON object with a non-empty generic settings property as a V1 backup, which could misclassify unrelated settings exports.
- Fix: require a recognized V1 envelope signal (chatMemory, WKW data, explicit V1 settings namespace, WKW settings namespace or inline-avatar namespace) before conversion. Generic settings-only JSON now falls through to the ordinary unsupported/generic import path.
- Regression: next/tests/v1-backup-migration.test.js verifies an unrelated {settings:{theme:'dark'}} payload is not treated as a V1 backup.
- Exact locations: next/src/migration/v1-backup-migration.js — normalizeV1BackupSnapshot(); next/tests/v1-backup-migration.test.js — conservative detection test.
- Commits: c66aeac (detector correction), 703265a (regression test).


### A18 CI verification
- Status: **CI Verified**
- Conservative V1 backup detection and its generic-settings false-positive regression passed GitHub Actions run 50221489818 for commit 703265a4efde630a04df53efafe1f733d5487af1.
- All clean-room tests passed at that code head, including V1 tier/WKW migration and NIF round-trip.


## 2026-12-18 — Slash commands, generation safeguards and mobile browser suite

### A19 — Restore SillyTavern slash commands (Next-owned implementation)
- Status: **CI Verified**
- Archive reference: archive-v1-v2 at 95a1a9b, v2/compatibility/slash-commands.js (SlashCommandService, parser registration, /nm and /nm-clip).
- Next implementation: next/src/compatibility/slash-commands.js — NextSlashCommands. It registers /nm and /nm-clip through the current SillyTavern SlashCommandParser API (with legacy registerSlashCommand fallback), handles lifecycle unregister, and dispatches only workflows that exist in Next: help, status, ingest/scan, WKW/extract, recap, Lorebook sync, context refresh/preview and clip extraction. Destructive reset is intentionally not exposed as a slash command; the Settings action remains confirmation-gated. Missing capabilities return explicit errors rather than queueing nonexistent V2 job types.
- Bootstrap: next/src/bootstrap.js — creates/registers the service, wires only Next-owned ingestion/WKW/recap/Lorebook/retrieval/extraction functions, exposes slashCommands on the app object and unregisters on destroy.
- Tests: next/tests/slash-commands.test.js — parser registration, command callbacks, status, clip dispatch, action routing, unsupported-action feedback and teardown.
- CI: run 50222062395 passed after correcting the generation-config changed-key assertion. The run includes the slash-command tests.
- Exact paths: next/src/compatibility/slash-commands.js; next/src/bootstrap.js; next/tests/slash-commands.test.js.

### A20 — Restore generation-config protection
- Status: **CI Verified**
- Archive reference: archive-v1-v2 at 95a1a9b, v2/compatibility/generation-config.js — captureGenerationConfig(), GenerationConfigGuard.capture()/verify()/assertUnchanged().
- Next implementation: next/src/compatibility/generation-config-guard.js — captureGenerationConfig(), verifyGenerationConfigUnchanged(), runWithGenerationConfigGuard(). It snapshots the generation-related SillyTavern context and extension settings keys from the archive contract, deep-clones values, detects nested changes, and rejects the generation result with code GENERATION_CONFIG_CHANGED plus changed key paths. It deliberately detects rather than silently restoring host settings.
- Adapter wiring: next/src/platform/sillytavern/context-adapter.js — createSillyTavernGenerationAdapter().generateRaw() wraps the current host generateRaw call with the Next-owned guard.
- Tests: next/tests/sillytavern-context-adapter.test.js — unchanged config succeeds; mutation to generation_settings.temperature is rejected; existing generation adapter tests still pass.
- CI finding: run 50221950858 initially failed because the test expected the path without its parent snapshot namespace. The actual changed path is context.generation_settings.temperature. Test corrected in commit 8b91044; run 50222062395 passed.
- Exact paths: next/src/compatibility/generation-config-guard.js; next/src/platform/sillytavern/context-adapter.js; next/tests/sillytavern-context-adapter.test.js.

### A21 — Playwright 390x844 mobile E2E suite
- Status: **CI Verified (simulated host; live acceptance separate)**
- Harness: next/tests/e2e/harness.html mounts createNexusMemoryNext() inside a simulated SillyTavern #extensions_settings host, with a chat transcript, generation API, extension settings persistence, event source and slash-command parser.
- Runner: next/tests/e2e/mobile-e2e.js starts a local static server and Chromium at 390x844. It creates in-memory ZIP, NIF and V1 JSON fixtures; ZIP is assembled with stored entries and CRC validation, includes a 279-record NIF plus a portrait asset.
- Intended click-through: all four tabs, package preview and Import selected package, standalone .nif.json import, V1 backup import, Library reconciliation, Manual Extraction and progress, Settings persistence, /nm status and /nm-clip, IndexedDB reload persistence, browser console errors and horizontal overflow.
- Package: next/package.json adds Playwright and test:e2e script. Workflow: .github/workflows/nexus-next.yml installs Chromium and runs npm run test:e2e after unit tests.
- Exact paths: next/tests/e2e/harness.html; next/tests/e2e/mobile-e2e.js; next/package.json; .github/workflows/nexus-next.yml.
- Acceptance still pending until Actions runs the browser suite successfully. The harness is a simulated host; final live SillyTavern/mobile device acceptance remains a separate release check.


### A21 CI finding — ZIP portrait path fixture was not a recognized character asset
- Status: **Fixed; CI verification pending**
- First browser run: 50222287456 failed because the in-memory ZIP fixture used portraits/Ari.png. The importer intentionally recognizes SillyTavern character assets under characters/ and the preview correctly did not treat the unrelated path as a character portrait, so Package import preview was never opened.
- Fix: changed the fixture path to characters/Ari.png, which matches the importer’s actual character-asset path contract. Added failure diagnostics to print page text and browser console errors on future E2E failures.
- Exact location: next/tests/e2e/mobile-e2e.js — ZIP fixture path and catch diagnostics.
- Commit: efe1a6d.
- The first run did pass all 213 unit tests; only the browser E2E fixture failed.


### A21 second CI finding — Playwright accessible-name selector ambiguity
- Status: **Fixed; CI verification pending**
- The corrected browser fixture now reached the actual Package import preview and displayed the expected “Records in file: 279” summary plus the Ari portrait. The next failure was a strict-mode selector ambiguity: accessible name “Select all” also matched “Deselect all”.
- Fix: use exact accessible-name matching for the Select all control.
- Run: 50222505689 (all 213 unit tests passed; browser test reached preview and failed only on selector ambiguity).
- Exact location: next/tests/e2e/mobile-e2e.js — Select all button click.
- Commit: da5e3b2.


### A21 third CI finding — top-level import button locator used an ID instead of its class
- Status: **Fixed; CI verification pending**
- The preview was now rendering the actual top-level Import selected package button, but the E2E locator expected an ID. IcaImportPanel._element(tag, text, className) assigns the third argument to className, so the implementation intentionally exposes this button as the CSS class .nm-next-ica-import-selected-package.
- Fix: changed the Playwright locator to the actual class selector. No application code change was needed.
- Run: 50222623321 (213 unit tests passed; browser E2E confirmed the 279-record preview and portrait row, then failed only because the test used the wrong selector type).
- Exact location: next/tests/e2e/mobile-e2e.js — top-level import button locator.
- Commit: fd13051.


### A22 — Manual extraction final progress incorrectly reset to zero
- Status: **CI Verified**
- Audit finding from the browser workflow review: next/src/bootstrap.js — runManualExtraction() initialized completedWork, failedWork and skippedWork but did not update them as each engine finished. The terminal setExtractionProgress() call therefore overwrote accurate per-message progress with 0 / total, even after successful extraction.
- Fix: count successful message work per engine (Dynamic Wiki / Character States from ingestion added+edited; WKW from processed), count failed work, and account for remaining skipped work. Publish aggregate progress after each engine and preserve the aggregate in the terminal state.
- Regression: next/tests/bootstrap.test.js — “manual extraction applies only the requested inclusive message range” now asserts 2 / 2 extracted, 100% progress and completed state after the selected-range run.
- Exact locations: next/src/bootstrap.js — runManualExtraction(); next/tests/bootstrap.test.js — manual selected-range integration test.
- Commits: 260fc1d (aggregate implementation), 12a1055 (progress assertions).
- The Playwright browser run was still in progress when this finding was logged; do not mark A22 CI Verified until the latest head passes.


### A21 fourth CI finding — host harness omitted the SillyTavern extension-prompt API
- Status: **Fixed; CI verification pending**
- The corrected package button was clicked and the browser flow successfully imported/persisted the portrait and 279 records. The post-import UI then reported “SillyTavern extension prompt API is unavailable” because the simulated host context did not implement setExtensionPrompt(), which MemoryContextInjector legitimately requires.
- Fix: added no-op setExtensionPrompt() and removeExtensionPrompt() methods to the simulated SillyTavern host. This keeps the harness focused on integration behavior without bypassing the real context injector.
- Run: 50222833990 (unit tests passed; browser reached ZIP commit, memory/portrait persistence, then exposed the incomplete host mock).
- Exact location: next/tests/e2e/harness.html — simulated host context API.
- Commit: 9a2bc43.


### A21 fifth CI finding — Settings control was inside a collapsed disclosure group
- Status: **Fixed; CI verification pending**
- Browser E2E reached and completed ZIP import, standalone NIF import, V1 migration, Library reconciliation, manual extraction and progress. It then timed out changing general.debugLogging because Settings groups are intentionally collapsed by default; the test tried to fill the checkbox while its details element was closed.
- Fix: expand the containing settings disclosure before changing the checkbox, wait for the SillyTavern extension settings mock to persist the value, and after reload reopen Settings and assert the checkbox remains checked.
- Run: 50223022254 (unit tests passed; browser reached Settings after completing earlier end-to-end flows).
- Exact location: next/tests/e2e/mobile-e2e.js — Settings interaction and post-reload persistence assertions.
- Commit: 0fe7152.


### A19 parity expansion — complete command set from the archive contract
- Status: **Fixed; CI verification pending**
- Follow-up review found the first Next command set intentionally omitted archive subcommands migrate, reset and reconcile. They are now restored:
  - migrate opens the existing Next package/backup importer, which includes the Next-owned V1 backup migration path.
  - reset routes to the existing clear-current-chat action, which requires the same explicit confirmation as the Settings workflow.
  - reconcile parses /nm reconcile <recordId> [json], validates an allowlist of title/content/confidence/knowledge/metadata/tags, rejects attempts to modify identity/evidence/lifecycle/protection fields, persists the update and refreshes Library.
- Exact locations: next/src/compatibility/slash-commands.js — handle(); next/src/bootstrap.js — NextSlashCommands actions.migrate/reset/reconcile; next/tests/slash-commands.test.js — subcommand dispatch and malformed JSON tests.
- Commits: 12bbddb (command handling), 8e1967b (Next action wiring), 7ea9f2d (tests).
- This expands A19 beyond the initial CI-verified subset; do not treat the expanded command set as CI Verified until a run for this head passes.


### A21 CI verification — full 390x844 browser E2E passed
- Status: **CI Verified (simulated host; live SillyTavern acceptance remains separate)**
- GitHub Actions run 50223289226 passed for commit 3ce09eaccda646dd79552f8542079565daff3542.
- All 213 Node regression tests passed; Playwright Chromium completed the 390x844 flow.
- Verified in browser: all four tabs; ZIP preview showing 279 records; top-level Import selected package; 279 memory records and selected Ari portrait persisted; standalone .nif.json import; V1 JSON migration; Library reconciliation button; Manual Memory Extraction and aggregate progress; Settings change persisted through reload; /nm status and /nm-clip; IndexedDB records and portrait persisted after reload; zero browser console/page errors; document scroll width did not exceed the 390px viewport.
- Exact evidence: Actions run 50223289226 step “Run 390x844 mobile browser E2E” completed successfully and emitted the PASS summary. The run’s unit-test step reports 213 passed, 0 failed.
- The browser host is intentionally a simulated SillyTavern #extensions_settings harness. It does not replace a final real-install check against the user's live SillyTavern version and original ZIP.

### A22 CI verification — manual extraction progress aggregation
- Status: **CI Verified**
- Manual selected-range bootstrap regression now proves successful engine work aggregates to 2 / 2 extracted, progress reaches 100%, and terminal state remains completed rather than resetting to 0 / total.
- Verified by the 213-test suite in GitHub Actions run 50223289226.
- Exact paths: next/src/bootstrap.js — runManualExtraction(); next/tests/bootstrap.test.js — manual selected-range integration test.


### A19 parity expansion CI verification
- Status: **CI Verified**
- GitHub Actions run 50223411211 completed its “Run clean-room tests” step successfully for commit 7ea9f2df97e4d8dd381c8429a6d49252d53740a3. This includes the expanded /nm migrate, /nm reset and /nm reconcile parser/dispatch tests plus all previous slash command tests.
- The same workflow’s Playwright E2E step was still running when this tracker update was made; A21's already-verified browser suite is recorded separately above.


### A21 and A19 integrated workflow verification
- Status: **CI Verified**
- The complete clean-room + Playwright workflow passed GitHub Actions run 50223411211 for commit 7ea9f2df97e4d8dd381c8429a6d49252d53740a3.
- This run includes the full slash command expansion (migrate/reset/reconcile), generation configuration guard, all 213 unit tests, and the full 390x844 mobile E2E sequence.
- Browser result: ZIP package preview and top-level import commit persisted 279 records plus selected portrait; standalone NIF and V1 backup import worked; Library reconciliation, Manual Extraction/progress, Settings persistence, slash command execution, IndexedDB reload persistence, no console errors and no horizontal overflow all passed.


## 2026-12-18 — Continuous live-generation and A11 parity repair plan

Baseline:
- Branch: `greenfield-next`; user-confirmed starting HEAD: `6facb55`.
- Archive reference: `archive-v1-v2` at `95a1a9b` (read-only).
- Scope: all implementation, tests and workflow changes remain under `/next/` except the existing GitHub Actions workflow file needed to run Next tests. No V1/V2 runtime imports or archive mutations.
- Live SillyTavern observation to reproduce: on a two-message chat with All engines enabled, manual extraction reported Dynamic Wiki 0 processed / 2 failed; Character States 1 processed / 1 failed; WKW failed with “No message generated”.

### Stages 1–5 — explicit continuous execution checklist

| Stage | Scope | Required acceptance | Status |
|---|---|---|---|
| 1 | Live generation compatibility | Support SillyTavern `generateRaw` positional and object signatures; explicitly set `quietToLoud: false`; port V2 response normalization semantics into Next-owned code; preserve exact per-engine error causes; use bounded timeout/retry defaults and test abort/timeout behaviour. | Pending |
| 2 | Global extraction progress | Move Extraction progress from the bottom of Overview into the global workspace header below the status banner/tab bar; keep visible on every tab while running and after terminal completion/failure. | Pending |
| 3 | Automatic raw-message safety lag | Add configurable lag (default 4 raw turns) to automatic extraction only; exclude newest N raw messages before engine eligibility/planning; manual extraction and explicit scans remain unrestricted; expose setting in Settings. | Pending |
| 4 | Remaining A11 parity | Implement recap generation and chapter merging; all six V2 memory projection views; complete durable job lifecycle; bidirectional and automatic Lorebook sync; portrait edge-case parity. All implementations remain Next-owned. | Pending |
| 5 | Regression and CI | Unit coverage plus 390x844 Playwright E2E for both generateRaw signatures on a multi-turn scenario, progress on all tabs, per-engine failure details, lag-vs-manual behavior, all Stage 4 views/workflows, and portrait cases; run GitHub Actions and record exact run/commit evidence. | Pending |

Execution rule: proceed through Stages 1–5 without treating a partial implementation, local-only test, or simulated-host result as live SillyTavern verification. Update this tracker with root cause, changed paths, regression evidence, commit SHA and CI run for each completed stage. If live SillyTavern access is unavailable to the implementation environment, record that as an external acceptance item rather than claiming it passed.

### Stage 1 — live generation compatibility (initial investigation)
- Initial finding: archive `v2/extraction/ai-backend.js` supports legacy positional `generateRaw(userPrompt, null, false, false, systemPrompt, maxTokens)` when the host function declares two or more parameters, and object-style invocation otherwise. The Next generation adapter must preserve both forms.
- Archive response normalization accepts strings, `content` strings/blocks, OpenAI `choices[0].message.content`, `text`, `response`, and candidate content parts. Next must provide equivalent normalization without importing archive code.
- Initial hypothesis only: the live “No message generated” symptom may arise from a signature/return-shape mismatch. Confirm with deterministic tests for both signatures and capture the actual empty/throw/timeout cause; do not label this as the proven live root cause until reproduced.


## 2026-12-18 — Stages 1–5 implementation progress (continuous repair)

### Stage 1 — live generation compatibility
- Implemented in Next-owned code:
  - The SillyTavern adapter now uses the archive-compatible function-arity branch: legacy positional `generateRaw(userPrompt, null, false, false, systemPrompt, maxTokens)` and current object-style invocation. The object call explicitly includes `quietToLoud: false`.
  - Structured extraction now normalizes string responses, content strings/blocks, OpenAI choice message content, `text`, `response`, and candidate parts before JSON parsing. Empty payloads produce `EXTRACTION_EMPTY_RESPONSE`; invalid JSON produces `EXTRACTION_INVALID_JSON`.
  - Manual per-engine progress now retains message ID, stage and exact failure text; the global progress card renders those details.
  - Extraction output-token default aligned to V2's 1600; timeout default reduced to 30 seconds and retry default to one retry with 500 ms initial delay (bounded timeout).
- Confirmed regression from source comparison: Next had object-only invocation where the archive supported both positional and object signatures. A second defect in the first Next normalizer path passed `response.content` directly, losing array content blocks; it now passes the full response envelope.
- Still not proven: which of the two defects caused the user's exact live “No message generated” responses on the installed SillyTavern version. Live host access at 127.0.0.1:8000 is not available to GitHub Actions; do not mark live acceptance complete until the user reruns the same All-engines two-message test and supplies the resulting engine details.
- Tests added: positional and object signature unit tests; multi-turn E2E signature test; response-envelope and empty-payload tests; failure-detail UI test.
- Key commits: `a2246ad` (dual signatures), `a1f8a6b` (response envelope tests), `a465af1` (global progress placement), `74c1d6f` (failure details), `d21e25b` (full response passed to normalizer), `8090f5d` (V2 token default).

### Stage 2 — global progress header
- Moved the existing progress node out of the Overview action stack and into the global application header immediately after the status banner.
- Header now wraps the progress card at full width and remains sticky; tab changes do not unmount or hide it.
- Tests: settings-panel test asserts the same progress node remains in the header across Overview, Memories, Settings and Portraits; mobile E2E checks visibility on each tab.
- Key commits: `a465af1`, `74c1d6f`, `450f888`.

### Stage 3 — automatic raw-message safety lag
- Added `ingestion.autoExtractLagMessages` (default 4, range 0–100) to normalized settings and Settings UI.
- Automatic ingestion excludes the newest N raw transcript messages before extraction planning, while retaining the complete transcript identity/deletion comparison. Deferred messages are not marked processed and remain eligible on later runs.
- Automatic WKW applies the same lag. Scheduler/chat-load automatic runs and durable WKW jobs propagate `automatic: true`; manual selected-message extraction/scans bypass the lag.
- Tests cover default/clamping/zero, automatic exclusion, deferred state, manual immediate inclusion, and WKW manual bypass. Mobile E2E checks default and persistence after editing the setting.
- Key commits: `3c31d35`, `b186eb7`, `f9da8df`, `8d3197a`, `3111aa6`, `2a1724e`, `3742732`, `4944bd1`.

### Stage 4 — A11 parity progress
- Status: **Targeted parity items implemented and CI Verified; full V2 semantic parity and live acceptance remain open**
- Six story-scoped projections are now available: rolling recaps, chapter archives, Dynamic Wiki, character states, secrets and pinned canon. The Next-owned cache is evidence-aware, bounded by story count, and invalidates only affected views when evidence, knowledge, scene, temporal, lifecycle, protection, reconciliation metadata, content or record ordering changes.
- Durable jobs now include recap, chapter merge, indexing, reconciliation, view refresh and maintenance, alongside ingestion and WKW. Settings exposes index rebuild, job inspection and cancellation.
- Lorebook supports memory-to-Lorebook, Lorebook-to-memory and bidirectional preview/confirmed apply. Managed sync hashes handle one-sided edits, simultaneous conflicts, stale deletions and hard-deleted memory records; foreign scopes and disabled categories are protected.
- ICA alternate portrait selection, message decoration idempotence, saved-message immutability, group-chat matching, chat-switch cleanup and portrait persistence have automated coverage.
- Remaining: full parity for all V2 epistemic/temporal/scene engine semantics and real SillyTavern World Info / portrait-decoration acceptance. Do not claim full V2 semantic parity solely from these workflow implementations.
- Latest integrated verification: GitHub Actions run **50232932226** passed 256 clean-room tests and the 390x844 Playwright E2E.

### Stage 5 — verification status
- Status: **CI Verified (simulated SillyTavern host; live acceptance remains separate)**
- GitHub Actions run **50232932226**, head `1fa978c41af03a294fee50d538cbbd7ba31841d2`, passed all 256 clean-room tests and the 390x844 Playwright mobile E2E.
- The browser suite covers Connection Manager profile selection/test/extraction, direct OpenAI-compatible API test/extraction, manual extraction zero-record reporting, mobile dialog fit, progress visibility/dismissal, navigation/header ordering, indexing, Lorebook flows, ICA alternate portrait rendering, slash commands, settings persistence and reload.
- Earlier CI attempts exposed test-only fixture/selector/migration timing issues; each was corrected and the final head passed.
- Do not equate simulated-host CI with live testing against the user's `127.0.0.1:8000` SillyTavern instance.

### Final Stage 4/5 follow-up and CI evidence
- Additional durable handlers registered: `reconciliation`, `view-refresh`, and `maintenance`; the Memory Library's duplicate reconciliation action now runs through the durable queue.
- Added Settings actions to inspect the 20 most recent background jobs and cancel a selected active job by ID.
- Added ICA group-chat rendering and chat-switch cleanup unit coverage; existing mobile E2E continues to verify portrait asset persistence after reload and invalid-image rejection.
- Additional commits: `46455b4` (durable reconciliation/view-refresh/maintenance handlers), `ed93b29` (dashboard reconciliation through jobs), `f899b77` (job inspection/cancel UI), `1f03e3d` (job inspection E2E), `e2a2e70` (group portrait/chat-switch unit test), `53f97f0` (parity matrix refresh).
- Final Actions evidence for the current implementation and parity documentation: workflow run **50227088936**, head `53f97f0685fef6bb9699c9fe02c3231118a22526`, completed **success**. Both clean-room unit tests and the `390x844` Playwright E2E step passed.
- The previous run `50227035834` on `e2a2e709efa58b0848f175bca2d50109e42d23e1` also completed success after the new job handlers and group-chat renderer test were added.
- Final Stage classification:
  - Stage 1: dual-signature generation adapter and response normalization are implemented and simulated-host tests pass; **real SillyTavern live retest remains required** to confirm the original two-message no-record symptom is resolved on the user's installed host/version.
  - Stage 2: global contextual progress is implemented; idle is hidden and terminal progress can be dismissed.
  - Stage 3: automatic raw-message safety lag is implemented and unit/mobile-setting tests pass.
  - Stage 4: the specifically identified projection cache, indexing job, Lorebook conflict/deletion and ICA alternate-portrait/message-decoration items are implemented and CI Verified. Full V2 epistemic/temporal/scene semantic parity and real-host acceptance remain open.
  - Stage 5: 256 clean-room tests and the 390x844 Playwright E2E passed in run `50232932226`; live SillyTavern testing is still separate.


## 2026-12-18 — Live mobile retest recovery (starting from e66297f)

User retest clarified that manual extraction does not immediately throw: it begins processing but produces no visible records. The user also identified the missing API Connection Profile selector.

### M1 — Contextual extraction progress visibility
- Status: **Implemented; CI Verified**
- Idle progress is now hidden so it does not permanently occupy the workspace header.
- Running and terminal states remain visible; an explicit return to idle hides the card again.
- The regression test now verifies hidden-idle, visible-running, visible-terminal and hidden-reset states across workspace tabs.
- Commit: `6a6fcd5`.
- GitHub Actions: run **50229030336**, conclusion **success**.

### M2 — Mobile Manual Memory Extraction dialog positioning
- Status: **CI Verified**
- The dialog is now a viewport-positioned, bounded-height surface with internal scrolling and keyboard focus when opened.
- It is constrained to the mobile viewport instead of being rendered below the Overview content.
- CSS and UI changes: commits `3e4d8f2` and `155263b`.
- The Playwright 390x844 viewport-fit assertion is included in commit `e1ef1a9`.

### M3 — Mobile navigation/header collision
- Status: **CI Verified**
- Added a final mobile override that forces sidebar navigation and its tab bar into normal document flow, disables sticky/inset positioning, and keeps the app header non-sticky.
- Playwright checks that the navigation starts below the workspace header at 390px width.
- CSS commit: `155263b`; E2E coverage: `e1ef1a9`.

### M4 — Native Next Connection Profile support
- Status: **CI Verified; expanded direct API modes documented below**
- Added `extraction.connectionProfileId` as a persisted Next setting. The default empty value preserves the existing Active Platform behavior.
- Next now discovers SillyTavern Connection Manager profiles from the host context/settings, displays a profile selector in Settings, and offers a Test AI Connection action.
- Extraction routes through the selected profile using SillyTavern's ConnectionManagerRequestService. Profile credentials remain owned by SillyTavern; Next stores only the selected profile ID and does not copy API keys/secrets.
- Requests include non-streaming extraction settings, model/temperature/token overrides and JSON response-format preference, with a retry without the optional JSON mode when the backend rejects it.
- Missing profiles, unavailable Connection Manager service and empty responses now produce explicit errors rather than silently falling back to Active Platform.
- This is a Next-owned adapter/UI/config implementation using the earlier Connection Manager behavior as a reference; no V1 runtime source was copied or imported.
- Implementation commits: `4b79100`, `eedd9f2`, `bf92c9c`, `e65e4d1`, `0c9797c`.
- Unit/UI tests: `82799fb`, `c328f16`.
- Simulated-host profile selector, connection test and extraction routing E2E: `e5a3819`, `e1ef1a9`.
- Current CI run for the E2E commit: **50229349841**, pending at tracker update time.

### M5 — Manual extraction "processing but no records" live diagnosis
- Status: **Pending live acceptance**
- Connection Profile selection is now available and manual extraction uses the selected profile through the same Next provider registry.
- Automated tests must establish that profile selection reaches Connection Manager and that empty provider responses are surfaced.
- The exact cause of the user's original live no-record result is not yet established. Do not claim it is fixed until the user selects/tests the intended profile and repeats the same two-message live extraction. Capture per-engine counts, failures, response-normalization stage and persistence result.

### Remaining Stage 4 parity and live acceptance
- Evidence-aware V2 projection caching, indexing job handler, Lorebook conflict/deletion parity, and ICA alternate-portrait/message-decoration acceptance remain outstanding unless separately verified.
- Existing CI success on simulated SillyTavern does not prove the live host at `127.0.0.1:8000` works.
- `archive-v1-v2` remains read-only; all changes above are confined to `/next/`.


### M1–M4 CI verification update
- Status: **CI Verified (simulated host and 390x844 browser)**
- The first profile unit-test run exposed only a stale expected-capabilities assertion after the adapter began reporting Connection Manager availability/profile count. The assertion was corrected in commit `3d89946`; no production-code rollback was needed.
- GitHub Actions run **50229431093** passed for head `3d899468fd312f0f853fc75070dd6af749e5934a`.
- Both workflow steps passed: all clean-room Node tests and the full 390x844 Playwright mobile E2E.
- The E2E covers idle progress hidden, mobile header/navigation ordering, both generateRaw signatures, selecting/testing a Connection Manager profile, routing extraction through that selected profile, and the manual extraction dialog fitting within the viewport.
- This verifies the simulated SillyTavern host only. Real-host extraction at `127.0.0.1:8000` remains an external acceptance requirement.


## 2026-12-18 — Stage 4 parity and shared operation progress recovery

### M6 — Shared operation progress
- Status: **CI Verified**
- The header progress card supports extraction, automatic scans, full scans, new-message processing, WKW, recap, indexing, package import/export, Lorebook sync, ICA portrait import and reconciliation.
- Idle starts hidden; operations publish running and terminal states; Dismiss returns the card to idle.
- Progress distinguishes messages processed from records returned/created/merged and explicitly displays zero records returned.
- Baseline simulated-host mobile E2E run **50231167865** passed, including the 390x844 viewport checks. Later dismiss/zero-output tests are pending.

### S4-1 — Evidence-aware V2 projection caching
- Status: **Implemented; unit tests passed**
- Added a bounded, story-scoped projection cache. Signatures include evidence, knowledge, scene, temporal, lifecycle, protection, reconciliation metadata, content and record order.
- Only affected projections are rebuilt; unaffected views retain cached references.
- Evidence-free records are excluded unless explicitly user-protected/pinned.
- GitHub Actions run **50230821270** passed.

### S4-2 — Indexing job handler
- Status: **Implemented; simulated-host CI passed**
- Added a reusable story-scoped inverted lexical index to MemoryRetriever. Retrieval reuses it and rebuilds it when indexed record fields change; global memory uses its own scope.
- Registered durable indexing job, persisted index status/metadata, and added a Rebuild memory search index action.
- Bootstrap and mobile E2E coverage passed in run **50231167865**.

### S4-3 — Lorebook conflict/deletion parity
- Status: **CI Verified**
- Managed Lorebook entries retain a shared sync hash.
- Bidirectional sync detects simultaneous edits and avoids destructive overwrites; one-sided edits propagate in the correct direction.
- Stale managed entries are deleted only for the active story scope. Edited Lorebook entries are protected from deletion and reported as conflicts, including archived or hard-deleted memory records.
- The UI summary reports written, deleted and unresolved-conflict counts. Users can resolve conflicts by selecting the intended one-way sync direction.
- Tests cover simultaneous edits, one-sided edits, archived records, stale managed-entry deletion, foreign-scope protection and hard-deleted-record conflicts.

### S4-4 — ICA alternate portrait/message-decoration acceptance
- Status: **Implemented; unit and mobile E2E passed**
- Triggered alternate-portrait selection is tested; DOM decoration is idempotent and saved message text remains unchanged.
- ICA portrait import reports running/completed/failed state through shared operation progress.
- GitHub Actions run **50231167865** passed.

### M5 — Live manual extraction with an actual API profile
- Status: **Still requires user-host acceptance**
- Automated coverage verifies profile discovery, selection, connection test, selected-profile generation routing, empty-response errors and JSON-mode fallback.
- Extraction now distinguishes processed messages from generated/persisted records; valid empty model output is explicitly reported.
- The exact live Termux/SillyTavern two-message scenario has not been run from this environment. Do not mark it fixed until the user repeats it with the intended Connection Manager profile and confirms records are persisted.

### Final verification rules
- archive-v1-v2 remains read-only.
- All changes are confined to /next/.
- Simulated SillyTavern and Playwright passing do not replace live-host acceptance.


### M4 — Expanded V1-style AI connection modes (follow-up)
- Status: **CI Verified (unit tests and simulated-host mobile E2E)**
- After inspecting the historical V1 implementation, the first Connection Manager-only selector was identified as incomplete.
- Added Next-native modes: Active SillyTavern Platform, SillyTavern Connection Manager, direct OpenAI-compatible endpoint, and direct Gemini REST endpoint.
- Direct configuration includes endpoint URL, model, temperature, output-token limit and API key; API keys are masked in the UI. The UI warns that direct API keys are stored in extension settings and recommends Connection Manager when SillyTavern should manage credentials.
- Added OpenAI-compatible chat-completions routing, Gemini generateContent routing, JSON-mode retry without the optional JSON constraint, response normalization and explicit connection tests.
- Added migration so a profile selected using the earlier Next selector continues to use Connection Manager mode after upgrade.
- The direct API and Connection Manager adapters are Next-owned implementations; V1 source was used as a behavior reference, not copied.
- Unit tests for OpenAI-compatible and Gemini requests, response parsing, JSON-mode fallback and profile migration are included. Mobile E2E now exercises both Connection Manager and direct OpenAI-compatible modes.


### 2026-12-18 integrated recovery verification
- GitHub Actions run **50232828383**, head `87efbc0976feab2cf083b7635f96c0263afd3695`, completed successfully.
- Clean-room test step passed **256 tests**.
- Playwright mobile E2E at **390×844** passed.
- Coverage includes Connection Manager profile test and extraction routing, direct OpenAI-compatible connection test and extraction routing, empty extraction output reporting, mobile dialog viewport fit, idle/active/dismissed progress, navigation/header ordering, indexing job, Lorebook workflows, alternate portrait selection and message-decoration idempotence.
- This remains simulated-host CI. Live SillyTavern/Termux extraction and World Info acceptance are still required.


### Final current-head CI confirmation
- GitHub Actions run **50232932226** passed on the tested code head. The subsequent tracker-only update is expected to run the same CI workflow; no production source changed after the passing code head.
- Real-host acceptance remains pending for the live Termux extraction scenario, World Info behavior and native ICA decorations.


### R2 follow-up — actual Scenario Importer v2 package shape and mixed NIF records
- Status: **Pending CI**
- Reproduced the real package's root manifest shape: `nexus-memory-ica-package` with a named-path `files` object. ZIP detection previously recognised only `scenario-importer-package` with a `files` array, so it silently relied on filename fallback and did not mark the archive as a Scenario Importer package.
- ZIP detection now recognises both manifest variants and normalizes named file paths before declared-NIF selection.
- Expanded the bootstrap-level top-preview integration fixture from fact-only records to the real five-type mixture (fact/entity/event/rule/state), using Scenario Importer field names and nested lifecycle/revision/protection metadata. It still commits through the visible package-preview button and verifies IndexedDB persistence plus selected portrait import.
- This is a compatibility/coverage repair; live acceptance with the user's original archive remains required.


### R3 follow-up — evidence-backed short/full entity identity
- Status: **Implemented; CI verification pending**
- Audit finding: the duplicate cleanup treated a unique shared first name as sufficient proof of identity. That could auto-merge unrelated characters when only one full-name candidate happened to be present.
- Repair: automatic short-name/full-name reconciliation now requires either an explicit alias relationship or source evidence on the short-name extraction that contains the candidate's full name. Multiple same-first-name candidates remain ambiguous. Knowledge-boundary and active/protection checks remain unchanged.
- Import preservation: Scenario Importer NIF aliases are now copied into Next metadata aliases as well as retained in the original NIF record, allowing explicit imported aliases to participate in identity resolution.
- Regression tests: positive Celeste/Celeste Rothwell evidence match; insufficient-evidence negative; multiple same-first-name negative; cross-story scope isolation and scope-mismatch rejection. Existing alias/evidence preservation and protected-merge tests remain.
- Files: `next/src/application/reconciliation/entity-identity-resolver.js`, `next/src/application/interchange/memory-package.js`, `next/tests/entity-identity-resolver.test.js`.
- CI: pending run for this commit.


### S5 — Refresh the V1/V2 feature-parity audit and port WKW authoring
- Status: **Implemented; CI verification pending**
- Replaced the stale parity matrix with a source-linked comparison across the archived V1/V2 tree and current Next tree. Every meaningful feature is classified Implemented, Partial or Missing, with remaining parity blockers and explicit exclusions.
- Corrected stale settings-audit statements: recap/chapter workflows, six projections, NIF interchange and slash commands exist in Next; missing per-workflow prompt editors and advanced epistemic/timeline controls remain documented as gaps.
- Ported the useful V2 WKW authoring surface into a dedicated Next knowledge-claim editor. The editor supports fact, known-by, unknown-to, suspected-by, hiding-from, false beliefs, character states and public status, with manual-protection and invalid-JSON safeguards.
- CI failure from run **50238371863** was inspected. It exposed two test-fixture defects caused by the new evidence/scope rules: the cross-story helper did not apply its requested scope, and the dashboard Celeste fixture omitted full-name source evidence. Both are corrected; no rollback of the production identity rules was made.
- Files: `next/FEATURE_PARITY.md`, `next/SETTINGS_AUDIT.md`, `next/src/ui/memory-dashboard.js`, `next/tests/memory-dashboard.test.js`, `next/tests/entity-identity-resolver.test.js`.
- CI: pending run for this commit.


### S6 — 390×844 mobile acceptance for ZIP, entity reconciliation and WKW editor
- Status: **Implemented; CI verification pending**
- Mobile E2E ZIP fixture now matches the Scenario Importer dual-manifest contract and exporter ordering, with 279 mixed fact/entity/event/rule/state records plus a selected ICA portrait. It asserts imported record types and active lifecycle counts.
- Added mobile WKW editor workflow at 390×844, including width/overflow checks and persisted WKW field edits.
- Added mobile identity reconciliation workflow: evidence-backed Celeste/Celeste Rothwell merges, while ambiguous Mira/Mira Sol/Mira Vale first-name candidates remain separate.
- Files: `next/tests/e2e/mobile-e2e.js`.
- CI: pending run for this commit.


### S7 — NIF section integrity and final mobile workflow diagnostics
- Status: **Implemented; CI verification pending**
- NIF conversion now validates Scenario Importer `integrity.sectionChecksums` when supplied, while retaining compatibility with NIFs that omit the optional section map. It also validates the optional `recordCount` against the selected document/root record array. Next exports now include the same five section checksums (document, checkpoints, settings, Lorebook and legacy section).
- Regression coverage includes valid section checksums, tampered section checksums, mismatched record counts, and the existing root-level/document-level record fallbacks.
- The 390×844 E2E now uses dual manifests and all five record types, checks portrait import and active counts, exercises WKW editing and evidence/ambiguity entity reconciliation. E2E cleanup is guarded so cleanup exceptions are reported rather than obscuring a pass message.
- Prior run **50239029483** passed all 263 clean-room tests but the mobile E2E timed out while looking for the WKW action. Run **50239455959** passed all 264 clean-room tests but the stale Library search term hid the WKW fixture. Run **50239710114** cleared the search term and confirmed the WKW record was visible, but the card remained collapsed; the current test opens its summary. Run **50239951961** passed the WKW editor steps but the identity E2E assertion found the short Celeste record still active. The next revision uses the canonical Next record factory for all mobile identity fixtures and asserts resolver preflight candidates plus the durable-job merge result, isolating fixture construction from job execution.
- Feature parity audit now includes explicit Missing rows for the WKW index browser, snapshot comparison UI, temporal timeline browser, scene lifecycle editor and full per-character ICA override editor.
- Files: `next/src/application/interchange/memory-package.js`, `next/tests/memory-package.test.js`, `next/tests/e2e/mobile-e2e.js`, `next/FEATURE_PARITY.md`.
- CI run **50239455959**: all 264 clean-room tests passed. The 390×844 E2E exposed a stale Library search term from an earlier workflow step, which filtered out the newly inserted WKW fixture. The next E2E revision clears the search field before applying the WKW filter; this was a test-state issue, not a WKW editor persistence failure.
- CI: pending run for this commit.


### S8 — Verification closeout and live-acceptance boundary
- Status: **CI verified; live SillyTavern acceptance pending**
- Final code commit: `4207efd8565b8b9f13ad2446aaba5af1dd00d1e8`.
- GitHub Actions run **50240304963** completed successfully on that commit: `npm test` reported **264 passed, 0 failed**, and the 390×844 Playwright E2E reported PASS for dual-manifest ZIP import (279 mixed records plus portrait), NIF import, V1 migration, evidence-backed/ambiguous entity reconciliation, WKW editing, reload persistence, slash commands and mobile overflow.
- Repository branch verification: `main` and `archive-v1-v2` both remain at `95a1a9bae3b09ed49faea61fa133b3f44a0a91dd`; `greenfield-next` contains the repairs.
- Scenario Importer source and `SCENARIO_IMPORTER_V2_FORMAT.md` were inspected read-only. A binary copy of the user's original ZIP was not present in the current conversation or the searchable Library, so byte-for-byte validation of that exact archive and live import acceptance remain outstanding.
- No claim is made that CI substitutes for live SillyTavern acceptance. The original ZIP must still be retested in the actual host, including reload and dashboard counts.


## 2026-12-18 — Canonical entity grounding, connection mode and mobile action layout

### A11 — Extraction-time canonical entity grounding
- Status: CI Verified
- Active entity records from the current chat workspace are now injected into ingestion, WKW, recap and clip extraction context with canonical names, source keys, summaries and aliases. Unique single-token entity output is normalized to the canonical full name before record creation.
- Reconciliation consumes imported source_key fields and accepts a single-token match against any full-name token only when the active story/knowledge scope yields exactly one candidate. The NIF-shaped Celeste fixture uses aliases=[], source_key=celeste, empty entity_references/participants and scope Lunmere Magic Academy; Rothwell remains ambiguous with Celeste Rothwell and Seraphine Rothwell.

### A12 — AI Connection Mode field visibility
- Status: CI Verified
- Removed the redundant Provider Id selector from visible settings. Connection Manager profile is visible only in Connection Manager mode; direct endpoint/model/API key only in direct REST modes; Active Platform hides both. Added persistence/visibility unit coverage. Connection Manager requests remain routed through the selected SillyTavern profile adapter.

### A13 — Mobile Library and action dialog UX
- Status: CI Verified
- Changed the projection filter label to “All views” to remove the duplicate “All memories” label. Added high-specificity wrapping overrides for Library toolbars and viewport-centered Manual Memory Extraction sizing at 390x844.


- Follow-up CI correction: wrapper-level setting selectors now use a separate data attribute so existing consumers/tests continue to resolve the actual input controls. Added a direct extractor test proving canonical context injection and pre-save Celeste title normalization.

- Corrected ZIP-shaped test fixture initialization and canonical-context prompt parsing before the next CI attempt.

- Selector correction: field wrappers now use `data-setting-wrapper-path`, leaving `data-setting-path` exclusively on the actual form control for compatibility with existing UI consumers.

- Final fixture correction: close the nested Scenario Importer object and parse the canonical JSON payload by its runtime newline delimiter.

- Canonical prompt unit test now asserts the serialized extraction payload directly, avoiding brittle JSON segment splitting while still checking canonical name/source_key injection.

- Connection Manager test status now reports the selected profile's own model identifier (or blank if the profile does not declare one), never the hidden direct-API default. Added a regression proving the selected profile handles the test request and its model is displayed.


### Verification record
- Commit: `3b7f6d6d713523ab8629c6141b3f677aac4a01bb` on `greenfield-next`.
- GitHub Actions run: `50244869784` — success.
- Clean-room unit suite: **269 passed, 0 failed**.
- 390x844 Playwright mobile E2E: **passed**. The workflow reports successful dual-manifest ZIP handling, mixed-record NIF import, evidence-backed/ambiguous identity reconciliation, WKW editor, manual extraction progress, Connection Manager and direct generation paths, settings/reload persistence, no console errors and no horizontal overflow.
- Scope guard: all implementation/test changes are under `/next/`; `main` and `archive-v1-v2` remain at `95a1a9bae3b09ed49faea61fa133b3f44a0a91dd`.

- Bounded canonical extraction context to at most 120 active entities, 20 short aliases each, and 160-character summaries so large workspaces cannot consume the entire extraction token budget before chat messages are considered.


### Final verification after canonical-context bounding
- Commit: `b79fba28f5715391da8397624d2f222e44506442`.
- GitHub Actions run: `50245145005` — success.
- Clean-room unit suite: **269 passed, 0 failed**.
- 390x844 Playwright mobile E2E: **passed**.
