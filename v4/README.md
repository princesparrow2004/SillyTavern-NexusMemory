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
- main is the active V4 branch; `archive/main-before-v4-promotion` preserves the former main head; `archive-v1-v2` remains historical.

## Current status

V1 has been restored into V4 and Stages 1–3 are complete. Stage 3 was live-accepted at SillyTavern `127.0.0.1:8000` on commit `1c418a7a`; CI Run `50259849329` passed syntax and 25/25 tests. The header badge is `v4.0.0`, startup before chat selection produces no red storage error toast, and `Lunmere Magic Academy` hydrates cleanly from IndexedDB. V4 is not marked release-ready until live SillyTavern acceptance. Stage 4 was administratively closed by user override (live verification waived); Stage 5 implementation is complete and CI-verified; Stage 6 automated regression passed 87/87, with live host acceptance outstanding.

## Stage status (2026-12-18)

- **Stage 1: Complete and live-verified.** User confirmed V4 loaded cleanly in SillyTavern at `127.0.0.1:8000`; both `Scan / Update` batches completed (`Done:9 Skip:3`); `Inspector & Wiki` modal was centered on mobile without clipping; and `Celeste Rothwell` with alias `Celeste` extracted correctly. Evidence: commit `12b1ae6`, CI Run `50254450550` (passed).
- **Stage 2: Complete and live-verified.** Commit `8462ad1`; CI Run `50258089115` passed JavaScript syntax and 20/20 tests. User confirmed the `Lunmere Magic Academy` active chat migrated into IndexedDB and preserved memory, WKW, recaps, secrets, wiki and cache statistics. The separate no-active-chat startup UI issue is being fixed in Stage 3.
- **Stage 3: Complete and live-verified.** Commit `1c418a7a`; CI Run `50259849329` passed syntax and 25/25 tests. User confirmed `v4.0.0`, zero red startup error toasts before selecting a chat, and clean IndexedDB hydration on `Lunmere Magic Academy`.
- **Stage 4: Administratively closed by explicit user override on 2026-12-18.** Implementation and automated regression evidence remain recorded below; live SillyTavern re-acceptance was waived and is **not claimed as verified**.
- **Stage 5: Implementation complete and CI-verified.** Canonical workspace identity context is integrated into extraction and reconciliation. Resolution prioritizes imported source-record and ICA character keys, then exact names/aliases, then unique first names or surnames; ambiguous candidates remain separate and cannot be auto-merged. Distinct same-name imported entities with conflicting stable keys are protected from exact and fuzzy reconciliation. Card/scenario titles remain separate metadata, and pronouns are resolved only when the transcript provides a unique antecedent. New regression coverage exercises these paths. CI Run `50343169090` passed JavaScript syntax and 87/87 regression tests on commit `f5f97b0`; live host acceptance remains outstanding because the SillyTavern instance is not accessible from this environment. Dynamic Wiki category assignment reads complete memory entries through the configured heavy backend; keyword and alias metadata are excluded from classifier input. This applies to imported records, older unedited Wiki entries repaired during one-time chat hydration, and newly extracted memories. Entries are split only when independently useful subjects are identified and exact verbatim segments preserve the entire original text; invalid or incomplete splits leave the original entry intact. Copied-body titles are replaced with concise titles (maximum 56 characters), while the full memory content is retained. Manual edits are preserved. Latest implementation commit `84fca11a120d7c6031f77af5d5dd2c7658e36fd9`; [CI Run 50300941320](https://github.com/princesparrow2004/SillyTavern-NexusMemory/actions/runs/50300941320) passed syntax and 71/71 tests. Stage 4 was administratively closed by user override and is not live-verified; Stage 5 identity grounding and reconciliation are implemented and CI-verified. Stage 6 automated regression is complete (87/87); live SillyTavern acceptance remains outstanding.
- **Stage 5 requirement recorded:** keep `character_card_title` / `scenario_title` separate from character identities. `Kaito Punched Julian` must never become a character; Kaito and Julian are resolved only from explicit identity/narrative evidence, and the punch is an event only when narrative evidence supports it. A tested title-normalization guard contract exists; extraction/context/reconciliation integration remains Stage 5.


**Stage 2 CI:** [Run 50257818651](https://github.com/princesparrow2004/SillyTavern-NexusMemory/actions/runs/50257818651) — passed on `greenfield-next`, commit `30628af52ad3a4e318ecb20a72e6a79069976af1`; syntax check passed and all 20 tests passed.
