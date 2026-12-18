# Nexus Memory Next — Audit Summary

**Audit date:** 2026-12-18  
**Development branch:** `greenfield-next`  
**Reference branch:** `archive-v1-v2` (exact snapshot of former `main`)  
**Reference commit:** `95a1a9bae3b09ed49faea61fa133b3f44a0a91dd`

## Audit status

The V1/V2 feature comparison is complete at the source/module inventory level. It is not a claim of complete feature parity. See [FEATURE_PARITY.md](FEATURE_PARITY.md) for the full matrix and implementation blockers.

The settings wiring audit is documented in [SETTINGS_AUDIT.md](SETTINGS_AUDIT.md). Unsupported controls were removed from the visible settings surface, live consumers were added for several previously inert controls, asset quotas are enforced, and tests were added. The latest CI run is pending; do not call the wiring audit verified until it passes.

## Source findings

- The archived `main` snapshot contains the V2 implementation under `v2/`, its root SillyTavern entry point, V1 compatibility/migration modules and implementation documentation.
- The V1 ICA source snapshot is referenced at commit `0618b0a343fcf06cbdc9b2a1f7b6ee8105c016f0`; the earlier audit documented its separate settings namespace, uploaded assets, default/alternate portraits, PNG/ZIP import and rendered-message decoration.
- V2's `IMPLEMENTATION_SPEC.md` documents the full canonical model, six memory views, WKW/epistemic/temporal/scene engines, NIF, migration, jobs, slash commands, UI and SillyTavern integration.
- Next is independently implemented and does not import V1/V2 executable modules.

## Transcript safety

Next must never mutate, replace, reorder, truncate or save SillyTavern transcript messages. Its memory, job, snapshot, engine-state and ICA asset data live in extension-owned IndexedDB. Static guards and a mocked full-runtime transcript-immutability test pass; live browser/SillyTavern verification remains outstanding.

This does not establish the root cause of the earlier chat transcript loss. Memory-package import is not a transcript backup.

## ICA photo requirement

Next includes a unified avatar registry, inline renderer, PNG-card metadata parsing, ZIP image-pack parsing, standalone image import, V1 ICA settings/assets migration and configurable source priority. Automated tests cover import/registry/rendering paths. Real SillyTavern photo display, group chats, message re-rendering, mobile layout and migration from real V1 assets have not yet been verified in a live instance.

## Current verification

- Last previously green functional CI: 149 tests passed at commit `85c6c7bb0b`.
- Subsequent settings/storage changes added Lorebook UI wiring, editable retrieval ranking and Lorebook categories, live settings propagation, asset quotas and tests.
- Latest CI must be polled for the current branch head before these new changes can be called verified.

## Remaining release blockers

1. Full V1 tier/WKW backup migration with preview, merge/replace, preservation and rollback.
2. Selected V2 parity scope in FEATURE_PARITY.md: six views, recap/chapter workflows, NIF compatibility, full epistemic/temporal semantics, slash commands, generation-config guard and remaining job/UI workflows.
3. Live SillyTavern testing for lifecycle, events, prompt injection, ICA photos, Lorebook, real IndexedDB, mobile and transcript immutability.
4. Long-session/backlog, retries/cancellation, chat switching, package round-trip, snapshots and recovery acceptance.
5. Confirm every visible setting changes its advertised runtime behaviour in the live acceptance harness.

## Archive note

The exact original `main` commit is preserved by the Git branch `archive-v1-v2`. The available GitHub connection supports creating branches and commits but does not expose a tag-creation operation, so this is an archival branch rather than a Git tag. No change was made to `main`.
