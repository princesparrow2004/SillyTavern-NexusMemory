# Nexus Memory V3

A clean-room V3 successor to Nexus Memory V1/V2. This implementation is independently designed; legacy code is reference-only.

## Status

**Active implementation, not release-ready.** The development branch has a root SillyTavern manifest and entry point, and 149 automated tests pass. It has not yet passed clean-instance live SillyTavern acceptance. Do not replace a working installation with this branch until the release gates pass.

## Implemented modules

- Read-only Sillytavern transcript adapter and static transcript-write guard.
- Scoped IndexedDB memory, snapshots, engine state, assets and durable jobs.
- Incremental ingestion, configurable WKW extraction, provider abstraction, bounded context and timeouts.
- Character-aware retrieval and extension-prompt injection without editing chat messages.
- Evidence-gated character knowledge and scene presence.
- Inline character photo rendering, V1 avatar migration, native/imported source priority, PNG card/ZIP/standalone image import.
- Native World Info adapter with preview-first, one-way memory-to-lorebook synchronization.
- Memory dashboard, record inspection/edit/protection, settings, and checksummed memory package import/export.

See ROADMAP.md for verified progress, FEATURE_PARITY.md for the V1/V2 feature comparison, SETTINGS_AUDIT.md for the settings wiring audit, and ACCEPTANCE.md for remaining release blockers.

## Safety invariants

1. Nexus Memory only reads SillyTavern transcripts; it never mutates or saves chat messages.
2. Story memory, ingestion state, jobs and assets are scoped separately from transcript files.
3. Imported packages never import transcript messages or source ingestion/runtime state.
4. Character knowledge and physical presence require explicit evidence.
5. Destructive or cross-system writes require preview and confirmation.
6. Operational limits and feature behaviour use validated settings rather than story/provider/site hardcoding.
7. V1/V2 remain untouched on protected historical branches; V3 development remains on greenfield-next until independently validated.
