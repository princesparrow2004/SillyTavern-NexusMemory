# V1/V2 Feature Parity Audit — Nexus Memory Next

**Audit date:** 2026-12-18  
**Reference snapshot:** `archive-v1-v2` → `95a1a9bae3b09ed49faea61fa133b3f44a0a91dd`  
**Development target:** `greenfield-next`  
**Audit result:** The reference comparison is complete at the module/feature level. Full behavioural parity is **not** complete. The gaps below are explicit blockers, not silently accepted omissions.

## Reference sources and scope

- V1 source snapshot: commit `0618b0a343fcf06cbdc9b2a1f7b6ee8105c016f0` (the original monolithic `index.js`). A GitHub commit comparison verified it is an ancestor of archived `main` (`95a1a9bae3b09ed49faea61fa133b3f44a0a91dd`), 107 commits behind; the archival branch therefore retains its V1 source history.
- V2 reference snapshot: the archived `main` tree contains the V2 implementation under `v2/` and its active root entry point.
- V2 implementation: `v2/` at the archived main snapshot.
- V2 architecture and claimed feature inventory: root `IMPLEMENTATION_SPEC.md`.
- New clean-room implementation: `next/src/`, composed by `next/src/bootstrap.js`.
- Legacy source is reference-only. No V1/V2 executable code is imported by the Next runtime.

The audit distinguishes implementation evidence from live-runtime proof. Unit tests and source inspection do not prove compatibility with a running SillyTavern instance.

## Feature comparison

| Feature area | V1/V2 reference behaviour | Nexus Memory Next status | Classification |
|---|---|---|---|
| Transcript safety | V1/V2 used SillyTavern chat metadata and chat-save pathways for memory persistence. | Read-only transcript snapshots; extension memory and assets stored separately in IndexedDB; static and mocked runtime transcript-immutability tests. | **Intentional redesign; automated checks pass, live verification pending.** |
| V1 tier memory | V1 tiers include recaps, chapters, wiki, states, secrets and pinned entries. V2 maps legacy tier data into canonical records and preserves unmappable source data. | Current Next migration module migrates legacy ICA settings/assets only. It does not yet migrate the full V1 tier memory/WKW backup envelope. | **Absent — parity blocker.** |
| V1 ICA | Separate settings namespace; per-character portraits, aliases, display frequency/scope, PNG card scanning, ZIP packs, individual uploads, default/alternate portraits. | Registry/renderer, standalone images, PNG cards, ZIP packs, manual assignment, source priority and V1 ICA migration exist. Tests cover mapped variants, group mention rendering, chat-switch cleanup, invalid assets and reload persistence; live native message decoration/group-chat acceptance remains pending. | **Core path implemented; full live parity pending.** |
| V2 canonical memory | Nine canonical record types, evidence, lifecycle, revision, protection, identity and referential integrity. | Structured memory documents and record validation/reconciliation exist. | **Partial; compare edge semantics and all legacy record fields before claiming full parity.** |
| V2 six memory views | Rolling recaps, chapter archives, dynamic wiki, character states, secrets and pinned canon with evidence/knowledge-aware projections and incremental cache/recovery. | Next now exposes six story-scoped projection filters. These are initial type/protection projections, not full evidence-aware V2 builders or incremental cache/recovery. | **Partial — parity blocker remains.** |
| WKW | Incremental knowledge extraction, character-specific knowledge, bounded context, configurable scheduling and a dedicated editor. | Configurable incremental WKW engine, bounded context and character-boundary preservation exist. Dedicated WKW editor and complete V2 knowledge-state semantics are not present. | **Partial.** |
| Epistemic knowledge | V2 models knowledge, belief, suspicion, ignorance, misunderstanding, concealment, disclosure and corrections. | Next validates known/unknown character boundaries and evidence, but does not reproduce the full epistemic engine. | **Partial — parity blocker if full epistemic semantics remain promised.** |
| Temporal engine | V2 chronology, temporal evidence, timestamp parsing, state expiry/transitions and retrospective discovery. | Next has interval-aware reconciliation and optional closing of prior intervals. It does not yet reproduce the full V2 chronology/timeline engine. | **Partial.** |
| Scene awareness | V2 scene transitions, participant entry/exit, remote communication, simultaneous scenes and observation boundaries. | Next has evidence-gated presence states and remote/present distinctions. Full scene lifecycle/timeline behaviour is not present. | **Partial.** |
| Identity resolution | V2 entity classification, aliases, known names, merge/redirect history and reversible merges. | Next suggests duplicate entities, requires explicit confirmation, preserves boundaries and supports undo when records have not changed. | **Partial; core merge path exists, full V2 identity semantics need comparison.** |
| Reconciliation | V2 canon, knowledge, disclosure, temporal and story-isolation reconciliation. | Next has record reconciliation, interval reconciliation and entity identity merge/undo. | **Partial.** |
| Recaps and chapter merging | V2 has recap generation jobs and recap/chapter extraction/merge support. | Durable recap extraction and explicit-ID chapter merge jobs are wired into Next; chapter merge preserves evidence and archives merged source chapters. Full V2 merge semantics and review UI remain incomplete. | **Partial.** |
| Job system | V2 handlers cover ingestion, WKW, reconciliation, recap, indexing, maintenance and view updates. | Next registers ingestion, WKW, recap, chapter merge, reconciliation, view refresh and maintenance handlers; Settings exposes job inspection/cancellation. A dedicated indexing handler and full job-management UI remain outstanding. | **Partial.** |
| Retrieval and prompt injection | V2 relevance ranking, character/story boundaries, static/dynamic context budgets and native prompt application. | Next has bounded retrieval, configurable ranking, character-aware filtering and SillyTavern extension-prompt injection. | **Core path implemented; live API/version validation pending.** |
| NIF interchange | V2 versioned NIF format preserves canonical records, evidence, identity, knowledge, temporal data, checkpoints, settings, lorebook and unknown fields. | Next has a separate checksummed memory package with optional ICA assets. It is not NIF and does not preserve all V2 NIF sections. | **Absent — parity blocker if NIF compatibility is required.** |
| Legacy V1 backup migration | V2 recognizes legacy backup envelopes, previews mapping/conflicts, preserves raw source data and supports merge/replace. | Next currently has ICA-only legacy migration; full V1 memory backup migration is not wired. | **Absent — parity blocker.** |
| Import/export | V2 supports NIF/JSON, merge/replace previews, snapshots and rollback. | Next package import/export supports record documents and opt-in avatar assets, checksums, preview, conflict reporting and merge/replace. | **Partial; format and data coverage differ.** |
| Lorebook / World Info | V2 has native World Info integration and synchronization compatibility. | Next supports preview/confirmed memory-to-Lorebook, Lorebook-to-memory and bidirectional sync; opt-in automatic sync runs after automatic ingestion completion. Conflict/deletion semantics and real SillyTavern World Info acceptance remain outstanding. | **Partial.** |
| Slash commands | V2 registers `/nm` and `/nm-clip` commands and exposes status, ingest, WKW, recap, sync, migrate, preview, reset and reconcile actions. | No equivalent slash-command registration exists in Next. | **Absent.** |
| Generation configuration protection | V2 snapshots and verifies SillyTavern generation settings to detect accidental changes. | No equivalent generation-config guard exists in Next. | **Absent.** |
| UI | V2 has six views, record editors, WKW editor, migration tools, NIF, snapshots, jobs, lorebook and ICA panels. | Next has a memory dashboard, record inspection/edit/protection, settings and ICA import UI. Several V2 panels/workflows are not present. | **Partial.** |
| Persistence and recovery | V2 hybrid chat-metadata + IndexedDB persistence, snapshots, recovery, indexes and assets. | Next uses extension-owned IndexedDB for memory, jobs, snapshots, state and assets; it intentionally avoids chat metadata writes. | **Intentional storage redesign; full recovery acceptance pending.** |

## Required work before feature-parity completion

1. Implement and test full V1 tier/WKW backup migration with raw-source preservation, preview, merge/replace and rollback.
2. Decide and implement the promised V2 six-view projection experience.
3. Implement recap generation and chapter merge, or formally remove those promised capabilities from the product scope.
4. Implement full epistemic and temporal semantics or document the supported subset and migrate all required data without loss.
5. Add NIF import/export compatibility or define a tested conversion path between NIF and the Next package format.
6. Restore the required slash-command surface or explicitly decide it is no longer part of the product.
7. Implement a generation-config guard if preserving V2's protection against accidental platform-setting changes remains required.
8. Complete the UI for snapshots/recovery, durable job inspection and the remaining parity workflows.
9. Validate manual Lorebook sync against real chat-bound and explicitly selected World Info books.
10. Run live SillyTavern acceptance for ICA photo display, prompt injection, events, lifecycle, mobile layout and transcript immutability.

## Release interpretation

- **Audit complete:** yes — the above table records the known V1/V2 feature differences and their status.
- **Feature parity complete:** no.
- **Automated clean-room implementation:** substantial, with CI required after the latest settings/storage changes.
- **Ready for live SillyTavern smoke testing:** only as a controlled development test after CI is green; not ready to replace an existing installation.
- **Ready to merge to main/release:** no, until the selected parity scope and live acceptance gates are complete.
