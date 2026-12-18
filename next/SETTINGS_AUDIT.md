# Settings Wiring Audit — Nexus Memory Next

**Audit date:** 2026-12-18  
**Target branch:** `greenfield-next`  
**Purpose:** Every control visible in the settings panel must have a real runtime consumer. A saved value with no effect is a defect, not a configurable feature.

## Wiring rules

- A setting is exposed only when its behaviour has a real consumer.
- Dynamic settings are read from the settings repository at operation time or propagated to long-lived services through the settings subscription.
- Safety invariants such as one-way Lorebook writes and preview-before-write are fixed policies, not misleading user-selectable switches.
- Unsupported controls and unused prompt templates are removed from the UI until their features exist.
- Provider selection is restricted to the only registered provider, `active-platform`; the UI must not imply other providers are registered.
- Extraction categories and Lorebook categories use dedicated checkbox controls. Retrieval ranking weights use explicit numeric controls.
- Manual Lorebook sync is an actual preview-and-confirm action; it is not a decorative button.

## Exposed controls and consumers

| Settings group | Controls | Runtime consumer / effect |
|---|---|---|
| General | `enabled`, `debugLogging`, `startupMode` | Global enable gates ingestion, prompt injection and ICA. Debug flag gates debug logs. Startup mode starts/stops automatic ingestion scheduling; manual actions remain available. |
| Ingestion | automatic, user-message inclusion, edit/swipe/delete handling, trigger mode/interval, debounce, batch size, pending cap, full scan on chat load | `IngestionScheduler` and `IngestionService`; event filtering, scheduling, bounded queue and full-scan behaviour. |
| Extraction | enabled, provider ID, temperature, input/output limits, message/record limits, timeout, retries/backoff, categories | `StructuredMemoryExtractor` and the generation provider registry. Provider ID is constrained to `active-platform`, the only registered provider. |
| WKW | enabled, trigger interval, batch size, context bound, fact cap, tracked-message cap, incremental mode, character-boundary preservation | `WkwIncrementalEngine`; batch planning, checkpoint progression and extraction validation. |
| Scene | enabled, evidence requirement, remote inclusion, tracked-state cap | `SceneContextEngine`, bootstrap scene-state persistence and context construction. Evidence requirement is updated live. |
| Retrieval | enabled, total/static/dynamic token budgets, prompt position/depth/scan, record cap, confidence, recent-message window, global/uncertain inclusion, explainability, four ranking weights | `MemoryContextInjector` and `MemoryRetriever`; ranking weights are now editable and normalized by the retrieval pipeline. |
| Reconciliation | automatic, interval auto-close, entity auto-merge, duplicate threshold, conflict confirmation, manual-edit preservation, pinned-canon protection | `RecordReconciler`, `TemporalReconciler` and reconciliation settings passed to record reconciliation. |
| Storage | snapshot count/cadence, per-asset byte limit, per-chat total asset quota | `IndexedDbMemoryStore`; snapshot pruning and enforced asset quotas. These limits update live. |
| Jobs | concurrency, retry count/delay, maximum backoff, timeout, completed-job retention, queue length | `DurableJobRunner`; concurrency, retry/backoff, lease timeout and bounded queue/history. |
| ICA | enablement, display frequency, nth interval, message scope, name matching, case/word matching, size/width/height/shape, avatar mode, variant mode/strategy, default asset, image source priority, name highlight, image/archive/ZIP/metadata limits, remote-image policy | `InlineAvatarRenderer`, `AvatarRegistry` and `IcaAssetPackageImporter`. Registry and importer limits update live. |
| Interchange | asset inclusion, default import mode, package byte limit | Bootstrap package export/import; file-size limit is enforced in both directions. |
| Lorebook | enabled, target book name, overwrite-existing, selected categories | `LorebookSyncService` and SillyTavern World Info adapter. The settings panel exposes a real preview-and-confirm sync action. |
| UI | page size | `MemoryDashboard` pagination. |
| Prompts | extraction template | `StructuredMemoryExtractor` custom extraction prompt. |

## Fixed policies (not exposed as settings)

- Lorebook direction is fixed to memory-to-lorebook. Reverse and bidirectional writes are not implemented.
- Lorebook sync always requires preview and explicit confirmation.
- Destructive entity merge/undo and memory import retain explicit confirmation.
- Only the active SillyTavern generation provider is registered.
- Transcript writes and chat-save APIs remain forbidden to the Next runtime.

## Removed from the visible settings surface because they were not wired

- `general.confirmDestructiveActions`: confirmation is a safety invariant and cannot be disabled.
- `extraction.promptProfile`: no profile negotiation/selection implementation exists.
- `storage.maxCacheEntries`: no bounded runtime cache currently consumes this setting.
- `ica.autoScanCharacterCards`: the importer exposes explicit card inspection/import; a separate automatic scanner is not implemented.
- `interchange.includeCategories`: category-filtered package export is not implemented.
- `ui.defaultView`, `ui.compactMode`, `ui.showAdvancedSettings`, `ui.showJobDetails`: no corresponding view selector, compact layout mode, advanced-settings filter or job-detail surface is implemented.
- Per-workflow prompt overrides for recap, chapter merge and retrieval are not exposed. The Next-native recap, chapter-merge and retrieval workflows exist, but use their built-in prompts/configuration rather than user-editable prompt fields.
- Lorebook direction and preview toggles: fixed safety/implementation policies, not configurable switches.

## Important remaining configuration boundaries

- Per-character ICA overrides are consumed by the renderer and can be preserved by legacy migration, but a full per-character settings editor is not yet exposed. The ICA import panel handles photo-to-character asset assignment; it does not edit every per-character recognition/display override.
- Recap/chapter actions, six memory projections, NIF interchange and `/nm` slash commands are implemented in Next and exposed through their respective actions or controls. Advanced epistemic/timeline authoring controls and full per-character ICA override editing remain incomplete, so no placeholder settings are exposed for them.
- The settings panel is schema-driven. A new setting must not be added to `settingsRules` until its runtime consumer and tests are added in the same change.
- Settings changes affecting long-lived services must be propagated by the settings subscription or explicitly marked restart-required. Current storage snapshot/asset limits, ICA registry/import limits, and scene evidence policy are propagated live.

## Verification status

- CI passed at commit `f9e2a508d9c567a93c738b32d7df78cdb8e677b6`: **153 tests passed, 0 failed** ([run 50191414559](https://github.com/princesparrow2004/SillyTavern-NexusMemory/actions/runs/50191414559)).
- Settings-panel tests verify ranking/category controls, removal of unsupported prompt/profile controls and actual Lorebook action wiring.
- Storage tests verify per-asset rejection, per-chat quota rejection and replacement accounting.
- A static wiring guard checks every schema-driven setting key against production runtime source, and verifies that unsupported controls remain hidden.

## Verification still required

1. Confirm each setting control's effect through the live runtime acceptance harness, not only by checking that it saves.
2. Test quota updates, replacing an existing asset, rejected writes, and storage recovery in a real browser IndexedDB.
3. Test startup-mode transitions and global enable/disable in a live SillyTavern session.
4. Test Lorebook preview, book selection changes, scope changes and confirmed writes against real World Info APIs.
