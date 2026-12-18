# Nexus Memory V3

Nexus Memory V3 is a clean-room implementation of the Nexus Memory extension for SillyTavern.

## Development status

This branch is an active development build and is NOT release-ready. The original implementation remains on the main branch; development of the replacement is isolated to greenfield-next.

The V3 runtime is composed from next/src/bootstrap.js. It is designed to:
- observe chat transcripts without changing or saving them;
- store memory, snapshots, jobs and avatar assets in extension-owned IndexedDB;
- perform bounded incremental extraction and retrieval;
- enforce story and character knowledge boundaries;
- display inline character photos and import PNG cards / ZIP image packs;
- provide validated memory package import/export with preview and confirmation.

## Safety boundary

Nexus Memory Next must never mutate, replace, reorder, truncate or save SillyTavern transcript messages. Story memory is stored separately from the chat file. Imported memory packages are not transcript backups.

## Validation

See next/ROADMAP.md for implementation progress, next/FEATURE_PARITY.md for the V1/V2 comparison, next/SETTINGS_AUDIT.md for settings wiring, and next/ACCEPTANCE.md for release-blocking gates. A passing unit-test workflow alone does not mean the extension is ready for everyday use.
