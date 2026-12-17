# V1/V2 Reference Audit

**Audit status:** Started; inventory and behaviour verification remain incomplete.
**Reference policy:** Read only. Do not copy or port code.

## Repository facts verified
- Current repository: `princesparrow2004/SillyTavern-NexusMemory`.
- Default branch: `main`; active working branch created: `greenfield-next`.
- Root manifest identifies the current package as version 2.0.0.
- Root `index.js` is the active V2 bootstrap entry point and imports `v2/` modules. It must not be casually labelled as the V1 implementation.
- V2 implementation is in `v2/`, with distinct core/domain/ingestion/extraction/persistence/retrieval/jobs/UI/compatibility modules.
- Root `IMPLEMENTATION_SPEC.md` documents V2 architecture and claims V1 compatibility/migration remains available. This is documentation evidence, not proof that each feature works.
- V2 compatibility contains separate ICA package, renderer, settings and orchestration modules.
- The root directory currently exposes only a small set of active files plus `v2/`; the exact surviving V1 source location/history still needs investigation.

## V1 ICA photo behaviour — source evidence found
Reference commit: `0618b0a343fcf06cbdc9b2a1f7b6ee8105c016f0` (V1 source snapshot, 2026-12-15).

V1 has a self-contained Inline Character Name Avatars module:
- Settings namespace: `nexusMemoryInlineAvatars`; image assets are held under `uploadedAssets` and per-character settings.
- Supports PNG-card scanning, ZIP asset-pack import and individual image uploads.
- Supports default and alternate character portraits, aliases/custom name triggers, display frequency, message scope, variant switching, avatar sizing and shape.
- Decorates rendered chat message DOM with inline images; the CSS uses `.nm-ica-avatar` and related classes.
- V1 renderer stores/resolves image URLs from per-character `defaultAvatar.url` / `altAvatar.url`; the image data and matching configuration are part of the separate ICA settings object.

## V2 ICA photo-display gap — high-confidence lead, not yet proven
Evidence in current V2:
- `v2/bootstrap.js` sets `ica: ICA_DEFAULTS`; `ICA_DEFAULTS.enabled` is `false`.
- `IcaCompatibility.getSettings()` returns the configured `ica` object whenever it exists and only falls back to `readV1InlineAvatars()` if no configured object exists. Since defaults provide an object, legacy settings may be shadowed.
- `IcaCompatibility.getAssets()` and `IcaInlineRenderer._assetsFor()` read images from the per-chat asset store (`kind: 'ica-image'`).
- V1 stored uploaded images in `nexusMemoryInlineAvatars.uploadedAssets` as hash-keyed metadata containing a server URL or compact data URL; per-character `defaultAvatar` and `altAvatar` slots reference those URLs. V1 also scanned PNG `chara`/`ccv3` metadata and embedded images, and supported ZIP image packs plus individual image assignment.
- V2 `normalizeIcaSettings()` preserves a legacy `defaultAvatar.url` field but drops the top-level `uploadedAssets` object (the V2 settings test explicitly asserts this) and does not normalize the V1 `altAvatar` slot. V2's `IcaInlineRenderer` only loads `kind: 'ica-image'` assets from the per-chat asset store. V2 package import writes package images to that store, but V1 uploaded assets are not converted there.
- V2 package import explicitly writes package ICA image assets to the per-chat asset store and sets default avatar asset IDs. That covers package imports, not necessarily legacy V1 uploaded assets.

**Conclusion:** The V2 photo regression has concrete implementation gaps, not just a vague suspicion: legacy ICA settings can be shadowed by V2's default config; V1 uploaded asset records are dropped; V1 alternate-avatar slots are not normalized; and the V2 renderer reads a different asset store. The V2 tests cover a direct legacy default URL and package-imported image assets, but do not cover migrating V1 `uploadedAssets` bytes or alternate portraits. Clean-room implementation will use a unified avatar registry with a tested legacy import adapter, PNG-card extraction, ZIP-pack import, per-character default/alternate slots, explicit source priority and graceful fallback. Do not copy either renderer.

## Transcript persistence coupling — verified design risk
- V1 imports `saveChatConditional`; its `saveChatMemory()` path persists memory stored in `chat_metadata`, and additional UI/reconciliation actions call it. The V1 source also contains a settings-save path that may call `saveChatConditional`.
- V2 imports and injects `saveChatConditional` into its SillyTavern platform adapter. `createSillyTavernChatAdapter.saveChatMetadata()` calls that API. V2's canonical persistence design stores a portable memory bundle in chat metadata (documented in the root implementation spec).
- This does not prove either version caused the reported transcript loss. It does prove that memory persistence is coupled to a whole-chat save pathway.
- **Next design response:** story memory, jobs, snapshots and ICA assets will be stored in IndexedDB, keyed by the read-only active chat ID. Next will not write `chat_metadata` or call `saveChatConditional` / chat-save APIs. Global extension preferences may use extension-settings persistence only.

## Initial behaviour inventory to verify
| Area | Audit questions | Status |
|---|---|---|
| V1 feature set | What was actually exposed and what did it promise? | Pending |
| V2 feature set | Which features are implemented, partial, absent or broken? | Pending |
| ICA photos | How did V1 resolve/render photos? Why does V2 fail? | Critical / pending |
| Ingestion | Manual, automatic, incremental, edit/delete/swipe behaviour | Pending |
| WKW | Trigger/configuration, bounded incremental processing | Pending |
| Structured memory | Record types, views, evidence, chronology, identity | Pending |
| Character knowledge | Presence semantics and leakage boundaries | Pending |
| Retrieval | Token budgets, ranking, prompt integration | Pending |
| Persistence | Per-chat isolation, snapshots, crash recovery | Pending |
| Import/export | Format, preview, merge/replace, asset handling | Pending |
| Lorebook | Sync direction, conflict handling and safety | Pending |
| UI | Actions, settings, mobile and cleanup | Pending |
| Transcript safety | Every code path that could mutate/save chat transcript | Critical / pending |

## Known historical incident
A SillyTavern chat named “Lunmere Magic Academy” was found with only its default first message remaining while imported memory records were still present. The memory-package import was not a transcript backup. Root cause has not been established. The new implementation must prevent transcript writes by design and include tests that prove the invariant.

## Confirmed V2 import-isolation patch on main
A recent patch introduced preservation of destination ingestion state for ICA package imports and a regression test. CI reportedly passed 261 tests. This patch addresses cross-package ingestion-state contamination; it does **not** establish or repair the cause of transcript loss.

## Verified V1 ICA feature inventory
- Separate enable/disable and settings namespace; global and per-character configuration.
- Character matching by full/first/last/custom aliases, exact word boundaries and match modes; ambiguous matches are avoided.
- Per-character default and alternate image slots, explicit manual protection and overwrite confirmation.
- PNG card inspection/scanning for character-card metadata and embedded image chunks.
- ZIP image-pack parsing, filename-to-character matching, duplicate/ambiguity handling, preview tray and manual reassignment.
- Individual image upload, hash-based deduplication, persistent server URL with compact data-URL fallback.
- Display frequency, message scope, size, shape, name highlighting and alternate image selection by configurable rules.
- Active chat character synchronization, rendered-message reprocessing, debounced updates, DOM cleanup and mobile manager UI.

## V2 ICA test coverage gap
- V2 settings tests assert legacy `uploadedAssets` is discarded after normalization.
- V2 renderer tests exercise direct URL fallback and assets already present in the V2 asset store.
- V2 integration test exercises a legacy `defaultAvatar.url` settings object with an injected decorator, not end-to-end image resolution from V1 uploaded asset records.
- No inspected test demonstrates a V1 PNG-card image or V1 ZIP-pack asset surviving migration and rendering in V2.

## Audit evidence format
For each feature record:
- source file(s) and relevant symbols;
- user-visible promise;
- actual execution path;
- test coverage and observed result;
- classification: verified / partial / promised-unverified / defective / absent;
- clean-room requirement and design notes.

## Unresolved
1. Locate surviving V1 implementation in current repository history or user-provided reference files.
2. Inspect ICA renderer and asset/avatar handling in V1 and V2.
3. Verify all V2 UI actions against runtime behaviour, not only implementation spec.
4. Inspect all transcript access/save/mutation paths and classify risk.
5. Review official SillyTavern extension APIs and compatibility expectations.
