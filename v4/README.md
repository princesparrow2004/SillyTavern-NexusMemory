# Nexus Memory V4

V4 is an incremental repair and upgrade of the proven V1 implementation—not a clean-room rewrite.

## Working baseline

V4 starts from the exact V1 source snapshot:

- Commit: 52a09bb51b2e4650b48d351a1001c51a51f50d70
- Restored files: index.js, settings.html, style.css, manifest.json
- Working copies: those four files under this v4/ directory.
- Rule: preserve working V1 features and apply small, targeted fixes/upgrades with regression evidence. Do not replace V1 with a new clean-room implementation.

## Six implementation stages

1. Restore V1 and fix critical lifecycle, reconciliation, WKW, presence, hashing, chapter rollback, Lorebook, modal and mobile defects.
2. Add scoped IndexedDB persistence and loss-conscious migration from V1 chat metadata/backups without transcript mutation.
3. Add shared SillyTavern Connection Manager profile sync, reasoning/flash compatibility and reliable status reset.
4. Add Scenario Importer two-manifest ZIP + NIF interoperability and exact ICA portrait grouping.
5. Add canonical workspace entity/ICA grounding and evidence-based identity reconciliation.
6. Run automated regressions and complete live SillyTavern acceptance at 127.0.0.1:8000.

## Source of truth

- [Master implementation checklist](IMPLEMENTATION_CHECKLIST.md) — requirements, stage tracking, regression cases, test evidence and live acceptance results.
- [Repository project index](../PROJECT_INDEX.md) — V1/V2/V3/V4 map and navigation.
- V3 remains under v3/; its stability and CI suite must remain intact.
- main and archive-v1-v2 remain read-only.

## Current status

V1 has been restored into V4 and Stages 1–3 are complete. Stage 3 was live-accepted at SillyTavern `127.0.0.1:8000` on commit `1c418a7a`; CI Run `50259849329` passed syntax and 25/25 tests. The header badge is `v4.0.0`, startup before chat selection produces no red storage error toast, and `Lunmere Magic Academy` hydrates cleanly from IndexedDB. V4 is not release-ready; Stage 4 interoperability and later acceptance gates remain.

## Stage status (2026-12-18)

- **Stage 1: Complete and live-verified.** User confirmed V4 loaded cleanly in SillyTavern at `127.0.0.1:8000`; both `Scan / Update` batches completed (`Done:9 Skip:3`); `Inspector & Wiki` modal was centered on mobile without clipping; and `Celeste Rothwell` with alias `Celeste` extracted correctly. Evidence: commit `12b1ae6`, CI Run `50254450550` (passed).
- **Stage 2: Complete and live-verified.** Commit `8462ad1`; CI Run `50258089115` passed JavaScript syntax and 20/20 tests. User confirmed the `Lunmere Magic Academy` active chat migrated into IndexedDB and preserved memory, WKW, recaps, secrets, wiki and cache statistics. The separate no-active-chat startup UI issue is being fixed in Stage 3.
- **Stage 3: Complete and live-verified.** Commit `1c418a7a`; CI Run `50259849329` passed syntax and 25/25 tests. User confirmed `v4.0.0`, zero red startup error toasts before selecting a chat, and clean IndexedDB hydration on `Lunmere Magic Academy`.
- **Stage 4: Implementation remains open; live re-acceptance pending.** Scenario Importer/NIF events project to Dynamic Wiki as `Event`; imported events never enter transcript-only Rolling Recaps. Secret title and Known By repairs, cross-category Dynamic Wiki deduplication, ICA secondary-avatar ownership cleanup, and mobile Master Import preview are covered by regression tests. Dynamic Wiki primary-subject classification uses title/summary/section structure rather than incidental body keywords. Character-profile framing overrides incidental `History` subsections and profile slices associate with the matching `Entity`; explicit `General rule:`, `Rule:`, `System rule:` and `World rule:` framing overrides incidental Magic & Tech vocabulary. The same classifier is used during import/slicing and load-time repair. The latest classification fix is on `greenfield-next` at implementation commit `5d0344cd51505eac5d83d02cfb8e0e06d9edf2a7`; [`nexus-v4.yml` Run #168](https://github.com/princesparrow2004/SillyTavern-NexusMemory/actions/runs/50294794887) passed `node --check` and all 69 V4 tests (0 failures). Stage 4 remains `[ ]` open. **Do not mark Stage 4 complete or start Stage 5 until CI passes and the user confirms live acceptance.**
- **Stage 5 requirement recorded:** keep `character_card_title` / `scenario_title` separate from character identities. `Kaito Punched Julian` must never become a character; Kaito and Julian are resolved only from explicit identity/narrative evidence, and the punch is an event only when narrative evidence supports it. A tested title-normalization guard contract exists; extraction/context/reconciliation integration remains Stage 5.


**Stage 2 CI:** [Run 50257818651](https://github.com/princesparrow2004/SillyTavern-NexusMemory/actions/runs/50257818651) — passed on `greenfield-next`, commit `30628af52ad3a4e318ecb20a72e6a79069976af1`; syntax check passed and all 20 tests passed.
