# Roadmap and Progress

Status values: **Not started**, **In progress**, **Blocked**, **Verified**.

| Stage | Deliverable | Status |
|---|---|---|
| 0 | Branch isolation and durable project docs | Verified |
| 1 | V1/V2 feature/behaviour audit, including ICA image flow | In progress (ICA path audited; remaining subsystems pending) |
| 2 | Verify current SillyTavern APIs and compatibility constraints | In progress |
| 3 | Finalize domain schema, storage contracts and threat/safety model | Not started |
| 4 | Build read-only platform adapter and transcript safety tests | Not started |
| 5 | Build persistence, snapshots, recovery and settings | Not started |
| 6 | Build ingestion, extraction, jobs and reconciliation | Not started |
| 7 | Build structured memory, character knowledge, scene and temporal engines | Not started |
| 8 | Build retrieval and generation integration | Not started |
| 9 | Build ICA, avatar/photo handling and lorebook compatibility | Not started |
| 10 | Build UI, mobile behaviour, diagnostics and settings | Not started |
| 11 | Build import/export and explicit legacy migration | Not started |
| 12 | Full acceptance, security/performance review and release docs | Not started |

## Working rules
- Update this file after each meaningful milestone.
- Do not mark a stage verified without tests or direct evidence.
- Keep a list of unresolved risks and decisions in AUDIT.md / DECISIONS.md.
- A green CI run is necessary but not sufficient for release.
