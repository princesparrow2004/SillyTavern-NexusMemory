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
- **Stage 4: Post-live defect fixes implemented and CI-verified; live re-acceptance pending.** Commit `ddd4441`; [CI Run 50268110605](https://github.com/princesparrow2004/SillyTavern-NexusMemory/actions/runs/50268110605) passed syntax and all 42 regression tests. Stored NIF/Scenario Importer records now project idempotently into V1 visible memory tiers on import and chat-load hydration, healing records already in IndexedDB. Stored ICA portraits are rebound into the ICA manager and inline message rendering with per-character ownership; Scenario Exporter v6.1 `resolvedImages` references are also supported. Both the Scenario Exporter import action and Master Import accept v6.1 JSON, including lore collections and character/intimacy image references. The Master Import preview is centered and scrollable on mobile. Regression coverage includes 279 imported records, 154 ICA portraits and the 390×844 modal layout. Live SillyTavern import acceptance is still required.
- **Stage 5 requirement recorded:** keep `character_card_title` / `scenario_title` separate from character identities. `Kaito Punched Julian` must never become a character; Kaito and Julian are resolved only from explicit identity/narrative evidence, and the punch is an event only when narrative evidence supports it. A tested title-normalization guard contract exists; extraction/context/reconciliation integration remains Stage 5.


**Stage 2 CI:** [Run 50257818651](https://github.com/princesparrow2004/SillyTavern-NexusMemory/actions/runs/50257818651) — passed on `greenfield-next`, commit `30628af52ad3a4e318ecb20a72e6a79069976af1`; syntax check passed and all 20 tests passed.
