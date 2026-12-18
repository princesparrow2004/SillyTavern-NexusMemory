# Roadmap and Progress

Status values: **Not started**, **In progress**, **Blocked**, **Verified**.

| Stage | Deliverable | Status |
|---|---|---|
| 0 | Branch isolation and durable project docs | Verified |
| 1 | V1/V2 feature/behaviour audit, including ICA image flow | **Verified as an audit** — module-level comparison is documented in FEATURE_PARITY.md; implementation parity gaps remain explicit blockers |
| 2 | Verify current SillyTavern APIs and compatibility constraints | In progress — official context, generation, prompt, event and World Info APIs reviewed; clean-instance runtime matrix remains |
| 3 | Finalize domain schema, storage contracts and threat/safety model | In progress — canonical records, explicit chat scope, evidence, knowledge boundaries, assets and package contracts implemented |
| 4 | Build read-only platform adapter and transcript safety tests | In progress — immutable snapshots, event adapter, static no-transcript-write guard and mocked full-runtime transcript-immutability smoke test pass; real-chat acceptance remains |
| 5 | Build persistence, snapshots, recovery and settings | In progress — scoped IndexedDB, snapshots/recovery, live snapshot settings and enforced per-asset/per-chat asset quotas; browser recovery acceptance remains |
| 6 | Build ingestion, extraction, jobs and reconciliation | In progress — incremental ingestion, bounded WKW, provider registry, extraction timeout, retries, durable jobs and record reconciliation implemented |
| 7 | Build structured memory, character knowledge, scene and temporal engines | In progress — structured records, explicit knowledge boundaries, evidence-gated scene presence, interval-aware temporal reconciliation and reversible entity identity suggestions/merge/undo implemented; live-story edge-case acceptance remains |
| 8 | Build retrieval and generation integration | In progress — character-aware bounded retrieval, real extension-prompt API wiring and mocked runtime verification pass; live prompt verification across supported ST versions remains |
| 9 | Build ICA, avatar/photo handling and lorebook compatibility | In progress — photo import/render and live source/limit settings wired; manual preview-confirm one-way Lorebook sync action wired; live SillyTavern validation remains |
| 10 | Build UI, mobile behaviour, diagnostics and settings | In progress — settings wiring audit documented in SETTINGS_AUDIT.md; unsupported controls removed, ranking/Lorebook categories exposed, runtime consumers propagated; CI and live mobile acceptance remain |
| 11 | Build import/export and explicit legacy migration | In progress — checksummed memory package and V1 ICA settings/assets migration; full V1 tier/WKW backup migration and NIF compatibility remain absent |
| 12 | Full acceptance, security/performance review and release docs | Blocked — feature parity gaps in FEATURE_PARITY.md plus live SillyTavern runtime testing remain |

## Latest verified CI
- Workflow: [Nexus Memory Next](https://github.com/princesparrow2004/SillyTavern-NexusMemory/actions/runs/50191414559)
- Result: **153 tests passed, 0 failed** at commit `f9e2a508d9c567a93c738b32d7df78cdb8e677b6`.
- The suite covers domain/storage and asset quotas, settings-consumer static guard, transcript-write guards, full mocked runtime boot, ingestion/WKW, provider validation and timeout, durable jobs/retries/cancellation, character knowledge and scene presence, interval-aware temporal reconciliation, entity identity suggestions/merge/undo, retrieval/prompt injection, ICA matching/rendering/migration/PNG/ZIP/photo source priority, lorebook adapters/sync UI, settings controls and package import/export.
- A green unit-test run does not prove compatibility with a live SillyTavern instance. The branch remains development-only.

## Current release blockers
- Implement the selected V1/V2 parity scope in FEATURE_PARITY.md: full V1 tier/WKW migration, six views, recap/chapter workflows, NIF compatibility, full epistemic/temporal semantics, slash commands, generation-config guard and remaining V2 UI/job workflows.
- Run a clean SillyTavern install test and verify event, generation, prompt-injection, native avatar and World Info behaviour against the supported release.
- Finish identity/temporal reconciliation, full import/export round trips, and the end-to-end transcript immutability acceptance suite.
- Verify mobile accessibility, asset rendering, backup/recovery and bounded-work behaviour in a real long session.

## Working rules
- Update this file after each meaningful milestone.
- Do not mark a stage verified without tests or direct evidence.
- Keep unresolved risks and decisions in AUDIT.md / DECISIONS.md.
- A green CI run is necessary but not sufficient for release.


## Audit records
- [V1/V2 feature parity audit](FEATURE_PARITY.md) — comparison complete; feature parity itself is not complete.
- [Settings wiring audit](SETTINGS_AUDIT.md) — current visible controls and runtime consumers, fixed safety policies, and removed placeholders.
- Archival reference branch: `archive-v1-v2` points to original `main` commit `95a1a9bae3b09ed49faea61fa133b3f44a0a91dd`. A Git tag was not created because the connected GitHub operations do not expose tag creation.
