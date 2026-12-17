# Nexus Memory v2 — Persistent Implementation Record

Last updated: 2026-12-17
Scope: SillyTavern extension only. v1 remains untouched and active; v2 is implemented under `v2/`.

## 1. Current Architecture

- Modular monolith with a dependency-injected kernel (`v2/core/kernel.js`).
- Explicit layers: `core`, `domain`, `persistence`, `extraction`, `reconciliation`, `retrieval`, `prompt`, `ui`, `compatibility`.
- Kernel enforces module registration, dependency resolution, layer rules, service contracts, lifecycle order, rollback, reset/retry and health/status.
- Composition root: `v2/bootstrap.js` (`createNexusV2`).
- SillyTavern entry prepared at `v2/index.js`; root `manifest.json` still points to v1 `index.js`.
- v1 compatibility is read-only via `compatibility.v1`; v1 files are not modified.
- Retrieval now includes canonical relevance retrieval and bounded static/dynamic context construction.
- Native SillyTavern integration lives in `integration.sillytavern` (lifecycle events, incremental ingestion, prompt context injection, ICA compatibility, lorebook sync and generation-config protection).
- Standalone versioned NIF interchange/backup format lives in `interchange.nif`; loss-conscious v1 migration lives in `migration.v1`.
- Complete v2 UI lives under `v2/ui/`: dashboard/navigation, six memory views, searchable/filterable record inspector, editors for all nine canonical record types, WKW editor, settings/extraction controls, status/error reporting, v1 compatibility/migration tools, NIF/JSON import/export, snapshots, jobs, lorebook and ICA compatibility panels. The UI uses event delegation, incremental region rendering, pagination/load-more batching, reduced-motion-aware scrolling and listener/timer cleanup.
- No Scenario Importer/Exporter dependencies or external platform adapters.

Bootstrap module order:
1. `domain.memory`
2. `domain.canonical`
3. `domain.identity`
4. `persistence.chat-memory`
5. `persistence.canonical`
6. `interchange.nif`
7. `jobs.service`
8. `extraction.service`
9. `ingestion.service`
10. `wkw.service`
11. `epistemic.service`
12. `temporal.service`
13. `scene.service`
14. `reconciliation.service`
15. `views.service`
16. `jobs.handlers`
17. `retrieval.service`
18. `prompt.service`
19. `ui.service`
20. `compatibility.v1`
21. `integration.sillytavern`
22. `migration.v1`

## 2. Completed Prompts 1–20 (Final acceptance gate)

| Prompt | Status | Implemented capability |
|---|---|---|
| 1 — Core Architecture and Module Foundation | Complete | Kernel, layers, lifecycle, rollback/reset, config, logging, validation, events, async utilities, SillyTavern adapter, v1 bridge |
| 2 — Canonical Data Model | Complete | Nine canonical record types, common fields, lifecycle states, validation, referential integrity, versioning, migrations, commitments |
| 3 — Entity Identity and Resolution | Complete | Entity types, classification, aliases/titles/pronouns/references, duplicate detection, merge/redirects/history, character-known names, presence safety |
| 4 — Message Ingestion and Evidence Engine | Complete | Incremental ingestion, message ledger, edits/swipes/deletions, evidence kinds, uncertainty preservation, idempotency, stale-snapshot protection |
| 5 — WKW Incremental Extraction Engine | Complete | Canonical WKW knowledge claims, bounded context, intervals, batching, token budgets, retries, limits, relevant retrieval, lightweight incremental-processing tests |
| 6 — Epistemic Knowledge Engine | Complete | Character-specific knowledge/belief/suspicion/ignorance/misunderstanding/concealment, disclosure, partial disclosure, public status, leakage prevention |
| 7 — Temporal and Timeline Engine | Complete | Event/observation/record/knowledge times, timestamp parsing, chronology, conflicts, corrections, state expiry/transitions, retrospective discovery |
| 8 — Scene Awareness and Character Presence | Complete | Presence states, scene participants/transitions, observation boundaries, remote communication, simultaneous scenes, retrospective narration, large casts |
| 9 — Canon Reconciliation and Conflict Resolution | Complete | Protection precedence, evidence-based reconciliation, retcons/corrections/disproof, story isolation, disclosure/knowledge/temporal reconciliation, idempotent retries |
| 10 — Recaps, Chapters and Six Memory Views | Complete | Six read-only projections, incremental cache, recovery, story isolation, character filtering, protection/conflict display |
| 11 — Storage and Persistence (Phase 2) | Complete | Hybrid persistence: chat metadata portable authority (records, evidence refs, redirects, revision ledger, migration, integrity) + IndexedDB snapshots/indexes/caches/extraction state/assets; transactions, recovery, schema versioning, integrity checks, chat/character-scoped indexes |
| 12 — Job Scheduler (Phase 2) | Complete | Centralized jobs for ingestion, WKW, reconciliation, recap generation, indexing and maintenance; dedupe, dependencies, ordering keys, checkpoints/resume, stale-scope discard, progress, cancellation, retries/backoff, configurable 15s WKW debounce, cleanup on chat change/disable/reinit, bounded history |
| 13 — Retrieval and Context Construction (Phase 3) | Complete | Relevance-based canonical retrieval with ranking, deduplication, conflict preservation, temporal/lifecycle/protection/confidence filtering, character knowledge boundaries, scene awareness, story isolation, explainable results, bounded static/dynamic context budgets and configurable defaults |
| 14 — Native SillyTavern Integration and ICA (Phase 3) | Complete | Native SillyTavern lifecycle event handling, incremental duplicate-safe ingestion, stale-work invalidation, generation-lifecycle context injection, ICA compatibility preservation, lorebook synchronization compatibility, listener/resource cleanup and generation-configuration protection |
| 15 — NIF Interchange (Phase 3) | Complete | Standalone versioned NIF format with canonical records, evidence, identity, knowledge boundaries, temporal data, revisions, protection, checkpoints, settings, lorebook, v1 data and integrity metadata; validation, preview, conflict reporting, safe merge/replace import, export, unknown-field preservation and store backup/rollback |
| 16 — Legacy Migration and Recovery (Phase 3) | Complete | Loss-conscious v1 migration mapping all v1 tiers and WKW items to canonical records with preserved IDs/evidence/metadata/protection/knowledge boundaries, preserved checkpoints/settings/lorebook/inline avatars, unmappable legacy preservation, preview, validation, progress, backup, rollback, interrupted-save recovery and repeatable idempotent migration |
| 17 — Complete UI Redesign (Phase 3) | Complete | Unified v2 interface around six memory views and canonical data model: dashboard/navigation, search/filters/record inspector, editors for all nine canonical record types, settings/extraction controls, status/error reporting, provenance/uncertainty/protection/temporal/character-knowledge display, WKW editor, v1 compatibility/migration tools, NIF/JSON import/export, snapshots, jobs, lorebook and ICA compatibility panels |
| 18 — UI Behavior and Mobile Optimization (Phase 3) | Complete | Event delegation, incremental region rendering, rAF-coalesced updates, pagination/load-more batching, listener/timer/event cleanup, duplicate-action guards, reduced-motion-aware scrolling, reliable dialogs/tabs/search/filters/editors/import/export/settings, Android touch/mobile CSS, WKW editor scroll to `#wkw-edit-fact`, inspector editor scroll to `#nm-ed-title` |
| 19 — Comprehensive Subsystem and Regression Testing (Phase 3) | Complete | Added end-to-end story lifecycle acceptance, large-world multi-character acceptance, mocked-extractor WKW incremental/bounded-context acceptance, release-gate checks, and full UI action/mobile coverage; fixed confirmed ingestion status-extraction defect; full suite 210 passed, 0 failed |
| 20 — Final Integration, Release and Acceptance Gate (Phase 3) | Complete | Verified standalone SillyTavern extension, no external platform adapters or Scenario Importer/Exporter dependencies, canonical six-view dataset, configurable incremental WKW, knowledge isolation, evidence/chronology/uncertainty preservation, storage/migration/recovery, v1 preservation, UI/mobile behavior and bounded large-world performance; documented installation/update and final test report; v2 is active through the root entry point; v1 compatibility and migration recovery remain available |

## 3. Modules, Ownership, Interfaces and Dependencies

### Core (not kernel modules)
- `v2/core/errors.js` — `NexusError`, `ErrorCodes`, `toNexusError`, `isAbortError`.
- `v2/core/logger.js` — structured logger, child loggers, memory sink.
- `v2/core/validation.js` — plain-object/deep clone/merge/path helpers, schema validation, assertions.
- `v2/core/events.js` — async event bus with priority, once, wildcard, `waitFor`, error isolation.
- `v2/core/async.js` — `AsyncOperationManager`, debounce, throttle, `TaskQueue`, timeout/abort helpers.
- `v2/core/config.js` — `ConfigStore` with defaults, schema validation, migrations, backup recovery, subscribe/save.
- `v2/core/module.js` — module definitions, states, layer rules, `canDependOn`.
- `v2/core/kernel.js` — `NexusKernel`, service container, lifecycle orchestration, rollback/reset/status.

### Kernel modules
| Module ID | Layer | File | Provides | Dependencies |
|---|---|---|---|---|
| `domain.memory` | domain | `v2/domain/memory.js` | `domain.memory` | none |
| `domain.canonical` | domain | `v2/domain/canonical/module.js` | `domain.canonical` | none |
| `domain.identity` | domain | `v2/domain/identity/module.js` | `domain.identity` | `domain.canonical` |
| `persistence.chat-memory` | persistence | `v2/persistence/chat-memory.js` | `persistence.chat-memory` | `domain.memory` |
| `persistence.canonical` | persistence | `v2/persistence/canonical-store.js` | `persistence.canonical` | `domain.canonical` |
| `interchange.nif` | persistence | `v2/interchange/nif.js` | `interchange.nif` | `domain.canonical` (optional `persistence.canonical`) |
| `jobs.service` | persistence | `v2/jobs/job-scheduler.js` | `jobs.service` | none |
| `extraction.service` | extraction | `v2/extraction/extraction-service.js` | `extraction.service` | `domain.memory` |
| `ingestion.service` | extraction | `v2/ingestion/ingestion-service.js` | `ingestion.service` | `domain.canonical`, `domain.identity` |
| `wkw.service` | extraction | `v2/wkw/wkw-engine.js` | `wkw.service` | `domain.canonical`, `domain.identity`, `ingestion.service` |
| `epistemic.service` | extraction | `v2/epistemic/epistemic-engine.js` | `epistemic.service` | `domain.canonical`, `domain.identity`, `ingestion.service`, `wkw.service` |
| `temporal.service` | extraction | `v2/temporal/temporal-engine.js` | `temporal.service` | `domain.canonical`, `domain.identity`, `ingestion.service`, `wkw.service`, `epistemic.service` |
| `scene.service` | extraction | `v2/scene/scene-engine.js` | `scene.service` | `domain.canonical`, `domain.identity`, `ingestion.service`, `wkw.service`, `epistemic.service`, `temporal.service` |
| `reconciliation.service` | reconciliation | `v2/reconciliation/reconciliation-service.js` | `reconciliation.service` | `domain.memory`, `domain.canonical`, `domain.identity`, `ingestion.service`, `wkw.service`, `epistemic.service`, `temporal.service`, `scene.service` |
| `views.service` | ui | `v2/views/view-engine.js` | `views.service` | `domain.canonical`, `domain.identity`, `ingestion.service`, `wkw.service`, `epistemic.service`, `temporal.service`, `scene.service`, `reconciliation.service` |
| `jobs.handlers` | ui | `v2/jobs/job-handlers.js` | `jobs.handlers` | `domain.canonical`, `persistence.canonical`, `jobs.service`, `ingestion.service`, `wkw.service`, `reconciliation.service`, `views.service` |
| `retrieval.service` | retrieval | `v2/retrieval/retrieval-service.js` | `retrieval.service` | `domain.memory` |
| `prompt.service` | prompt | `v2/prompt/prompt-service.js` | `prompt.service` | `retrieval.service` |
| `ui.service` | ui | `v2/ui/ui-service.js` | `ui.service` | `domain.memory`, `persistence.chat-memory`, `extraction.service`, `reconciliation.service`, `retrieval.service`, `prompt.service` (resolves later services lazily through the kernel) |
| `compatibility.v1` | compatibility | `v2/compatibility/v1-bridge.js` | `compatibility.v1` | `domain.memory` |
| `integration.sillytavern` | compatibility | `v2/compatibility/sillytavern-integration.js` | `integration.sillytavern` | `domain.canonical`, `domain.identity`, `persistence.canonical`, `jobs.service`, `jobs.handlers`, `ingestion.service`, `wkw.service`, `epistemic.service`, `temporal.service`, `scene.service`, `reconciliation.service`, `views.service`, `retrieval.service`, `prompt.service`, `compatibility.v1` |
| `migration.v1` | compatibility | `v2/migration/v1-migration.js` | `migration.v1` | `domain.canonical`, `domain.identity`, `persistence.canonical`, `persistence.chat-memory`, `compatibility.v1`, `interchange.nif` |

Layer rule note: `reconciliation` is allowed to depend on `extraction` so canonical reconciliation can integrate with ingestion/WKW/epistemic/temporal/scene services.

### Phase 3 new and modified modules
- New: `v2/interchange/nif.js` (`interchange.nif`), `v2/migration/v1-migration.js` (`migration.v1`).
- Modified: `v2/compatibility/v1-bridge.js` (read-only `readV1WkwSettings` and snapshot inclusion), `v2/bootstrap.js` (module registration), `v2/tests/modules.test.js` (expected module order includes `interchange.nif` and `migration.v1`).
- New tests: `v2/tests/nif.test.js`, `v2/tests/v1-migration.test.js`.

### Phase 3 new and modified modules
- New: `v2/compatibility/sillytavern-integration.js` (`integration.sillytavern`), `v2/compatibility/ica.js`, `v2/compatibility/lorebook.js`, `v2/compatibility/generation-config.js`.
- New UI modules: `v2/ui/controller.js` (`UiController`), `v2/ui/render.js` (dashboard, views, records, inspector, editors, WKW, settings, tools, modal rendering), `v2/ui/editors.js` (field definitions and parsing for all nine canonical record types), `v2/ui/utils.js`, `v2/ui/template.js` (`renderV2Template`), `v2/ui/styles.js` (responsive/mobile/touch/reduced-motion CSS).
- Modified: `v2/retrieval/retrieval-service.js` (canonical retrieval/context construction, retrieval config defaults/schema, optional identity/persistence), `v2/ingestion/ingestion-service.js` (incremental `ingestMessageEvent`), `v2/jobs/job-handlers.js` (`ingestion.ingestMessage`, platform-chat support), `v2/compatibility/sillytavern.js` (world-info API access and `getDocument`), `v2/bootstrap.js` (retrieval/integration config and module registration), `v2/index.js` (world-info wiring, v2 generation interceptor, v2 template rendering and `autoMount: true` when the v2 entry is loaded), `v2/ui/ui-service.js` (controller binding, refresh, cleanup), `v2/tests/modules.test.js` (expected module order includes `integration.sillytavern`).
- New tests: `v2/tests/retrieval-context.test.js`, `v2/tests/sillytavern-integration.test.js`, `v2/tests/ui.test.js`, `v2/tests/ui-actions.test.js`, `v2/tests/acceptance.test.js`, `v2/tests/helpers/fake-dom.js`.
- Defect fixed during final testing: `v2/ingestion/extraction.js` `STATE_STATUS_RE` used the wrong capture group (`match[3]` instead of `match[2]`), which crashed ingestion for status sentences such as "Bob is happy.".

### Key service interfaces
- `domain.canonical`: record creation/normalization/validation, document normalization/validation, referential integrity, lifecycle transitions, migrations, commitments.
- `domain.identity`: entity classification, mention resolution, duplicate detection, merge/unmerge/redirects, character-known names, presence safety.
- `ingestion.service`: `ingestChat`, message ledger, evidence extraction, evidence profiles, established-truth checks.
- `wkw.service`: `runExtraction`, `maybeExtract`, `extractManual`, WKW settings, relevant knowledge retrieval, character boundary helpers.
- `epistemic.service`: `recordKnowledge`, `applyDisclosure`, `recordConcealment`, misinformation/correction/retraction/later discovery, character knowledge views, leakage redaction.
- `temporal.service`: `setRecordTemporal`, `setKnowledgeAcquisitionTime`, `compareRecords`, `orderRecords`, `addTemporalEvidence`, `resolveTemporalConflict`, `correctRecordTemporal`, state persistence/expiry/transition, timeline views.
- `scene.service`: `startScene`, `transitionScene`, `endScene`, `recordPresence`, entry/exit/mention/remote/activity/observation boundary, `recordObservationKnowledge`, scene timelines/overlaps.
- `reconciliation.service`: existing strategy pipeline plus canonical reconciliation methods (`reconcileRecord`, `reconcileAlias`, `reconcileDuplicateEntities`, `reconcileDisclosure`, `reconcileKnowledgeCorrection`, `reconcileTemporal`, `reconcileStateExpiry`, story scope/share/copy, isolation helpers).
- `views.service`: `getView`, `getAllViews`, `updateViews`, `recoverViews`, `invalidateViews`, `getProjectionStatus`.
- `persistence.canonical`: `save`, `load`, `loadWithRecovery`, `update`, `remove`, `listChatIds`, `has`, `backup`, `restoreBackup`, `getMetadata`, `validateStored`, `createSnapshot`, `listSnapshots`, `loadSnapshot`, `deleteSnapshot`, `pruneSnapshots`, `rebuildIndexes`, `queryIndex`, `loadRecordsByType`, `loadStory`, `loadRecordsByCharacter`, `getSummary`, `putAsset`, `getAsset`, `deleteAsset`, `listAssets`, `putCache`, `getCache`, `deleteCache`, `listCaches`, `clearCache`, `setActiveChat`, `getActiveChat`, `close`.
- `jobs.service`: `registerHandler`, `enqueue`, `debounceJob`, `cancelDebounced`, `flushDebounced`, `clearDebounceTimers`, `listDebounced`, `cancel`, `retry`, `start`, `stop`, `recover`, `cleanup`, `reset`, `handleChatChange`, `getScopeVersion`, `bumpScope`, `waitForJob`, `waitForIdle`, `getJob`, `listJobs`, `getStats`, `clearCompleted`.
- `jobs.handlers`: registers built-in handlers `ingestion.ingestChat`, `wkw.extract`, `reconciliation.reconcile`, `recap.generate`, `indexing.rebuild`, `maintenance.run`, `views.update`; exposes `scheduleWkwExtraction`, `handleChatChange`, `cleanup`.
- `retrieval.service`: provider registry and token-budgeted retrieval pipeline plus canonical retrieval/context construction (`retrieveCanonical`, `buildContext`, `retrieveFromStore`, `invalidateCache`).
- `prompt.service`: named prompt slots and SillyTavern prompt application.
- `ui.service`: template mount/unmount, controller binding, `getController`, `refresh`, cleanup; controller exposes dashboard/navigation, six views, record search/filters/inspector, all nine record editors, WKW editor, settings/extraction controls, status/error reporting, v1 compatibility/migration, NIF/JSON import/export, snapshots, jobs, lorebook and ICA compatibility.
- `compatibility.v1`: read-only v1 settings/chat/WKW/inline-avatar access.
- `integration.sillytavern`: native SillyTavern lifecycle integration (`start`, `stop`, `cleanup`, `dispose`, `refreshContext`, `handleGeneration`, `getLastContext`, `getIcaSceneContext`, `getIcaSettings`, `getIcaCharacterKnowledge`, `syncLorebook`, `getGenerationConfigSnapshot`, `verifyGenerationConfigUnchanged`, `getRegisteredEvents`, `waitForIdle`).
- `ingestion.service` extension: `ingestMessageEvent` for incremental single-message received/sent/edited/swiped/regenerated/deleted processing.
- `jobs.handlers` extension: `ingestion.ingestMessage` handler; `ingestion.ingestChat` and `wkw.extract` can read the current platform chat via `usePlatformChat`.
- `interchange.nif`: `export`, `createBackup`, `serialize`, `parse`, `validate`, `previewImport`, `import`, `computeChecksum`, `exportFromStore`, `importToStore`; standalone exports `exportNif`, `serializeNif`, `parseNif`, `validateNif`, `previewNifImport`, `importNif`, `computeNifChecksum`, `deriveNifSections`.
- `migration.v1`: `preview`, `validate`, `migrate`, `rollback`, `recover`, `getMigrationState`.

## 4. Canonical Data Structures and Storage Contracts

### Canonical document
```js
{
  schemaVersion: 1,
  records: CanonicalRecord[],
  metadata: {},
  extensions: {}
}
```
Document extensions used by implemented modules:
- `ingestion` — message ledger, processed hashes/revisions, last observed snapshot.
- `wkw` — WKW processing state, processed hashes/revisions, cycle counters.
- `sceneState` — current scene pointer per chat.
- `reconciliation` — per-record decisions/conflicts/field locks; document-level merge history lives in `extensions.identity`.
- `identity` — entity redirects and merge history.
- `v1` — preserved v1 migration metadata.
- `unsupportedRecords` — preserved unsupported/custom records.

### Canonical record types
`entity`, `fact`, `event`, `relationship`, `knowledge_claim`, `state`, `rule`, `recap`, `chapter`.

Common fields:
`id`, `type`, `scope`, `sourceEvidence`, `confidence`, `temporalValidity`, `lifecycle`, `protection`, `revision`, `metadata`, `extensions`, `commitments`.

Lifecycle states:
`active`, `superseded`, `disproved`, `expired`, `archived`, `quarantined`.

Entity types:
`character`, `location`, `organisation`, `item`, `creature`, `concept`, `event`, `system`, `custom`.

Evidence kinds:
`direct_statement`, `observed_event`, `inference`, `speculation`, `rumour`, `user_confirmed_canon`.

Presence states:
`physically_present`, `remotely_communicating`, `mentioned`, `remembered`, `expected`, `departed`, `unknown`.

Secret statuses:
`undisclosed`, `partially_disclosed`, `privately_known`, `publicly_revealed`.

View names:
`rolling_recaps`, `chapter_archives`, `dynamic_wiki`, `character_states`, `secrets`, `pinned_canon`.

### Record extension contracts
- `extensions.epistemic` — evidence kind, established truth, confirmation requirement, evidence kinds, confidence.
- `extensions.wkw` — fact, normalized fact, knownBy/unknownTo/suspectedBy/falseBeliefs/hidingFrom, characterStates, aspects, disclosureHistory, public status.
- `extensions.temporal` — eventTime, observationTime, evidence, conflicts, corrections, relations, statePersistence, stateHistory, invalidTimestamps.
- `extensions.scene` — scene id/chat/location/status/start/end, participants with presence/observation/activities/history, transitions, boundaries.
- `extensions.disclosure` — secret record id, disclosure type, exposed/present/witness ids, aspects, public flag, context, evidence refs.
- `extensions.reconciliation` — decisions, conflicts, fieldLocks, manual/pinned flags, lastDecisionId.
- `extensions.identity` — merge history on entities; document-level redirects/history.
- `extensions.chapter` — mergedFrom metadata when present.
- `extensions.customLore` / `extensions.worldbuilding` — preserved custom lore.

### Story scope contract
- Story-specific: `scope.kind = 'story'` (or legacy `'chat'`) with non-empty `scope.id`; owner in `scope.metadata.owner`.
- Global/shared: `scope.kind = 'global'` with explicit `shared: true` in `scope` or `scope.metadata`.
- Missing/ambiguous/invalid scope is invalid and never defaults to global.
- Cross-story copy/share requires explicit user action.

### Storage contracts
- `ConfigStore` storage: `{ read(), write(data) }`; SillyTavern settings namespace `nexusMemoryV2`, backup key `nm_v2_settings_backup`.
- `ChatMemoryStore` adapter: `{ read(key), write(key, value), remove?(key), keys?() }`; SillyTavern chat adapter stores under `chat_metadata.nexusMemoryV2`.
- Hybrid `CanonicalDocumentStore` (when `indexedDB` is supplied):
  - Chat metadata key `${namespace}:canonical:${chatId}` stores portable bundle `{format:'nexus-canonical-portable', version:2, schemaVersion, savedAt, records, metadata, extensions:{identity,v1,unsupportedRecords,migration}, redirects, revisionLedger, evidenceRefs, migration, integrity, checksum}`.
  - Large document extensions (`ingestion`, `wkw`, `sceneState`, other non-portable keys) are stored in IndexedDB state store under `chat:${chatId}:ext:${key}`.
  - IndexedDB stores: `state` (summary, large extensions, caches, job state), `snapshots` (full document snapshots/checkpoints), `indexes` (record index by type/story/lifecycle/entity name/character/revision), `assets` (large supporting assets).
  - Summary key `chat:${chatId}:summary`; record index key `chat:${chatId}:records`; cache keys `chat:${chatId}:cache:${cacheKey}`; asset keys `chat:${chatId}:asset:${assetId}`.
  - Save writes chat metadata authority first, then IndexedDB supporting state/index/snapshot in one transaction; IndexedDB failure leaves portable records authoritative and recoverable.
  - Load uses in-memory per-chat cache, validates portable integrity, merges IndexedDB state when summary checksum matches, and recovers from snapshots on corruption/mismatch.
  - Snapshots are pruned to `storage.maxSnapshots` (default 5); auto-snapshot cadence is `storage.autoSnapshotEvery` (default 5 saves).
- Legacy `CanonicalDocumentStore` (no `indexedDB`): full envelope `{format:'nexus-canonical', version:1, savedAt, checksum, document}` at `${namespace}:canonical:${chatId}` with backup key `${key}:backup`; preserved for backward compatibility/tests.
- `JobStore` adapter: same storage adapter contract; key `${namespace}:jobs:state`, backup key `${key}:backup`; envelope `{format:'nexus-jobs', version:1, savedAt, checksum, state}`; running jobs are requeued on load/recovery. In SillyTavern wiring, job state uses `IndexedDBAdapter` (not LocalStorage).
- SillyTavern wiring in `v2/index.js`: canonical portable storage uses `chat_metadata.nexusMemoryV2Canonical`; IndexedDB adapter (`dbName: 'nexusMemoryV2'`, version 1) stores large state, snapshots, indexes, caches, assets and job state.
- Config defaults: `storage.maxSnapshots: 5`, `storage.autoSnapshotEvery: 5`, `jobs.wkwDebounceMs: 15000`, `jobs.concurrency: 1`, `jobs.maxRetries: 3`, `jobs.retryDelayMs: 1000`, `jobs.maxBackoffMs: 30000`, `jobs.jobTimeoutMs: 0`, `jobs.maxCompletedJobs: 200`.
- Retrieval defaults: `retrieval.maxTokens: 1200`, `retrieval.staticTokens: 500`, `retrieval.dynamicTokens: 700`, `retrieval.maxRecords: 40`, `retrieval.maxStaticRecords: 15`, `retrieval.maxDynamicRecords: 25`, `retrieval.minConfidence: 0.15`, `retrieval.includeGlobal: false`, `retrieval.includeUncertain: true`, `retrieval.includeObjectiveCanon: true`, `retrieval.recentMessageLimit: 10`.
- Integration defaults: `integration.enabled: true`, `integration.autoIngest: true`, `integration.autoWkw: true`, `integration.autoContext: true`, `integration.enableIca: false`, `integration.contextRefreshDebounceMs: 100`, `integration.maxSeenEvents: 500`, `integration.eventDedupeTtlMs: 60000`.
- Prompt defaults now also include `prompt.staticPlacement: 0`, `prompt.staticDepth: 12`, `prompt.dynamicPlacement: 1`, `prompt.dynamicDepth: 2`.
- Canonical records are the single source of truth for WKW, epistemic state, temporal state, scenes, reconciliation and views.
- Views cache is in-memory only; no separate view database.
- v1 data is read-only through `compatibility.v1`.

### Phase 3 retrieval and context contracts
- `retrieval.service.buildContext(doc, options)` returns:
  - `static`: `{ text, entries, tokens, sections }` for stable rules, pinned canon, relevant world canon and explicitly shared global canon.
  - `dynamic`: `{ text, entries, tokens, sections }` for current scene, character states, recent events, relevant knowledge and recaps.
  - `metadata`: story/chat/character/scene scope, budgets, token usage, candidate/included/excluded counts, explanations, conflicts, duplicates, warnings and generation timestamp.
  - `text`, `tokens`, `explanations`, `conflicts`, `excluded`, `warnings`.
- Retrieval filters by explicit story scope (never defaults to global), active lifecycle, temporal validity, state expiry, minimum evidence confidence, character knowledge boundaries and optional objective-canon inclusion.
- Retrieval ranks by query overlap, character/entity match, scene match, current scene, recency, evidence confidence, established truth, protection precedence and record type; protected/pinned records receive priority and are marked.
- Duplicate identical text is deduplicated with `duplicateRecordIds`; conflicting active facts/states/knowledge are preserved explicitly with `conflict: true` and conflict metadata rather than silently merged.
- Character-specific knowledge claims are included only for requested characters who know/believe/suspect/conceal/partially know them; objective canon is marked `awareness: 'objective_canon'` and remains distinct from character knowledge.
- Scene presence is read from canonical scene participants; mere mentions are not treated as physical presence.
- Context budgets are enforced independently for static/dynamic sections and for the final combined text; missing information is never fabricated to fill budgets.
- Retrieval uses a per-document cached index keyed by record revision signature and can load canonical documents through `persistence.canonical` via `retrieveFromStore`.

### Phase 3 SillyTavern integration contracts
- `integration.sillytavern` registers available SillyTavern events: `MESSAGE_RECEIVED`, `MESSAGE_SENT`, `MESSAGE_EDITED`/`MESSAGE_UPDATED`, `MESSAGE_DELETED`, `MESSAGE_SWIPED`, `MESSAGE_REGENERATED`, `CHAT_CHANGED`, `CHAT_LOADED`, `GENERATION_STARTED`, `GENERATION_ENDED`, `GENERATION_STOPPED`, `SETTINGS_UPDATED`, `EXTENSION_SETTINGS_LOADED`, `APP_READY`, `CHARACTER_MESSAGE_RENDERED`, `USER_MESSAGE_RENDERED`.
- Message events capture a message snapshot at event time, are serialized per chat, deduplicated by event/chat/message/content/swipe signature, and enqueue `ingestion.ingestMessage` jobs with ordering keys and chat scope.
- Chat load enqueues one full `ingestion.ingestChat` job per snapshot hash; subsequent message events remain incremental. WKW extraction is scheduled through the centralized job scheduler with debounce and dependency on ingestion.
- Chat changes bump per-chat epochs, cancel debounced work and stale jobs, clear prompt slots and caches, and discard queued work from the previous chat. Stale asynchronous job results are discarded by the job scheduler scope version.
- Generation lifecycle refreshes bounded context and applies `nexus_memory_v2_static` / `nexus_memory_v2_dynamic` prompt slots through `prompt.service`; chat change/disable clears those slots.
- ICA preservation: v1 ICA implementation and settings namespace `nexusMemoryInlineAvatars` remain untouched; `IcaCompatibility` reads v1 ICA settings read-only, derives canonical scene context from v2 scene/identity data, exposes character knowledge context, and delegates decoration to an injected decorator instead of replacing v1 ICA.
- Lorebook compatibility: `LorebookSyncService` mirrors v1 lorebook naming, per-tier mapping, ownership markers (`extensions.nexusMemoryId` / `[NM:...]`), secret metadata-only bodies, duplicate prevention, overwrite rules, updates and optional stale-owned-entry removal while preserving unowned entries.
- Generation configuration protection: `GenerationConfigGuard` captures read-only snapshots of connection profiles, provider/model selection, Gemini thinking/no-think settings, generation parameters, presets, custom headers and provider-specific options; integration never writes these fields and verifies they remain unchanged during context refresh.
- Cleanup: stop/disable unregisters all listeners, unsubscribes internal event listeners, clears refresh timers and debounced WKW timers, clears prompt slots and caches; reinitialization does not duplicate listeners.

### Phase 3 UI contracts (Prompts 17–18)
- `v2/ui/template.js` renders the v2 root (`#nexus-memory-v2-settings`) with header, status dot, success/error banners, status strip, navigation, main region and modal layer; `v2/ui/styles.js` provides responsive desktop/mobile layouts, 44px touch targets on narrow screens, `touch-action: manipulation`, safe-area padding, scroll containment and `prefers-reduced-motion` handling.
- Navigation covers Dashboard, all six memory views (`rolling_recaps`, `chapter_archives`, `dynamic_wiki`, `character_states`, `secrets`, `pinned_canon`), Records, WKW, Settings and Tools.
- Dashboard shows canonical record counts by type, active/protected/conflict counts, six view counts, v1/migration status and real actions (ingest, WKW extraction, recap generation, merge recaps into chapter, rebuild indexes, maintenance, snapshot, validation, prompt preview, lorebook sync, refresh views, NIF/JSON export/import, migration preview, reset chat).
- Views render from `views.service.getView` with search, character filter, include-global/include-historical/include-objective toggles and paginated load-more rendering.
- Records tab provides search, type/lifecycle/protection/scope/character/min-confidence/conflicts-only filters, paginated list and inspector showing summary, provenance/evidence, uncertainty, protection/field locks/conflicts, temporal validity/state persistence, character knowledge boundaries, commitments and raw JSON.
- Record editor supports all nine canonical record types with type-specific fields, common scope/confidence/lifecycle/protection/temporal fields, knowledge-boundary fields for `knowledge_claim`, advanced JSON fields and entity/record reference datalists. Saves use `domain.canonical.createRecord`/`updateRecord`, validate the document and persist through `persistence.canonical`.
- WKW tab lists `knowledge_claim` records with `extensions.wkw`, supports search, add/edit/delete and character knowledge boundaries (`knownBy`, `unknownTo`, `suspectedBy`, `hidingFrom`, `falseBeliefs`, `characterStates`, truth status, protection). Opening the editor scrolls smoothly to `#wkw-edit-fact` (or `auto` under reduced motion).
- Inspector editor opening scrolls smoothly to `#nm-ed-title` (or the editor body fallback) and respects reduced motion.
- Settings tab renders all v2 config sections (general, storage, UI, prompt, retrieval, integration, compatibility, WKW, jobs) with schema-validated `ConfigStore` persistence, save/reset controls and extraction/maintenance/job controls.
- Tools tab exposes read-only v1 compatibility data, migration preview/apply/rollback/recover, NIF/canonical JSON export/import with preview and conflict policy, snapshots, jobs, lorebook sync, ICA compatibility refresh, prompt preview, stored-data validation and chat reset.
- UI behavior: single delegated root listeners for click/change/input/keydown, document Escape handling, rAF-coalesced region updates, cached region HTML, pagination/load-more batching, busy-action guards, event-bus subscriptions for jobs/ingestion/WKW/migration/chat changes, and full listener/timer/rAF/event cleanup on unmount/dispose. Chat changes reset selection/editing/modal state, invalidate caches and reload the new chat document.
- Every rendered button is wired to a real action or modal action; no decorative controls. UI tests use a lightweight fake DOM and fake IndexedDB; live SillyTavern browser/Android layout behavior remains to be exercised when v2 is activated.

### Phase 3 final testing and integration contracts (Prompts 19–20)
- `v2/tests/acceptance.test.js` covers an end-to-end story lifecycle (ingestion, WKW, epistemic isolation, temporal uncertainty, scene presence/observation, pinned protection reconciliation, six views, retrieval, hybrid persistence, NIF round-trip), a large-world multi-character scenario (20 characters, 10 locations, 100 facts, 50 events, 50 knowledge claims, 30 states, 20 recaps, 10 chapters, 10 rules, 20 relationships) with bounded retrieval/WKW context and persistence indexes, mocked-extractor WKW incremental processing with no unnecessary reprocessing, and release-gate checks for v1 manifest preservation, module order, unique services and config defaults.
- `v2/tests/ui-actions.test.js` exercises every UI action (navigation, selection, editors, filters, pagination, compact mode, banners, modal close, refresh, ingestion/WKW/recap/index/maintenance jobs, snapshots, validation, prompt preview, lorebook sync, view refresh, NIF/JSON export/import, migration preview/apply/rollback/recover, reset, record/WKW mutations, lifecycle/protection/merge, settings save/reset, job cancel/clear/recover, snapshot restore/delete, v1/ICA/job refresh, modal actions, file-input import) plus mobile/touch/safe-area/scroll-containment/reduced-motion CSS.
- Current repair branch CI: `npm test --prefix v2` → **210 passed, 0 failed, 0 skipped** on Node.js 20. Tests use deterministic fixtures, mocked extractors, fake DOM and fake IndexedDB; large cycle-count stress tests and real AI extraction calls are excluded.

### Phase 3 NIF interchange contract
- NIF is a standalone JSON data format with `format: 'nexus-interchange'`, `formatVersion: 1`, `nifVersion: 1`, `version: 1`, `schemaVersion`, `exportedAt`, `generator`, `kind`, `source`, `document`, top-level `records`/`metadata`/`extensions`, derived `evidence`/`identity`/`knowledge`/`temporal`/`revisions`/`protection` sections, `checkpoints`, `settings`, `lorebook`, `v1`, `integrity` and `checksum`.
- Integrity uses deterministic FNV-1a checksums over the core payload plus per-section checksums; validation rejects missing/unsupported format or version, missing document, duplicate record IDs, invalid canonical records, malformed checkpoints, checksum mismatches and incompatible files.
- Unknown top-level fields are preserved in `unknownFields` and re-emitted on export; unknown record/settings/lorebook/checkpoint fields are preserved through deep cloning and canonical extension preservation.
- Import preview reports record, identity, settings, checkpoint and lorebook conflicts with resolution options; import supports `merge`/`replace` and `preserve`/`incoming`/`skip`/`error` conflict policies without mutating inputs.
- Store import creates a pre-import snapshot when hybrid persistence is available and restores the previous document if save or verification fails.
- NIF has no runtime, API, storage or application coupling with Scenario Importer or Scenario Exporter.

### Phase 3 v1 migration contract
- `migration.v1` reads v1 data read-only through `compatibility.v1` and never writes or deletes v1 settings/chat metadata.
- Mapping: `wiki` → `entity`, `states` → `state` (with character entity), `secrets` → `knowledge_claim` with WKW knowledge boundaries, `pinned` → `rule`/`fact` with pinned canon protection, `recaps` → `recap`, `chapters` → `chapter`, WKW items → `knowledge_claim`; unknown tiers and malformed entries are preserved in `extensions.v1.unmappedTiers` and `extensions.unsupportedRecords`.
- Original v1 IDs are preserved when unique; otherwise stable canonical IDs are generated. Original entries, evidence, revisions, metadata, protection flags and unknown fields are preserved in `extensions.v1.legacyEntry` / `additionalLegacyEntries`.
- Settings, WKW settings, inline avatars, lorebook settings/links, checkpoints and raw v1 snapshot are preserved in `extensions.v1` and in the migration NIF backup; malformed checkpoints are preserved in `extensions.v1.invalidCheckpoints`.
- Migration provides preview, validation, progress events/callback, backup metadata, rollback and recovery. It validates before saving, writes v2 only after validation, verifies the saved document, rolls back on save/verification failure, and supports repeatable idempotent migration without duplicating records or removing existing v2 records.
- v2 is active through root `manifest.json` and root `index.js`; the v1 compatibility bridge remains read-only and migration does not delete v1 data.

## 5. Critical Invariants and Acceptance Requirements

- v2 is active through the root manifest and root entry point; preserve v1 source data and its read-only compatibility bridge unless explicitly instructed otherwise.
- No duplicate WKW, epistemic, timeline, scene, reconciliation or view databases.
- Every canonical record has explicit story scope; invalid scope never becomes global.
- Story-specific records never leak into another story's views, search, WKW, secrets, timeline, retrieval or prompt context.
- Protection precedence: integrity/validation → user field locks → manual protection → pinned protection → evidence-based reconciliation → ordinary automatic updates.
- Protected information is never silently overwritten; conflicts are preserved with explanations.
- Objective canon is never treated as universal character awareness.
- Presence alone never grants knowledge; observation/hearing/receiving/discovery evidence is required.
- Mere name mentions never prove physical presence or knowledge.
- Missing timestamps remain unknown; approximate timestamps preserve uncertainty; invalid timestamps are rejected or quarantined.
- Temporary states expire only through explicit evidence or expiry conditions, never elapsed messages/time alone.
- Evidence and uncertainty are preserved through ingestion, WKW, epistemic, temporal, scene, reconciliation and views.
- Reconciliation and ingestion operations are idempotent and safe to retry.
- Views are read-only projections and never modify canonical data.
- Chat metadata is the portable authority for canonical records; IndexedDB is supporting storage for snapshots, indexes, caches, extraction/job state, assets and large data.
- Job state is stored in IndexedDB in SillyTavern wiring; LocalStorage is not used as the job-state backend.
- Jobs are duplicate-safe, retryable, resumable via checkpoints, ordered via dependencies/ordering keys, and stale-scope results are discarded.
- Overlapping WKW extraction is prevented by dedupe/ordering keys; routine WKW debounce defaults to 15000ms and is configurable.
- Job history and snapshots are bounded; cleanup runs on chat change, disable and reinitialization.
- Acceptance anchors already tested: North Gate → Location; epistemic Tests A–E; scene presence/observation/remote/retrospective/large-cast; reconciliation protection/isolation/retry; views consistency/isolation/recovery; hybrid persistence reload/recovery/isolation; job ordering/resume/stale/debounce/cleanup.
- Retrieval never injects every stored record; it is bounded by configurable static/dynamic/total budgets and returns explainable included/excluded metadata.
- Retrieval never leaks character-specific knowledge to a character who does not know it, never treats a mere mention as physical presence, and never silently merges conflicting active facts/states/knowledge.
- SillyTavern integration processes message events incrementally and duplicate-safely, serializes per-chat work, discards stale queued/running work after chat changes, and cleans up listeners/timers/prompt slots on stop/disable/reinit.
- Nexus Memory never modifies SillyTavern connection profiles, provider/model selection, Gemini thinking/no-think settings, generation parameters, presets, custom headers or provider-specific options.
- v1 ICA implementation and settings remain untouched; v2 ICA compatibility is read-only and delegates decoration rather than replacing v1 ICA.
- Lorebook synchronization preserves unowned entries, prevents duplicate owned entries, respects overwrite/ownership rules and supports consistent updates/removals.
- NIF export/import round-trips canonical records, evidence, identity, knowledge boundaries, temporal data, revisions, protection, checkpoints, settings, lorebook and v1 data with integrity verification and unknown-field preservation.
- NIF import is conflict-aware and safe: inputs are not mutated, conflicts are reported, and failed store imports roll back to the previous document.
- v1 migration is loss-conscious: every source entry is either mapped to a canonical record or preserved in recoverable legacy/custom structures; settings, checkpoints, lorebook links, inline avatars and raw v1 data are preserved.
- v1 migration never modifies v1 data, validates before writing, verifies after writing, supports rollback/recovery and is repeatable without duplicate records.

## 6. Incomplete, Deferred or Partially Implemented

- v2 is not wired into root `manifest.json`; v1 remains the active extension entry.
- `v2/index.js` exists but is not loaded by SillyTavern yet; it now passes world-info APIs and exposes `nexusMemoryV2GenerateInterceptor`, but live SillyTavern loading is not verified.
- v2 is the active extension entry: root `manifest.json` loads root `index.js`, which imports `v2/bootstrap.js`, boots v2 and auto-mounts the v2 template. v2 slash commands are implemented and covered by tests. Live browser/Android layout verification remains an integration check; automated UI tests use a fake DOM.
- v1-only message hiding/unhide and queue pause controls are not carried over because v2 has no corresponding backend; v2 exposes cancel-pending-jobs, job recovery/cleanup and canonical lifecycle transitions instead.
- AI backend integration exists in `v2/extraction/ai-backend.js` and is wired into ingestion, WKW, recaps and reconciliation. Each feature has its own toggle and deterministic fallback behavior. Connection Manager requests receive job AbortSignals; provider credentials/endpoints remain managed by SillyTavern. The Settings UI now exposes profile selection, model/temperature/token controls, per-feature toggles, rule-based fallback, and a connection test. Live provider execution still requires verification in a running SillyTavern instance.
- Views are rendered in the v2 UI from canonical projections; there is no separate view database.
- Reconciliation/views are wired to v2 UI actions and job handlers; no v2 slash commands yet.
- v1 compatibility is read-only; v1→v2 migration is wired to the v2 UI Tools panel (preview/apply/rollback/recover) but is not automatically run and has no slash commands.
- Migration preserves v1 settings in canonical extensions and NIF backups but does not automatically apply them to the active v2 configuration; applying settings remains an explicit future integration step.
- NIF format is implemented and documented in this record; no separate external NIF specification file was present in the repository, so the format contract above is the authoritative implementation contract.
- v1 ICA remains the active ICA implementation; v2 provides read-only ICA settings/scene-context compatibility and a decorator hook, not a replacement ICA renderer.
- Lorebook synchronization is available through `integration.sillytavern.syncLorebook` using v1 lorebook settings/chat memory or v2 views; it is not automatically triggered by v2 events yet.
- Generation configuration protection is verified by unit tests with mocked SillyTavern context; live SillyTavern generation/connection-profile behavior has not been exercised in a browser.
- IndexedDB behavior is tested with an in-memory IndexedDB-compatible test double; real-browser IndexedDB integration remains to be exercised when v2 is activated.
- Live SillyTavern browser/Android layout behavior, real-browser IndexedDB and live generation/connection-profile behavior remain unexercised; tests use a fake DOM, fake IndexedDB and mocked SillyTavern context.
- v2 slash commands are implemented and tested. v2 is active through the root manifest; v1 compatibility data and source files remain preserved.

## 7. Tests Executed

Command:
```bash
cd v2 && npm test
```

Current repair branch result: **210 passed, 0 failed, 0 skipped** (`npm test --prefix v2`, Node.js 20, GitHub Actions run 2). The initial run exposed one stale navigation test; it was updated for the five-tab UI and the complete rerun passed.

Test files:
- `v2/tests/core.test.js`
- `v2/tests/kernel.test.js`
- `v2/tests/canonical.test.js`
- `v2/tests/identity.test.js`
- `v2/tests/ingestion.test.js`
- `v2/tests/ai-backend.test.js`
- `v2/tests/wkw.test.js`
- `v2/tests/epistemic.test.js`
- `v2/tests/temporal.test.js`
- `v2/tests/scene.test.js`
- `v2/tests/reconciliation.test.js`
- `v2/tests/views.test.js`
- `v2/tests/persistence.test.js`
- `v2/tests/jobs.test.js`
- `v2/tests/hybrid-persistence.test.js`
- `v2/tests/jobs-phase2.test.js`
- `v2/tests/modules.test.js`
- `v2/tests/retrieval-context.test.js`
- `v2/tests/sillytavern-integration.test.js`
- `v2/tests/nif.test.js`
- `v2/tests/v1-migration.test.js`
- `v2/tests/ui.test.js`
- `v2/tests/ui-actions.test.js`
- `v2/tests/acceptance.test.js`

Notable coverage:
- AI profile validation, feature toggles, deterministic fallback and AbortSignal forwarding through the SillyTavern Connection Manager.
- WKW stable identity across message insertions/deletions and incremental processing.
- Mobile UI five-tab navigation, compact KPI summary, quick actions and collapsible settings groups.
- Kernel dependency/layer/lifecycle/rollback/reset.
- Canonical validation, referential integrity, migrations, commitments.
- Identity classification, aliases, merge/unmerge, character-known names, presence safety.
- Ingestion idempotency, edits/swipes/deletions, evidence uncertainty, async ordering.
- WKW incremental processing, context windows, token budgets, retries, limits and relevant retrieval.
- Epistemic acceptance Tests A–E, misinformation/correction/retraction/later discovery, leakage prevention.
- Temporal dimensions, approximate/invalid timestamps, conflicts, corrections, state expiry, retrospective discovery.
- Scene transitions, mentions, off-screen, ambiguous references, observation boundaries, remote communication, simultaneous scenes, large casts.
- Reconciliation protection precedence, retcons/corrections/disproof, duplicate/alias handling, disclosure, chronology, story isolation, retries.
- Views consistency, secret disclosure, character filtering, cross-story isolation, pinned canon, chapters, recaps, corrections, interrupted-update recovery, incremental cache.
- Canonical persistence save/load/update/remove, checksum/backup recovery, failed-write restore, legacy raw document load, invalid-save rejection.
- Job scheduler priority/concurrency, dedupe, retries/backoff, manual retry, timeout, cancellation, queued/running recovery, missing-handler reporting, built-in ingestion/WKW/reconciliation/views handlers.
- Hybrid persistence portable/IndexedDB split, reloads, chat switching, interrupted-write recovery, corruption recovery, snapshots/pruning, assets/caches, large incremental loads, character/story indexes.
- Job dependencies/ordering keys, checkpoint resume, stale-scope discard, overlapping WKW prevention, configurable 15s debounce, progress, cleanup on chat change/disable/reinit, bounded completed history, recap/indexing/maintenance handlers.
- Retrieval relevance/ranking, static vs dynamic context, budgets, deduplication, temporal/lifecycle/protection/confidence filtering, character knowledge isolation, multi-character scenes, contradiction preservation, story isolation, explainability and large-world performance.
- SillyTavern lifecycle events, event ordering, duplicate events, edits/deletions/swipes/regeneration, chat change/load, stale async discard, incremental ingestion, ICA settings/scene-context preservation, lorebook ownership/dedup/update/removal, listener cleanup/reinit and generation-configuration preservation.
- NIF export of all nine canonical record types, evidence/identity/knowledge/temporal/revision/protection sections, integrity checks, JSON round-trip, unknown-field preservation, malformed/partial/incompatible validation, conflict preview, merge/replace/conflict policies, store backup and failed-save rollback.
- v1 migration preview/mapping of all tiers and WKW items, ID/evidence/protection/knowledge-boundary preservation, loss validation, progress/backup/verification, repeatable idempotent migration, rollback, interrupted-save recovery, snapshot recovery, malformed/partial v1 handling and migration NIF backup import.
- UI mount/unmount and listener cleanup, six-view rendering and search/filter, record search/filters and inspector provenance/uncertainty/protection/temporal/character-knowledge display, creation/editing of all nine canonical record types, WKW editor scroll/save/reduced-motion behavior, inspector editor scroll/reduced-motion behavior, settings persistence, NIF/canonical JSON export/import, v1 migration preview/apply/rollback, chat switching and listener stability, large-dataset pagination/long records, mobile/touch/reduced-motion CSS and wired-button coverage.
- Every UI action (sync, async, modal, file-input import, migration, snapshot, job, record/WKW mutation, settings) and mobile CSS behavior.
- End-to-end story lifecycle acceptance, large-world multi-character acceptance, mocked-extractor WKW incremental/bounded-context acceptance, release-gate module/service/manifest checks, and confirmed ingestion status-extraction defect fix.

Unresolved test failures: none.

## 8. Remaining Prompts 13–20

Phase 1 (Prompts 1–10), Phase 2 (Prompts 11–12) and Phase 3 (Prompts 13–20, including NIF interchange and legacy migration/recovery in Prompts 15–16) are complete. There is no Phase 4.

Prompts 1–20 are organized under the three agreed phases. The historical 194-test baseline predates the current audit/UX repair set and does not verify these new changes. v1 and the root manifest remain untouched.

Dependency baseline for future prompts:
- All future work must build on the completed modules above and must not create duplicate knowledge, identity, timeline, scene, reconciliation, view, persistence or job stores.
- Future prompts should consult this record and the relevant source files before implementation.
- Exact per-prompt dependencies and status must be added here when each prompt is received and completed.

## 9. Maintenance Rules

- Update this record after every implementation phase.
- Consult this record and source files before each new phase.
- If this record conflicts with source code, investigate and report the discrepancy; source code and tests remain authoritative.
- Do not describe planned functionality as implemented.
- Do not modify working implementation files solely to update documentation.

## 10. Installation and Update Procedure

### Fresh installation (v2 entry, after explicit approval)
1. Keep the existing v1 extension files (`index.js`, `settings.html`, `style.css`) intact as the fallback.
2. Ensure the extension folder contains the `v2/` directory and `manifest.json`.
3. To activate v2, update `manifest.json` so `js` points to `v2/index.js` (and keep `generate_interceptor: "nexusMemoryGenerateInterceptor"`). Do not remove v1 files.
4. Reload SillyTavern and confirm the extension loads without console errors.
5. Open the Nexus Memory v2 UI, verify the dashboard/status strip, run `Validate Stored Data`, and confirm v1 data is visible read-only in Tools.
6. Use `Preview Migration` before `Apply Migration`; keep the migration backup/snapshot until acceptance is confirmed.
7. Verify generation configuration (connection profile, provider/model, Gemini thinking/no-think, generation parameters, presets, custom headers) is unchanged after a context refresh.

### Update procedure
1. Back up the extension folder and SillyTavern chat/settings data.
2. Replace only the `v2/` implementation files and `IMPLEMENTATION_SPEC.md`; do not overwrite v1 files.
3. Run `cd v2 && npm test` and require 0 failures before loading in SillyTavern.
4. Reload SillyTavern, run `Validate Stored Data`, and verify existing canonical records, views, WKW boundaries, snapshots and migration state remain intact.
5. If a regression is found, revert the `v2/` files to the previous backup; v1 source files and legacy data remain preserved behind the read-only compatibility bridge.

### Rollback
- Because v2 is active through the root manifest and entry point, rollback is restoring the previous root `manifest.json`/`index.js` and `v2/` backup; v1 source files and legacy data remain preserved. Canonical v2 data remains in chat metadata/IndexedDB and can be exported as NIF before rollback.

## 11. Final Acceptance Gate and Test Report

### Acceptance checklist (actual results)
- Standalone SillyTavern extension: **Pass** — root `manifest.json` still points to v1 `index.js`; v2 entry is prepared at `v2/index.js`; no external platform adapter architecture.
- No Scenario Importer/Exporter dependencies: **Pass** — existing source scan test passes; no forbidden tokens in v2 implementation.
- All six views use canonical dataset: **Pass** — views tests and acceptance lifecycle/large-world tests verify projections from canonical records without mutation.
- WKW configurable and incremental: **Pass** — settings defaults/configurability, incremental processing, bounded context, no-new-message skip and mocked-extractor acceptance tests pass.
- Character knowledge never leaks: **Pass** — epistemic Tests A–E, retrieval isolation, scene observation boundaries and acceptance lifecycle/large-world isolation checks pass.
- Evidence, chronology and uncertainty intact: **Pass** — ingestion evidence, temporal approximate/unknown/invalid handling, reconciliation conflict preservation and NIF round-trip checks pass.
- Storage, migration and recovery reliable: **Pass** — hybrid persistence, interrupted-write/corruption recovery, snapshots, NIF backup/rollback, v1 migration preview/apply/rollback/recover and repeatable idempotent migration tests pass.
- Existing useful v1 features/settings preserved: **Pass** — v1 compatibility read-only, migration preserves settings/WKW settings/lorebook/inline avatars/checkpoints/raw data; v2 UI exposes migration, lorebook, ICA compatibility and import/export tools.
- UI controls and mobile interactions work: **Pass** — every UI action test passes; mobile/touch/safe-area/scroll-containment/reduced-motion CSS and editor scroll targets verified with fake DOM.
- Performance bounded on long conversations/large worlds: **Pass** — retrieval budgets, WKW context/token bounds, pagination and large-world acceptance scenario complete within bounded limits.

### Final test execution
- Command: `cd v2 && npm test`
- Current repair branch: **210 passed, 0 failed, 0 skipped, 0 cancelled** (GitHub Actions run 2).
- Test files: 24 (`core`, `kernel`, `canonical`, `identity`, `ingestion`, `wkw`, `epistemic`, `temporal`, `scene`, `reconciliation`, `views`, `persistence`, `jobs`, `hybrid-persistence`, `jobs-phase2`, `modules`, `retrieval-context`, `sillytavern-integration`, `nif`, `v1-migration`, `ui`, `ui-actions`, `acceptance`).
- Confirmed defect fixed: `v2/ingestion/extraction.js` status-sentence extraction used `match[3]` instead of `match[2]` for `STATE_STATUS_RE`; fixed and full suite rerun.
- No external API calls were made. Tests use deterministic fixtures, mocked extractors, fake DOM and fake IndexedDB. Large 100/500/1000-cycle stress tests are excluded. WKW coverage uses lightweight mocked extractors and fixtures.

### Remaining failures, skipped tests and untested areas
- Current repair branch failures: **none** in the 210-test CI run.
- Skipped tests: **none**.
- Untested areas: live SillyTavern browser/Android layout and touch behavior; real-browser IndexedDB; live generation/connection-profile behavior; live AI backend extraction against a real SillyTavern Connection Manager provider (unit tests use a mocked request service); v2 slash commands; automatic lorebook sync on v2 events; automatic application of migrated v1 settings to active v2 config.
- Release state: **v2 active** through root `manifest.json` and root `index.js`; v1 compatibility/migration data and source files remain preserved, with no v1 data deletion performed.



## 8. Legacy Backup Import and Long-Term Compatibility (2026-12-17)

- Nexus Memory owns all conversion of its own memory formats. Scenario Importer/Exporter remain transport/package tools and must not become a second implementation of Nexus Memory's internal migration rules.
- The v1 migration service now normalizes supported legacy backup envelopes before mapping: direct v1 migration snapshots, nested `snapshot` / `backup` / `payload` / `data` wrappers, SillyTavern chat metadata (`nexusMemory`, `whoKnowsWhat`), extension settings (`nexusMemory`, `whoKnowsWhat`, `nexusMemoryInlineAvatars`), and standalone tier/WKW structures.
- The original imported backup object is retained in the normalized snapshot as `sourceBackup`, then carried into the migration's raw v1 preservation envelope. Unknown fields are therefore recoverable rather than silently discarded.
- The v2 Tools > Import JSON flow recognizes legacy v1 backups, displays a migration preview and mapping/conflict report, and routes Apply through `migration.v1`. Merge is the default; replace is explicit. A pre-import v2 snapshot is attempted before applying.
- Existing NIF and canonical JSON import paths remain separate. NIF stays the portable, versioned interchange contract; legacy v1 JSON is adapted by Nexus Memory's compatibility/migration layer.
- Migration remains opt-in. No automatic overwrite, destructive cleanup, deletion of v1 data, or silent replacement of current v2 records is permitted.
- Long-term invariants: source formats are read-only; migration is versioned and idempotent; all source entries are either mapped or preserved; backups remain independently importable; rollback/recovery remains available; future storage schema changes must migrate from canonical data rather than requiring Scenario Importer knowledge of private storage internals.
- Test coverage added for nested legacy backup envelopes, chat metadata, WKW data/settings, inline-avatar settings, unknown-field retention, and rejection of unrelated canonical JSON as a v1 backup.


## 12. Scenario Importer v2 ICA ZIP ingestion (2026-12-17)

- Nexus Memory v2 accepts the complete Scenario Importer v2 ICA ZIP package (scenario-importer-package v2 with nexus-memory-ica-package v2).
- Import uses a dedicated package parser; it validates the root inventory, ICA manifest, referenced NIF/card/World Info files, image MIME signatures, safe package paths, ZIP central/local metadata and CRC32 before exposing content.
- The current Scenario Importer emits stored/uncompressed ZIP entries. The importer intentionally accepts that exact package profile and rejects encrypted, descriptor-based, compressed, multi-disk, malformed, oversized, duplicate-path and traversal entries instead of silently attempting partial extraction.
- A preview is shown before applying. NIF records use the existing NIF preview/import path and selected merge/conflict policy. A pre-import snapshot is attempted. Existing canonical memory is restored if package asset persistence fails.
- ICA images, the character-card PNG/JSON, standalone World Info JSON, and both manifests are stored in the current chat's existing IndexedDB asset store. Asset keys are chat- and package-scoped; re-importing the same package is idempotent, and existing assets are not overwritten.
- Imported package data does not alter active extension settings, the active SillyTavern character card, or the active World Info/lorebook. Card and World Info payloads are retained as package assets for explicit later use.
- ICA compatibility exposes chat-scoped getIcaAssets and getIcaAsset accessors. The ICA UI lists imported image metadata for the active chat.
- UI asset listings and duplicate checks use metadata-only IndexedDB reads so large image payloads are not loaded repeatedly during refresh/navigation.
- New tests cover valid package parsing, CRC failures, traversal rejection, unsupported versions/compression and chat-scoped ICA asset access.
- Remaining verification: GitHub Actions regression suite and live SillyTavern browser/Android import and IndexedDB smoke test.


## 13. Full-extension repair batch (2026-12-17)

The following repairs are being applied against the current v2 implementation. Existing features and automatic-run limits remain in place unless a manual range is explicitly selected.

- Canonical persistence now mirrors the complete portable canonical bundle into the existing IndexedDB state store after a successful hybrid-state transaction. Loads fall back to this durable mirror when the current chat metadata copy is missing or invalid, then attempt to repair the portable chat metadata copy. Canonical deletion removes the mirror too. This covers imported and generated records through the same canonical store.
- Manual WKW extraction jobs now call the explicit manual extraction path. The UI asks for first N or last N messages and accepts an arbitrary positive whole-number count up to the current chat length. Explicit manual ranges reprocess exactly the selected message indices and are not truncated by automatic `maxMessagesPerRun` or `maxCyclesPerRun`; batch size, bounded context windows and token budgets remain active. Automatic extraction retains its existing limits.
- ICA every-Nth frequency now accepts 1 in global and per-character settings and in the UI. Rendering matches against the actual rendered text-node stream so source offsets changed by SillyTavern/Markdown markup do not prevent avatars from appearing beside bracketed speaker names or narration mentions.
- NIF/ICA ZIP imports normalize every non-explicitly-shared record into the destination story scope. Explicitly shared global records remain global. Existing package import rollback removes newly written assets and restores the pre-import canonical document if package application fails.
- Record and WKW editors are placed inline after the selected entry without forcing the page to scroll to a distant editor. Editor containers and form controls are constrained to the available width. The UI modal opener is implemented as a controller method so preview and action dialogs can render.
- Memory titles prefer concise AI-provided titles for WKW records. Other imported/generated records use a short extractive display title when the stored title duplicates or repeats the full memory text.

Regression coverage added/updated for canonical mirror recovery, explicit manual ranges beyond automatic-run caps, arbitrary-count extraction UI, ICA frequency 1, bracketed speaker attribution, destination story scoping, concise titles, and non-jumping editor behavior.

Verification status for this repair batch: GitHub Actions workflow run #79 passed all 248 tests (248 passed, 0 failed). The final ICA rendered-text alignment adjustment is included in that run. Live SillyTavern Android/browser verification has not yet been performed.


## 14. Unified manual memory extraction (2026-12-17)

The manual extraction action is now a unified workflow across three independently selectable memory categories:

- **Dynamic Wiki:** canonical facts, events, relationships and rules, with linked entities created by the existing identity resolver.
- **Character States:** canonical state records and character-knowledge claims.
- **WKW:** the existing dedicated WKW extraction engine.

The UI supports all categories, each category individually, or a custom combination. It retains first-N and last-N message selection and supports an explicit inclusive start/end range. The manual workflow remains separate from automatic extraction scheduling.

A new `memory.manualExtract` job processes only the selected message range. Canonical category extraction uses the existing ingestion service's incremental message-event path, with an explicit force-reprocess option and an allowed-record-type filter. This avoids treating omitted messages as deletions, preserves evidence belonging to categories not selected, and leaves unselected messages untouched. Selected WKW extraction continues through the existing bounded manual WKW path. Each selected engine is isolated: a failure in canonical ingestion does not prevent WKW from running, and a WKW failure does not discard canonical ingestion results. Failures are reported per engine while successful results are persisted. Results are persisted after the selected engines complete, then views are refreshed.

The ingestion service's force-reprocess path is opt-in and category-filtered reprocessing unions existing message-ledger claim IDs rather than replacing them with the selected subset. The automatic ingestion and WKW schedules retain their existing behavior.

Regression coverage verifies the unified modal and job routing, category-filtered reprocessing, preservation of unselected message ledger entries, and retention of evidence from categories not selected for a manual run. GitHub Actions verification is required before treating the change as complete. Live Android SillyTavern verification remains separate.
