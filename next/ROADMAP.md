# Roadmap and Progress

Status values: **Not started**, **In progress**, **Blocked**, **Verified**.

| Stage | Deliverable | Status |
|---|---|---|
| 0 | Branch isolation and durable project docs | Verified |
| 1 | V1/V2 feature/behaviour audit, including ICA image flow | In progress — ICA and primary memory paths inspected; complete feature-by-feature audit remains |
| 2 | Verify current SillyTavern APIs and compatibility constraints | In progress — official context, generation, prompt, event and World Info APIs reviewed; clean-instance runtime matrix remains |
| 3 | Finalize domain schema, storage contracts and threat/safety model | In progress — canonical records, explicit chat scope, evidence, knowledge boundaries, assets and package contracts implemented |
| 4 | Build read-only platform adapter and transcript safety tests | In progress — immutable snapshots, event adapter, static no-transcript-write guard and mocked full-runtime transcript-immutability smoke test pass; real-chat acceptance remains |
| 5 | Build persistence, snapshots, recovery and settings | In progress — scoped IndexedDB documents, assets, engine state, snapshots, recovery and validated extension settings implemented |
| 6 | Build ingestion, extraction, jobs and reconciliation | In progress — incremental ingestion, bounded WKW, provider registry, extraction timeout, retries, durable jobs and record reconciliation implemented |
| 7 | Build structured memory, character knowledge, scene and temporal engines | In progress — structured records, explicit knowledge boundaries, evidence-gated scene presence, interval-aware temporal reconciliation and reversible entity identity suggestions/merge/undo implemented; live-story edge-case acceptance remains |
| 8 | Build retrieval and generation integration | In progress — character-aware bounded retrieval, real extension-prompt API wiring and mocked runtime verification pass; live prompt verification across supported ST versions remains |
| 9 | Build ICA, avatar/photo handling and lorebook compatibility | In progress — legacy V1 avatar migration, native/imported source priority, PNG-card metadata, ZIP packs, standalone images, responsive renderer and native World Info adapter implemented; live UI/package compatibility remains |
| 10 | Build UI, mobile behaviour, diagnostics and settings | In progress — configurable settings panel, memory library/search/editor, photo-import preview and responsive styling implemented; accessibility and live mobile acceptance remain |
| 11 | Build import/export and explicit legacy migration | In progress — checksummed memory package preview/merge/replace, asset opt-in and V1 ICA settings/assets migration implemented; full round-trip and recovery acceptance remains |
| 12 | Full acceptance, security/performance review and release docs | Not started |

## Latest verified CI
- Workflow: [Nexus Memory Next](https://github.com/princesparrow2004/SillyTavern-NexusMemory/actions/runs/50078187320)
- Result: **149 tests passed, 0 failed** at commit `85c6c7bb0b`.
- The suite covers domain/storage, transcript-write guards, full mocked runtime boot, ingestion/WKW, provider validation and timeout, durable jobs/retries/cancellation, character knowledge and scene presence, interval-aware temporal reconciliation, entity identity suggestions/merge/undo, retrieval/prompt injection, ICA matching/rendering/migration/PNG/ZIP/photo source priority, lorebook adapters/sync, settings, dashboard actions and package import/export.
- A green unit-test run does not prove compatibility with a live SillyTavern instance. The branch remains development-only.

## Current release blockers
- Complete the V1/V2 behaviour audit and verify any remaining promised features.
- Run a clean SillyTavern install test and verify event, generation, prompt-injection, native avatar and World Info behaviour against the supported release.
- Finish identity/temporal reconciliation, full import/export round trips, and the end-to-end transcript immutability acceptance suite.
- Verify mobile accessibility, asset rendering, backup/recovery and bounded-work behaviour in a real long session.

## Working rules
- Update this file after each meaningful milestone.
- Do not mark a stage verified without tests or direct evidence.
- Keep unresolved risks and decisions in AUDIT.md / DECISIONS.md.
- A green CI run is necessary but not sufficient for release.
