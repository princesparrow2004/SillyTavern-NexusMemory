# Architecture — Nexus Memory Next

**Status:** Working architecture with core modules implemented; refine after the remaining V1/V2 audit and live SillyTavern compatibility testing.

## High-level layers

```
SillyTavern Adapter (read-only chat observer, events, avatar/world-info adapters)
                 |
          Application Services
   (ingest, extract, reconcile, retrieve, import/export, jobs)
                 |
             Domain Core
 (records, evidence, identity, chronology, scenes, knowledge boundaries)
                 |
      Persistence Ports / Adapters
 (per-chat metadata, IndexedDB, snapshots, assets, settings)
                 |
        UI / Settings / Diagnostics
```

## Proposed module boundaries
- `platform/sillytavern`: event subscription, read-only transcript snapshot access, character/avatar resolution, generation hooks and version capability detection.
- `domain/schema`: canonical records, validation, migrations and schema versioning.
- `domain/evidence`: evidence, provenance, confidence, claims and retractions.
- `domain/identity`: entities, aliases, identity resolution and reversible merges.
- `domain/knowledge`: per-character knowledge, disclosure, secrets and leakage prevention.
- `domain/temporal`: event time, observation time, chronology and state transitions.
- `domain/scene`: scene lifecycle and presence semantics.
- `application/ingestion`: full/incremental ingestion, revisions, idempotency and deletion/edit reconciliation.
- `application/extraction`: engine registry, prompt construction, provider adapter contract and output validation.
- `application/reconciliation`: deduplication, contradiction handling, conflict queues and human protection.
- `application/retrieval`: ranked, bounded, character-aware memory context.
- `application/jobs`: durable queue, cancellation, retries, backpressure and progress.
- `application/interchange`: package schema, validation, preview, merge/replace and checksums.
- `application/migration`: explicit, previewable migration from supported legacy formats.
- `persistence`: IndexedDB-backed per-chat repositories, snapshots, integrity, recovery and assets. Do not persist story memory through SillyTavern `chat_metadata` or any API that saves the full chat file. Use the active chat ID only as a read-only scope key.
- `compatibility/ica`: ICA orchestration, settings, character-image resolver and safe renderer.
- `compatibility/lorebook`: optional world-info adapter and conflict-safe synchronization.
- `ui`: dashboard, views, record editor, settings, job monitor and diagnostics.

## Hard safety invariants
1. **Transcript is read-only.** No chat array mutation, no transcript save APIs, no chat replacement, no transcript import, and no writes to `chat_metadata`. The adapter exposes immutable snapshots and the active chat ID only. Story memory lives in IndexedDB under the chat ID; global settings use the extension settings namespace. Add automated static checks that reject forbidden transcript mutation/save APIs and metadata writes in Nexus code.
2. **Explicit scope.** Every record and job is bound to a stable story/chat scope. No implicit global fallback.
3. **Character knowledge isolation.** Retrieval is filtered by the active character's knowledge and scene context; uncertainty is preserved.
4. **Idempotency.** Reprocessing identical message revisions produces no duplicate evidence or records.
5. **Atomicity/recovery.** Persist validated candidate state using versioned commits/snapshots; recover from the last known-good snapshot.
6. **Import isolation.** Imported content cannot overwrite destination ingestion cursors, runtime jobs, settings, chat IDs or source-specific execution state.
7. **Bounded work.** All queues, context windows, retries, batch sizes and caches have configurable limits and safe defaults.
8. **No silent destructive action.** Replace, merge, delete, merge-entities and lorebook writes require preview/confirmation or explicit user policy.
9. **Provider independence.** Providers implement a contract; domain logic never branches on provider names.
10. **Graceful degradation.** Missing avatar, unavailable provider, IndexedDB failure or unsupported platform API cannot break core chat operation.

## Data ownership
- Transcript: owned exclusively by SillyTavern; Nexus only reads.
- Memory records: owned by Nexus, partitioned by story scope.
- Settings: extension-scoped, validated, versioned and recoverable via SillyTavern extension settings; settings persistence must never call chat-save APIs.
- Jobs: runtime metadata, scoped and recoverable; never imported from another story package.
- Assets: stored separately from records, content-type/size validated, referenced by stable IDs.
- Avatar images: resolved through a dedicated adapter; memory data may reference/import approved assets but never assume remote URL availability.

## Configuration model
Settings are schema-defined, grouped by feature and validated at load/save time. Each setting documents default, bounds, restart/live-apply behaviour, dependency, risk and UI control. Unknown settings are preserved only in a namespaced extension area; invalid values fall back safely with visible diagnostics.

## Error model
Use typed errors with stable codes, severity, recoverability and user-safe messages. Jobs must expose queued/running/retrying/failed/completed/cancelled states and meaningful progress. Retry only transient errors; invalid payloads and scope violations are terminal until corrected.

## Test strategy
- Pure domain unit tests and property-based invariants.
- Adapter contract tests using mocked SillyTavern APIs/events.
- Storage corruption, interrupted write, backup/restore and migration tests.
- Import/export round trips and hostile/invalid package tests.
- Multi-story and multi-character leakage tests.
- Long-session bounded-work tests using fixtures/mocks (not massive live AI stress loops).
- UI action, mobile, listener cleanup and ICA avatar rendering tests.
- Static transcript-read-only guard and integration acceptance tests.
