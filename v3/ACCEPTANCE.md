# Release Acceptance Gates

A release is blocked until all applicable gates pass.

## Data and transcript safety
- [ ] No transcript array mutation, replacement, truncation, reordering or transcript save calls from extension code.
- [ ] Automated static guard scans all production files for forbidden transcript write APIs and mutation patterns.
- [ ] Simulated chat switch, import, migration, extraction failure and storage failure leave transcript byte-for-byte unchanged.
- [ ] No cross-story memory, ingestion cursor, job or cache leakage.
- [ ] Crash/interrupted writes recover last known-good memory state.

## Memory correctness
- [ ] Full and incremental ingestion are idempotent.
- [ ] Message edit/delete/swipe/regeneration revises only evidence derived from the affected message revision.
- [ ] Character knowledge boundaries are enforced; mention does not imply presence.
- [ ] Contradictions, uncertainty, provenance and temporal validity survive save/load/export/import.
- [ ] Retrieval respects character, story and token boundaries.

## ICA and assets
- [ ] Character photos display for supported local avatar formats.
- [ ] ICA package-embedded images resolve after import.
- [ ] Image source priority is configurable.
- [ ] Missing, invalid, blocked or oversized images degrade to a placeholder without breaking ICA.
- [ ] No broken image URLs or unsafe HTML injection from imported names/assets.
- [ ] Mobile ICA layout remains usable.

## Configuration and extensibility
- [ ] Settings validate type/range and recover from malformed values.
- [ ] Live settings apply live where documented; restart-required settings are identified.
- [ ] Provider/platform differences are isolated behind adapters.
- [ ] Core logic contains no story/site/character/provider-specific hardcoding.

## Interchange
- [ ] Export/import round trip preserves supported memory and approved assets.
- [ ] Invalid package rejected or quarantined with clear diagnostics.
- [ ] Merge and replace previews are accurate and reversible.
- [ ] Source ingestion/runtime state and transcript data are never imported.
- [ ] Checksums and schema versions are validated.

## Quality
- [ ] Unit, integration, property/invariant and acceptance tests pass.
- [ ] Mobile UI, accessibility, listener cleanup and duplicate-action tests pass.
- [ ] Queue/context/cache work is bounded with configurable limits.
- [ ] No secrets, API keys or transcript content in diagnostic exports by default.
- [ ] Installation/update instructions verified on a clean SillyTavern test instance.
