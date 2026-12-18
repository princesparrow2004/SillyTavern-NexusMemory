# Product Specification — Nexus Memory Next

**Status:** Draft; feature inventory is being reconciled against V1/V2 behaviour and prior project requirements.

## Product goal
Provide reliable, story-scoped, character-aware long-term memory for SillyTavern roleplay and narrative chats. The extension observes conversations, extracts structured memory, maintains consistent world state, and supplies compact relevant context to generation without altering the transcript.

## Core capabilities
1. **Memory capture**
   - Manual full-chat ingestion and incremental ingestion of new/edited/deleted/regenerated/swiped messages.
   - Idempotent processing with stable message identity/revision tracking.
   - Configurable automatic extraction triggers, batching, context limits, concurrency, retries and backlog limits.
   - Separate incremental WKW extraction with configurable message threshold, batch size, context window, maximum facts per run, tracked revision window and character-boundary enforcement.
   - Independent enable/disable controls for extraction engines/categories.
2. **Structured memory**
   - Story/world entities, character profiles, facts, events, relationships, states, rules, secrets/knowledge claims, recaps and chapter summaries.
   - Provenance/evidence links, confidence/uncertainty, temporal validity, lifecycle and user protection/pinning.
   - Duplicate detection, alias resolution, contradiction handling and controlled merging.
3. **Character knowledge and scene awareness**
   - Track what each character knows, suspects, misunderstands, conceals or has not learned.
   - Distinguish physical presence, remote communication, mention, memory, expectation, departure and unknown presence.
   - A name mention alone must never establish physical presence.
   - Prevent information leakage between characters.
4. **Memory views**
   - Rolling recaps, chapter archives, dynamic wiki, character states, secrets and pinned canon.
   - Search, filters, record inspector, editing, provenance inspection and protected records.
5. **Retrieval and generation context**
   - Token-budgeted retrieval with configurable limits and ranking.
   - Character-aware and scene-aware context filtering.
   - Explicit separation of story-local and deliberately shared/global memory.
   - Cache invalidation on relevant memory or chat changes.
6. **Persistence and reliability**
   - Versioned per-chat storage, integrity checks, backups/snapshots, recovery, migrations and idempotent startup.
   - Storage failure must not cause transcript writes or data loss.
   - Never silently fall back to a different story or global scope.
7. **Interchange**
   - Validated, previewable, checksummed memory package export/import.
   - Merge and replace semantics with explicit preview and confirmation.
   - Importing memory must never import transcript-ingestion cursors, processed-message hashes, chat identifiers or source runtime state into a different destination.
   - Preserve unknown extension fields where safe; quarantine invalid records instead of silently accepting them.
8. **ICA (In-Character Assistant / scene compatibility)**
   - Native compatibility layer and configurable settings.
   - Character photos/avatars must display reliably inline beside matching character names.
   - Support per-character default and alternate portrait slots, aliases/name matching, configurable display frequency/scope/size/shape, optional name highlighting and safe variant selection.
   - Support individual image upload, PNG-card metadata/embedded-image extraction, and ZIP image packs with preview, duplicate detection, ambiguity handling and manual reassignment.
   - Migrate V1 avatar settings and both portrait slots through a dedicated compatibility importer; never discard legacy asset references silently.
   - Resolve imported assets, native SillyTavern avatar paths and approved local image sources through a documented priority chain.
   - Image failures must degrade gracefully to initials/placeholder and must not break ICA.
   - No assumption that a character image URL is publicly fetchable; use platform-supported local/avatar resolution and safe fallbacks.
9. **Lorebook/world-info compatibility**
   - Optional, configurable, bidirectional or one-way synchronization modes only where conflict semantics are explicit.
   - Avoid destructive overwrite; preview and preserve provenance.
10. **User interface**
    - Responsive desktop/mobile interface, accessible controls, clear status, job progress, errors, settings validation and recovery tools.
    - No duplicate listeners, stale handlers, leaked observers or repeated unchanged DOM work.
11. **Extensibility**
    - Provider, platform, storage and extraction adapters behind stable interfaces.
    - Optional feature modules can be disabled independently.
    - No provider-specific or story-specific logic in the domain layer.

## Candidate enhancements (must justify cost and safety before implementation)
- Memory health dashboard: stale/contradictory/unreferenced records and storage integrity.
- Dry-run extraction preview and diff before applying changes.
- Per-record audit trail and reversible edits/merges.
- Configurable retention/compaction and safe archival.
- Exportable diagnostic bundle with secrets/tokens/chat text excluded by default.
- Retrieval explanation panel showing why each memory was selected.
- Provider capability checks and model-specific output validation without provider lock-in.

## Explicit non-goals
- Editing or reconstructing the user's transcript.
- Automatically sending chat content to a provider without explicit configuration/consent.
- Hardcoded assumptions about a specific story, character, FictionLab site, AI provider or model.
- Treating an imported memory package as a transcript backup.
- Unreviewed destructive sync between memory and lorebooks.

## Definition of feature status
Every feature is tagged **verified in reference**, **partially present**, **promised/unverified**, **known defective**, **new proposal**, or **deferred**. A UI label or implementation note alone does not prove the feature works.
