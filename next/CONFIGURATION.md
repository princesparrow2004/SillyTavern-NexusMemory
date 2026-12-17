# Configuration Catalogue — Nexus Memory Next

**Status:** Partially implemented. The live schema and settings panel now cover general, ingestion, extraction, WKW, scene, retrieval, reconciliation, storage, jobs, ICA, interchange, lorebook and UI groups. Some per-record and advanced policies remain under development.

## Policy
- Prefer user-configurable behaviour with validated sensible defaults.
- Do not expose meaningless or unsafe knobs merely to maximize setting count.
- Every setting has a documented default, range/enum, impact, live/restart semantics and dependency.
- Settings are grouped by feature and can be exported/imported separately from story memory.
- Settings import is opt-in and previewed; never silently replace user settings.
- Advanced settings may be collapsed, not hidden from documentation.
- Per-story overrides may override global defaults only where explicitly supported.

## Planned groups
| Group | Candidate controls |
|---|---|
| General | Enable extension/features, active story scope, status verbosity, startup behaviour |
| Ingestion | Manual/automatic mode, trigger interval, debounce, message batch size, backlog cap, edit/delete handling |
| Extraction | Engine toggles, record categories, provider/model selection, temperature where supported, input/output token and message limits, records per run, timeout, retry count and backoff |
| Context | Recent-message window, maximum input tokens, summarization strategy, context redaction |
| WKW / incremental knowledge | Enablement, trigger policy, batch size, bounded context, checkpoint interval, maximum tracked message revisions, retry policy |
| Reconciliation | Auto-merge thresholds, duplicate detection, conflict policy, protected fields, confirmation requirements |
| Character knowledge | Strictness, inference policy, disclosure handling, remote/physical presence rules |
| Retrieval | Token budget, record budget, ranking weights, recency, confidence threshold, category filters, global-memory inclusion |
| Jobs | Concurrency, retry/backoff, timeout, pause/resume, queue limits, retention |
| Storage | Snapshot cadence/count, backup policy, integrity checks, cache limits, asset quotas |
| Interchange | Export sections, compression, asset inclusion, import merge/replace policy, validation strictness |
| ICA | Enablement, image source priority, image fit/size, placeholder behaviour, scene context budget, per-feature controls |
| Lorebook | Enablement, direction, matching rules, conflict policy, preview-before-write |
| UI | Compact mode, pagination, default view, progress detail, mobile layout preferences |
| Diagnostics | Logging level, in-memory log cap, export diagnostics with redaction |

## Provider capability negotiation
Provider settings must be driven by adapter capability metadata rather than hardcoded provider branches. Unsupported parameters are omitted or visibly disabled. Credentials remain in the platform's secure settings mechanism and are never included in exports or diagnostic bundles.
