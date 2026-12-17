# Nexus Memory Next

A clean-room successor to Nexus Memory V1/V2. This workspace is a new implementation, not a refactor or copy of either legacy codebase.

## Status
**Discovery and architecture phase.** No production implementation is considered complete until the acceptance gates in [ACCEPTANCE.md](./ACCEPTANCE.md) pass.

## Source of truth
- [PRODUCT_SPEC.md](./PRODUCT_SPEC.md) — feature promises and expected behaviour.
- [ARCHITECTURE.md](./ARCHITECTURE.md) — boundaries, data flow and safety invariants.
- [CONFIGURATION.md](./CONFIGURATION.md) — settings catalogue and configurability policy.
- [AUDIT.md](./AUDIT.md) — V1/V2 reference audit, evidence and unresolved questions.
- [PLATFORM_COMPATIBILITY.md](./PLATFORM_COMPATIBILITY.md) — official SillyTavern API and storage constraints.
- [DECISIONS.md](./DECISIONS.md) — architectural decisions and rationale.
- [ROADMAP.md](./ROADMAP.md) — implementation sequence and completion state.
- [ACCEPTANCE.md](./ACCEPTANCE.md) — release-blocking tests.

## Clean-room rules
1. Legacy code is read-only reference material. Do not copy, port, transplant, or mechanically adapt its implementation.
2. Reimplement desired behaviour using independently designed modules and tests.
3. Never mutate, replace, truncate, reorder, or save SillyTavern transcript messages. Nexus Memory is a read-only observer of chat content.
4. All persistent writes are scoped to the active chat/story and use validated, versioned, recoverable memory storage.
5. Defaults must be useful, but operational behaviour should be configurable wherever it is safe and meaningful.
6. No platform, story, character, provider, model, or website names are hardcoded into core logic. Use adapters, registries and configuration.
7. V1/V2 remain untouched on the base branch. Development occurs on `greenfield-next` until independently validated.

## Naming
The user-facing extension name remains **Nexus Memory** unless changed deliberately. The internal workspace is called **Nexus Memory Next** to distinguish it during development.
