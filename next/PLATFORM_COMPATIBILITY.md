# SillyTavern Platform Compatibility Notes

**Verified against official contributor documentation:** https://docs.sillytavern.app/for-contributors/writing-extensions/

## Extension packaging
- A downloadable UI extension has a `manifest.json` with a JavaScript entry point and optional CSS entry point.
- Third-party extensions are served from `/scripts/extensions/third-party`; use relative module imports.
- Lifecycle hooks such as `activate`, `enable`, `disable`, `update` and `clean` are optional and awaited with a documented timeout.
- The final Next branch must expose a normal root-level extension manifest and entrypoint; the current `next/` workspace is a development area, not yet installable as a repository-root extension.

## Runtime APIs
- Obtain context from `SillyTavern.getContext()` / extension context.
- Event subscriptions use `eventSource.on(eventType, handler)`; clean up with `removeListener` / supported emitter removal.
- Event names are sourced from `event_types`, not hardcoded string literals.
- `MESSAGE_SENT` and `MESSAGE_RECEIVED` occur after the message is recorded but before it is rendered; rendered-message events are separate.
- Event payload shapes are not uniform. The adapter must project only known primitive identifiers and re-read a fresh immutable transcript snapshot when content is required.

## Persistence constraints
- Small JSON-serializable preferences belong in the unique extension settings namespace and are saved with `saveSettingsDebounced()`.
- The official guide warns against storing large datasets in extension settings and recommends IndexedDB-backed `localforage` (available via `SillyTavern.libs`) or another appropriate browser storage mechanism.
- Chat metadata is explicitly persisted with `saveMetadata()`. Nexus Memory Next deliberately does not use this path for story memory, because it creates coupling to SillyTavern's chat persistence lifecycle.
- Next stores story data in its own IndexedDB database, keyed by the current chat ID. The chat ID is read-only scope information; it is not a reason to write chat metadata.

## UI and safety
- Extensions run in the browser and can interact with the DOM and chat APIs. This power is not a requirement to mutate transcript content.
- Heavy operations must be asynchronous and bounded.
- Event listeners and DOM observers must be cleaned up when chats change or the extension is disabled.
- Large image assets must not be placed in extension settings. Keep binary assets in the dedicated asset store.

## Compatibility policy
- Do not depend on undocumented internal APIs where a documented context API exists.
- If a required API is undocumented, isolate it in one adapter, capability-detect it, and fail gracefully.
- Verify against the latest supported SillyTavern release during integration testing.
- Keep a minimum-version declaration and a compatibility test matrix in the release checklist.
