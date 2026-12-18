# V1/V2 → Nexus Memory V3 Feature-Parity Audit

**Reference:** `archive-v1-v2` at `95a1a9bae3b09ed49faea61fa133b3f44a0a91dd`  
**Development target:** Nexus Memory V3 on `greenfield-next`, `/next/` only  
**Audit date:** 2026-12-18  
**Scope:** Complete source-level inventory of meaningful V1/V2 capabilities against the current Next tree. This is a code and test audit, not a claim of live SillyTavern acceptance.

## Status definitions

- **Implemented** — a Next-native implementation exists and has direct unit/integration coverage. Host-specific acceptance may still be pending.
- **Partial** — the main workflow exists, but one or more important V1/V2 semantics, controls, migration cases or host behaviours remain incomplete.
- **Missing** — no equivalent Next capability currently exists.

No V1/V2 runtime module is imported by the Next runtime. Archive files are comparison references only.

## Feature matrix

| Feature | Archived V1/V2 reference files | Next implementation / tests | Status | Findings and remaining parity work |
|---|---|---|---|---|
| Canonical memory schema and record types | `v2/domain/canonical/{model,schemas,migrations}.js`, `v2/domain/memory.js` | `next/src/domain/memory-document.js`; `next/tests/memory-document.test.js` | **Partial** | Next validates the nine canonical types, evidence, lifecycle, revisions, knowledge boundaries and protection. V2's full identity, epistemic, temporal and custom-field semantics are not all represented in the same shape. |
| Dynamic Wiki extraction | `v2/ingestion/*`, `v2/extraction/*` | `next/src/application/extraction/structured-memory-extractor.js`, `next/src/application/ingestion/*` | **Implemented** | Entity/fact/event/relationship/rule extraction is wired to incremental ingestion and manual engine selection. Full V2 prompt semantics remain a separate parity concern. |
| Character-state extraction | `v2/scene/*`, `v2/ingestion/*` | `next/src/application/scene/scene-context-engine.js`, structured extractor, bootstrap | **Implemented** | Character-state category and evidence-gated presence/remote distinctions are integrated. Full scene lifecycle parity remains partial below. |
| WKW incremental engine | `v2/wkw/{wkw-engine,extractor,knowledge-index,prompt,settings}.js` | `next/src/application/extraction/wkw-incremental-engine.js`; `next/tests/wkw-incremental-engine.test.js` | **Partial** | Next has configurable trigger interval, batch size, bounded context, incremental revision tracking, checkpoints, fact caps and character-boundary preservation. The complete V2 epistemic model and specialized extraction semantics are not yet equivalent. |
| WKW editor and knowledge authoring | `v2/ui/editors.js`, `v2/wkw/knowledge-index.js` | `next/src/ui/memory-dashboard.js`; `next/tests/memory-dashboard.test.js` | **Implemented** | A dedicated Next-native knowledge-claim editor now supports WKW facts, known-by, unknown-to, suspected-by, hiding-from, false beliefs, character states and public status. It preserves unrelated extensions, protects manual edits and validates JSON before saving. |
| Extraction prompts and provider routing | `v2/extraction/{ai-backend,ai-extractors,extraction-service}.js`, `v2/wkw/prompt.js` | `next/src/application/extraction/structured-memory-extractor.js`, `next/src/platform/sillytavern/*`, `next/src/config/settings.js` | **Partial** | Next supports active SillyTavern generation, Connection Manager profiles, OpenAI-compatible and Gemini REST modes, custom extraction prompts, token/message bounds, timeouts, retries and JSON normalization. A dedicated V2-equivalent WKW prompt and per-workflow recap/chapter/retrieval prompt editors remain absent. |
| Extraction and automation settings | `v2/core/config.js`, `v2/wkw/settings.js`, `v2/ingestion/automatic-extraction.js` | `next/src/config/settings.js`, `next/src/ui/settings-panel.js`, `next/tests/settings-wiring.test.js` | **Implemented** | Visible settings are schema-validated and have runtime consumers. WKW trigger/batch/context/fact caps and ingestion lag are configurable; no hidden hardcoded four-message WKW cycle is used. |
| Retrieval and prompt injection | `v2/retrieval/retrieval-service.js`, `v2/prompt/prompt-service.js` | `next/src/application/retrieval/{memory-retriever,context-injector}.js`; related tests | **Implemented** | Bounded retrieval, configurable ranking, evidence/knowledge filtering, story isolation and native SillyTavern extension-prompt injection exist. Exact V2 scoring and all prompt-placement combinations still require comparative acceptance. |
| Six memory views | `v2/views/{view-engine,view-builders,constants}.js` | `next/src/application/views/memory-view-projections.js`, `next/src/ui/memory-dashboard.js`; projection tests | **Partial** | All six views exist: rolling recaps, chapter archives, Dynamic Wiki, character states, secrets and pinned canon. Next has bounded story-scoped projection caching and evidence-sensitive invalidation; exact V2 view-building semantics are not fully reproduced. |
| Entity identity and merge/undo | `v2/domain/identity/*` | `next/src/application/reconciliation/entity-identity-resolver.js`, dashboard; identity tests | **Partial** | Next supports aliases, evidence-backed short/full-name resolution, ambiguity protection, knowledge-boundary checks, reversible merges and redirects. Full V2 classification, identity confidence and all alias/source reconciliation rules remain incomplete. |
| Record/canon reconciliation | `v2/reconciliation/{canon-reconciliation,reconciliation-service,story-isolation}.js` | `next/src/application/reconciliation/record-reconciler.js`, dashboard and bootstrap | **Partial** | Next reconciles duplicates and conflicts while preserving manual/pinned protection and story boundaries. Full V2 canon/disclosure/epistemic conflict resolution is not yet equivalent. |
| Epistemic engine | `v2/epistemic/{epistemic-engine,state,disclosure}.js` | Canonical `knowledge` fields, WKW engine, extractor and record reconciler | **Partial** | Public/character-specific/unknown knowledge, known/not-known boundaries and evidence-gated updates exist. Full beliefs, suspicions, misunderstandings, concealment, disclosure and correction transitions need further porting. |
| Temporal engine | `v2/temporal/{temporal-engine,chronology,timestamps,constants}.js` | `next/src/application/reconciliation/temporal-reconciler.js`, record model and tests | **Partial** | Interval-aware reconciliation and optional prior-interval closure exist. Full chronology construction, timestamp interpretation and temporal state-transition parity remain. |
| Scene engine and presence | `v2/scene/{scene-engine,presence,constants}.js` | `next/src/application/scene/scene-context-engine.js`, extractor and tests | **Partial** | Evidence-gated physical presence and remote communication distinctions exist. Full scene lifecycle, simultaneous-scene tracking, entry/exit transitions and retrospective scene reconstruction remain. |
| Recap generation | `v2/jobs/job-handlers.js`, `v2/ui/*` | `next/src/bootstrap.js`, durable job runner, extractor; bootstrap/job tests | **Partial** | Durable recap generation is available from Overview and slash commands. Full V2 recap prompt controls, review/edit workflow and recap lifecycle semantics remain incomplete. |
| Chapter extraction and merge | `v2/ingestion/*`, `v2/jobs/job-handlers.js`, `v2/ui/editors.js` | `next/src/bootstrap.js`, durable job runner and dashboard; chapter integration tests | **Partial** | Chapter records and explicit-ID merge jobs exist; source chapters are archived and evidence retained. Full V2 chronology-aware merge/review tooling remains. |
| Durable jobs and automation | `v2/jobs/{job-scheduler,job-store,job-handlers}.js`, ingestion automation | `next/src/application/jobs/durable-job-runner.js`, `next/src/application/ingestion/ingestion-scheduler.js`, store | **Implemented** | Durable enqueue/claim/retry/timeout/cancel flows and handlers for ingestion, WKW, recap, chapter merge, reconciliation, indexing, view refresh and maintenance exist. Some V2 scheduling policies and operator controls remain partial. |
| Lorebook / World Info sync | `v2/compatibility/lorebook.js` | `next/src/compatibility/lorebook/lorebook-sync-service.js`, `next/src/platform/sillytavern/lorebook-adapter.js`; sync tests | **Partial** | Preview/confirm, one-way and bidirectional sync, conflict detection, managed-entry hashes and safe stale-entry deletion exist. Live SillyTavern World Info acceptance and all host-specific edge cases remain required. |
| ICA portrait import and registry | `v2/compatibility/{ica,ica-package,ica-settings}.js` | `next/src/compatibility/ica/{avatar-registry,asset-package-importer,matching}.js`, import panel | **Partial** | PNG cards, standalone images, ZIP assets, manifest metadata, selected-only imports, per-character aliases and default/alternate variants are supported. Full per-character settings editor and live host validation remain. |
| ICA message rendering | `v2/compatibility/{ica-renderer,ica}.js` | `next/src/compatibility/ica/inline-renderer.js`; renderer/E2E tests | **Partial** | Idempotent decoration, source priority and triggered alternate portraits are tested. Live native/group-chat rendering acceptance is separate from simulated-host CI. |
| NIF import/export | `v2/interchange/nif.js` | `next/src/application/interchange/memory-package.js`, bootstrap import/export; package tests | **Implemented** | Next reads/writes checksummed NIF and supports both `document.records` and root-level `records`, with optional checksums/metadata and conversion to Next-native documents. Round-trip fidelity for every V2 extension/checkpoint and unknown legacy field remains a parity test area. |
| V1 tier/WKW backup migration | `v2/migration/v1-migration.js`, `v2/migration/v1-settings.js` | `next/src/migration/v1-backup-migration.js`, `next/tests/v1-backup-migration.test.js` | **Implemented** | Next normalizes legacy envelopes, imports recaps/chapters/wiki/states/secrets/pinned and WKW records, preserves raw source payload and migrates settings/ICA metadata through a previewable package conversion. |
| Memory package import/export | `v2/interchange/nif.js`, persistence/snapshot modules | `next/src/application/interchange/memory-package.js`, bootstrap; package and bootstrap tests | **Implemented** | Checksummed package export/import, merge/replace modes, conflict reporting, optional assets, ZIP/NIF detection, persistence verification and dashboard refresh are wired. The dual-manifest Scenario Importer regression is covered by the new mixed-record fixture; original-user-ZIP acceptance remains. |
| Snapshots and recovery | `v2/persistence/{storage,canonical-store,indexeddb,chat-memory}.js` | `next/src/persistence/indexeddb-memory-store.js`, settings data-management actions; persistence tests | **Partial** | Scoped IndexedDB documents, assets, snapshots, restore and quotas exist. A full V2-style recovery browser and richer snapshot comparison/rollback UI remain incomplete. |
| Slash commands | `v2/compatibility/slash-commands.js` | `next/src/compatibility/slash-commands.js`, bootstrap; slash-command tests | **Implemented** | Next registers `/nm` and `/nm-clip` and exposes backed help/status/ingest/WKW/recap/sync/migrate/preview/reset/reconcile actions. |
| Generation configuration guard | `v2/compatibility/generation-config.js` (and integration in V2 extraction) | `next/src/compatibility/generation-config-guard.js`, provider/bootstrap tests | **Implemented** | Next snapshots and verifies relevant host generation configuration around operations and reports detected changes. |
| Settings and UI controls | `v2/core/config.js`, `v2/ui/{template,render,controller,editors}.js` | `next/src/config/settings.js`, `next/src/ui/{settings-panel,memory-dashboard,ica-import-panel}.js` | **Partial** | Next exposes validated, wired controls and mobile navigation. Advanced epistemic/timeline authoring, full per-character ICA overrides, per-workflow prompt editors and type-specific editors for every canonical record remain incomplete. |
| Transcript safety and host integration | `v2/compatibility/sillytavern-integration.js`, `v2/persistence/chat-memory.js` | `next/src/platform/sillytavern/{read-only-adapter,context-adapter,lorebook-adapter}.js`; transcript-safety tests | **Implemented** | Next keeps transcript reads separate from extension-owned memory writes and has explicit scope guards. Live-host verification remains an acceptance gate. |
| Mobile layout and interaction | V2 UI/styles | `next/style.css`, `next/tests/e2e/mobile-e2e.js` | **Implemented** | The CI suite exercises a 390×844 viewport and checks overflow, navigation, dialogs, import flows and controls. This does not replace testing on the user's actual mobile SillyTavern host. |

| Dedicated WKW knowledge-index browser/graph | `v2/wkw/knowledge-index.js`, WKW UI/editor | `next/src/application/views/memory-view-projections.js`, WKW editor | **Missing** | Next has WKW extraction, a secrets projection and a dedicated editor, but no standalone knowledge-index browser/graph with the full V2 query/navigation surface. |
| Snapshot comparison and recovery browser | `v2/persistence/*`, V2 backup/recovery UI | `next/src/persistence/indexeddb-memory-store.js`; settings actions | **Missing** | Snapshot creation and restore APIs exist, but there is no dedicated UI to browse, compare and selectively recover snapshots. |
| Temporal chronology/timeline browser | `v2/temporal/*`, V2 timeline UI | `next/src/application/reconciliation/temporal-reconciler.js` | **Missing** | Interval reconciliation exists; a user-facing chronology/timeline browser and manual timeline editor do not. |
| Full scene lifecycle editor | `v2/scene/*`, V2 scene editor | `next/src/application/scene/scene-context-engine.js` | **Missing** | Evidence-gated presence logic exists, but there is no dedicated scene lifecycle/transition editor. |
| Full per-character ICA override editor | `v2/compatibility/ica-settings.js`, V2 ICA UI | `next/src/config/settings.js`, `next/src/ui/ica-import-panel.js` | **Missing** | Import and basic avatar settings exist; a complete per-character override/variant strategy editor is not yet available. |

## Useful parity ports completed in Next

- Next-native durable jobs, incremental ingestion and WKW processing.
- Six memory projections with story-scoped caching and evidence-sensitive invalidation.
- NIF/package interchange and full V1 tier/WKW backup migration.
- Slash commands and generation-configuration protection.
- Bidirectional Lorebook sync with conflict and deletion safeguards.
- ICA asset registry, ZIP/PNG import and idempotent message decoration.
- Evidence-backed entity reconciliation with ambiguity and scope protection.
- Dedicated WKW knowledge editor (fact, known/unknown/suspected/hiding, false beliefs, character states and public status).

## Remaining useful ports / parity blockers

1. Complete the specialized WKW extraction prompt and epistemic transitions (belief, suspicion, misunderstanding, concealment, disclosure and correction), retaining incremental bounded processing.
2. Complete temporal chronology and timestamp interpretation beyond interval reconciliation.
3. Complete scene lifecycle and simultaneous-scene semantics beyond evidence-gated presence.
4. Finish type-specific canonical record editors and full per-character ICA override editing.
5. Add richer snapshot comparison/recovery UI and recap/chapter review controls.
6. Complete V2 job policy/operator controls where Next's durable runner is still a supported subset.
7. Verify NIF round trips for all V2 extension fields, checkpoints, settings, Lorebook and unknown-field preservation.
8. Complete live SillyTavern acceptance for import/reload, extraction, World Info sync, ICA rendering and transcript immutability.

## Explicit exclusions

Do not port V1/V2 runtime imports, chat-metadata write coupling, obsolete global mutable state, unbounded repeated full-history processing, hardcoded story/site assumptions, unsafe identity auto-merges, or known legacy bugs. Preserve Next's extension-owned persistence, read-only transcript adapter, story-scoped jobs and configurable bounded processing.

## Verification interpretation

- Source-level feature inventory: completed in this document.
- Feature parity: **not complete**; all remaining partial/missing work is listed above.
- GitHub Actions verifies the clean-room Node suite and the 390×844 Playwright suite on the tested commit.
- CI does not establish live SillyTavern/Termux acceptance. Original ZIP import and live host workflows must be verified separately.
