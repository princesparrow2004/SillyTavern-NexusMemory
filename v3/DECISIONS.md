# Architecture Decision Log

## D-001 — Clean-room implementation
**Decision:** Nexus Memory Next is independently implemented. V1/V2 are read-only behavioural references; their source code is not copied or ported.
**Reason:** Avoid carrying forward defects, hidden coupling and unsafe assumptions.

## D-002 — Separate development branch
**Decision:** All Next work begins on `greenfield-next`; legacy `main` remains untouched.
**Reason:** Preserve working references and allow independent review/rollback.

## D-003 — Transcript read-only boundary
**Decision:** Next will not call transcript save/replace APIs or mutate the chat message array. It will consume immutable snapshots/events and persist memory separately.
**Reason:** The previous transcript-loss incident makes transcript protection a release-blocking invariant.

## D-007 — Keep story memory out of chat_metadata
**Decision:** All per-story memory, ingestion state, jobs, snapshots and ICA assets are stored in extension-owned IndexedDB, partitioned by the read-only active chat ID. Do not write `chat_metadata` or call `saveChatConditional` / transcript save APIs for memory persistence. Global extension preferences may use SillyTavern's extension-settings persistence.
**Reason:** V1 and V2 both route some memory persistence through chat-save pathways. Even when only metadata is changed, that operation serializes the chat file and creates unnecessary coupling to transcript state. Removing that coupling is the strongest way to prevent memory operations from overwriting conversation content.

## D-004 — Configurable, not hardcoded
**Decision:** Operational policies are schema-driven settings with safe defaults and bounds. Platform/provider specifics live behind adapters.
**Reason:** Support different SillyTavern setups and providers without story-specific assumptions.

## D-005 — ICA avatar resolution is a first-class capability
**Decision:** Character photos are resolved and rendered through a dedicated avatar service, with local/platform-aware sources and a fallback chain. Avatar handling is tested independently of ICA memory context.
**Reason:** V2 reportedly failed to display photos where V1 displayed them; this behaviour must be explicitly audited and acceptance-tested, not assumed.

## D-006 — Import packages contain portable memory, not runtime state
**Decision:** Packages exclude source chat identifiers, ingestion cursors, processed hashes, jobs and credentials. Import preview shows destination effects before commit.
**Reason:** Prevent cross-chat contamination and accidental processing skips or transcript coupling.
