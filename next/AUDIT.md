# V1/V2 Reference Audit

**Audit status:** Started; inventory and behaviour verification remain incomplete.
**Reference policy:** Read only. Do not copy or port code.

## Repository facts verified
- Current repository: `princesparrow2004/SillyTavern-NexusMemory`.
- Default branch: `main`; active working branch created: `greenfield-next`.
- Root manifest identifies the current package as version 2.0.0.
- Root `index.js` is the active V2 bootstrap entry point and imports `v2/` modules. It must not be casually labelled as the V1 implementation.
- V2 implementation is in `v2/`, with distinct core/domain/ingestion/extraction/persistence/retrieval/jobs/UI/compatibility modules.
- Root `IMPLEMENTATION_SPEC.md` documents V2 architecture and claims V1 compatibility/migration remains available. This is documentation evidence, not proof that each feature works.
- V2 compatibility contains separate ICA package, renderer, settings and orchestration modules.
- The root directory currently exposes only a small set of active files plus `v2/`; the exact surviving V1 source location/history still needs investigation.

## Initial behaviour inventory to verify
| Area | Audit questions | Status |
|---|---|---|
| V1 feature set | What was actually exposed and what did it promise? | Pending |
| V2 feature set | Which features are implemented, partial, absent or broken? | Pending |
| ICA photos | How did V1 resolve/render photos? Why does V2 fail? | Critical / pending |
| Ingestion | Manual, automatic, incremental, edit/delete/swipe behaviour | Pending |
| WKW | Trigger/configuration, bounded incremental processing | Pending |
| Structured memory | Record types, views, evidence, chronology, identity | Pending |
| Character knowledge | Presence semantics and leakage boundaries | Pending |
| Retrieval | Token budgets, ranking, prompt integration | Pending |
| Persistence | Per-chat isolation, snapshots, crash recovery | Pending |
| Import/export | Format, preview, merge/replace, asset handling | Pending |
| Lorebook | Sync direction, conflict handling and safety | Pending |
| UI | Actions, settings, mobile and cleanup | Pending |
| Transcript safety | Every code path that could mutate/save chat transcript | Critical / pending |

## Known historical incident
A SillyTavern chat named “Lunmere Magic Academy” was found with only its default first message remaining while imported memory records were still present. The memory-package import was not a transcript backup. Root cause has not been established. The new implementation must prevent transcript writes by design and include tests that prove the invariant.

## Confirmed V2 import-isolation patch on main
A recent patch introduced preservation of destination ingestion state for ICA package imports and a regression test. CI reportedly passed 261 tests. This patch addresses cross-package ingestion-state contamination; it does **not** establish or repair the cause of transcript loss.

## Audit evidence format
For each feature record:
- source file(s) and relevant symbols;
- user-visible promise;
- actual execution path;
- test coverage and observed result;
- classification: verified / partial / promised-unverified / defective / absent;
- clean-room requirement and design notes.

## Unresolved
1. Locate surviving V1 implementation in current repository history or user-provided reference files.
2. Inspect ICA renderer and asset/avatar handling in V1 and V2.
3. Verify all V2 UI actions against runtime behaviour, not only implementation spec.
4. Inspect all transcript access/save/mutation paths and classify risk.
5. Review official SillyTavern extension APIs and compatibility expectations.
