# Roadmap and Progress

Status values: **Not started**, **In progress**, **Blocked**, **Verified**.

| Stage | Deliverable | Status |
|---|---|---|
| 0 | Branch isolation and durable project docs | Verified |
| 1 | V1/V2 feature/behaviour audit, including ICA image flow | In progress (ICA detailed; remaining subsystems pending) |
| 2 | Verify current SillyTavern APIs and compatibility constraints | In progress (official extension API docs reviewed; runtime matrix pending) |
| 3 | Finalize domain schema, storage contracts and threat/safety model | In progress (initial record/scope contracts and safety invariants committed) |
| 4 | Build read-only platform adapter and transcript safety tests | In progress (observer adapter and static transcript-write guard tested) |
| 5 | Build persistence, snapshots, recovery and settings | In progress (IndexedDB documents/assets/snapshots and settings validation tested) |
| 6 | Build ingestion, extraction, jobs and reconciliation | In progress (incremental planner, bounded scheduler and WKW engine implemented; provider/job integration pending) |
| 7 | Build structured memory, character knowledge, scene and temporal engines | Not started |
| 8 | Build retrieval and generation integration | Not started |
| 9 | Build ICA, avatar/photo handling and lorebook compatibility | In progress (legacy avatar registry, name matcher, DOM renderer and cleanup implemented; PNG/ZIP import and ST integration pending) |
| 10 | Build UI, mobile behaviour, diagnostics and settings | Not started |
| 11 | Build import/export and explicit legacy migration | Not started |
| 12 | Full acceptance, security/performance review and release docs | Not started |

## Latest verified CI
- Workflow: [Nexus Memory Next](https://github.com/princesparrow2004/SillyTavern-NexusMemory/actions/runs/50066725585)
- Result: **57 tests passed, 0 failed**.
- Coverage at this checkpoint: read-only scope/snapshot adapter and stable message identity, event sanitization/cleanup, transcript-write static guard, IndexedDB scope isolation/snapshots/recovery/assets/engine cursors, settings validation/persistence, canonical memory records, ICA migration/matching/DOM rendering/cleanup, incremental ingestion, configurable scheduler, and WKW bounded incremental planning.
- This is foundation coverage only. It is not an installable or feature-complete extension.

## Working rules
- Update this file after each meaningful milestone.
- Do not mark a stage verified without tests or direct evidence.
- Keep a list of unresolved risks and decisions in AUDIT.md / DECISIONS.md.
- A green CI run is necessary but not sufficient for release.
