# SillyTavern Platform Compatibility Notes

**Verified against official contributor documentation:** https://docs.sillytavern.app/for-contributors/writing-extensions/

## Extension packaging
- A downloadable UI extension has a `manifest.json` with a JavaScript entry point and optional CSS entry point.
- Third-party extensions are served from `/scripts/extensions/third-party`; use relative module imports.
- Lifecycle hooks such as `activate`, `enable`, `disable`, `update` and `clean` are optional and awaited with a documented timeout.
- The greenfield-next branch now exposes a root-level manifest, entrypoint and stylesheet that load next/src/bootstrap.js. It remains a development build until clean-instance install testing passes.

## Runtime APIs
- Obtain context from `SillyTavern.getContext()` / extension context.
- Current release context exposes `chat`, `characters`, `groups`, `characterId`, `groupId`, `chatId`, `getCurrentChatId()`, `getThumbnailUrl()`, `eventSource`, `eventTypes`, `extensionSettings`, `saveSettingsDebounced()`, `generateRaw()`, `getTokenCountAsync()`, `setExtensionPrompt()`, `loadWorldInfo()` and `saveWorldInfo()`.
- Use `getCurrentChatId()` as the read-only scope key. It resolves the active character chat or active group chat.
- Group `members` are character avatar identifiers; resolve only those members against the global character list. Do not treat the global character list as the active story roster.
- Resolve native character portraits with `getThumbnailUrl('avatar', character.avatar)`; keep the original avatar identifier separate from the resolved thumbnail URL.
- Event subscriptions use `eventSource.on(eventType, handler)`; clean up with `off` / `removeListener` as supported by the emitter.
- Event names are sourced from `eventTypes` (or legacy `event_types`), not hardcoded event-name strings.
- `MESSAGE_SENT` and `MESSAGE_RECEIVED` occur after the message is recorded but before it is rendered; `USER_MESSAGE_RENDERED` and `CHARACTER_MESSAGE_RENDERED` are separate. Edit, delete, swipe and chat-change events must be handled independently.
- Event payload shapes are not uniform. The adapter must project only known primitive identifiers and re-read a fresh immutable transcript snapshot when content is required.

## Persistence constraints
- Small JSON-serializable preferences belong in the unique extension settings namespace and are saved with `saveSettingsDebounced()`.
- The official guide warns against storing large datasets in extension settings and recommends IndexedDB-backed `localforage` (available via `SillyTavern.libs`) or another appropriate browser storage mechanism.
- Chat metadata is explicitly persisted with `saveMetadata()`. Nexus Memory Next deliberately does not use this path for story memory, because it creates coupling to SillyTavern's chat persistence lifecycle.
- Next stores story data in its own IndexedDB database, keyed by the current chat ID. The chat ID is read-only scope information; it is not a reason to write chat metadata.

## UI and safety
- Extensions run in the browser and can interact with the DOM and chat APIs. This power is not a requirement to mutate transcript content.
- Do not register a generation interceptor for memory retrieval: the documented interceptor receives a mutable chat array. Use the supported extension-prompt API for injection and keep the transcript untouched.
- World Info compatibility uses the context-provided `loadWorldInfo(name)` / `saveWorldInfo(name, data, immediately)` methods. Only a configured destination or the active chat-bound book is eligible; the adapter does not create or bind a book automatically.
- Heavy operations must be asynchronous and bounded.
- Event listeners and DOM observers must be cleaned up when chats change or the extension is disabled.
- Large image assets must not be placed in extension settings. Keep binary assets in the dedicated asset store.

## Official references
- [UI Extensions contributor guide](https://docs.sillytavern.app/for-contributors/writing-extensions/) — manifest, lifecycle, context, settings, events, generation and UI APIs.
- [Current release context implementation](https://github.com/SillyTavern/SillyTavern/blob/release/public/scripts/st-context.js) — actual context members and supported adapters.
- [Current release chat/group implementation](https://github.com/SillyTavern/SillyTavern/blob/release/public/scripts/group-chats.js) — group member avatar identifiers and roster resolution.

## Compatibility policy
- Do not depend on undocumented internal APIs where a documented context API exists.
- If a required API is undocumented, isolate it in one adapter, capability-detect it, and fail gracefully.
- Verify against the latest supported SillyTavern release during integration testing.
- Keep a minimum-version declaration and a compatibility test matrix in the release checklist.
