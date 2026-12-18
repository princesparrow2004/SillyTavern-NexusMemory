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

V1 files have been restored into V4 and initial Stage 1 targeted fixes have been applied. A focused static regression-guard suite and separate V4 CI workflow have been added; The first CI run passed syntax checking and 10/11 static guards; its sole failure was a faulty test boundary, now corrected. The corrected rerun is queued. Live SillyTavern verification has not yet been completed. V4 is not release-ready.