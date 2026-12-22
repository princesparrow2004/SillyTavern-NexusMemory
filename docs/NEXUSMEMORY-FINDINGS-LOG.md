# NexusMemory scoped findings log

**Repository:** `princesparrow2004/SillyTavern-NexusMemory`  
**Scope:** Original NexusMemory only. Active audit areas: WKW, extraction quality, and prompt injection. All unrelated audit sections are out of scope unless they directly affect these areas.

## Verification rules

- A finding is closed only when the implementation change, a targeted regression test, and passing CI are recorded.
- A source inspection alone does not count as runtime verification.
- Each merged PR must update this log and the master audit checklist with its commit SHA, test name(s), and CI result.
- Live SillyTavern behavior remains separate from automated verification.

## Previously merged and verified work

| Finding / area | Change | Commit | Regression evidence | CI |
|---|---|---|---|---|
| Reconciliation: negation and normalization | PR #17 corrected negation polarity handling and normalization order. | `8b87ef70f360032773d57edcf677d49837945298` | `factValuesConflict` negation/normalization tests in `tests/memory-core.test.cjs`. | Post-merge run #50690723064 passed. |
| Reconciliation: fact-key-aware conflicts | PR #18 separated structured same-key contradiction detection from general value conflict checks. | `cc8c74da19c45e15e1bfe7248a50657d71613744` | Complementary keys, same-key equivalent values, unstructured prose, and explicit-key conflict tests in `tests/memory-core.test.cjs`. | PR run #50691009019 and post-merge run #50691054632 passed. |
| WKW: secret owner vs. knowers; structured facts | PR #19 stopped inferring that a secret's subject automatically knows it; added structured fact metadata and evidence-backed reconciliation. | `832769d8d5e26ed830d704e4abd1379692bd48cb` | Secret-owner/knower regressions and structured-fact reconciliation tests. | PR run #50691674653 passed. |
| Legacy Wiki/Secrets fact metadata | PR #20 hydrates only explicit key-value facts into structured metadata, preserving source text and avoiding prose inference. | `cbbcd6ead7d14b6d19a5c2f01f30922bde35f6ec` | Legacy Wiki/Secrets hydration, idempotence, metadata exclusion, prose-preservation, and bullet/semicolon parsing tests. | PR run #50692225248 and post-merge run #50692294719 passed. |

## Current finding

### WKW-INJ-001 — Scene-presence heuristic can mark absent characters present

- **Status:** Fixed, CI-verified, and merged in PR #24.
- **Severity:** High (potential secret-knowledge exposure through WKW prompt injection).
- **Baseline:** `main` at `d080ef14dd2679c3ffaf2b603e14007a6d52e8e6`.
- **Evidence:** Baseline `index.js`, `getWkwPresentChars`. The previous heuristic searched an 80-character window before and 120-character window after the first name occurrence for any physical-action verb. An action belonging to a different character could therefore mark the named character present. It also treated departure verbs such as “left” as positive presence evidence and never removed that character from the present set.
- **Expected:** Presence evidence should be tied to an action associated with that character, not a nearby action belonging to someone else. An explicit departure should remove the character from the present set for that message.
- **Actual:** A transcript such as “Inés entered the room. Julian was across town.” could mark Julian present because “entered” fell inside the broad context window around his name. “Julian left the room” also marked Julian present.
- **Impact:** When WKW filters facts by present characters, a false-positive present character who is a confirmed knower can cause a private fact to be included in the shared injected prompt.
- **Fix under review:** Narrow presence matching to an action following that character's own mention within the same clause, and treat explicit leave/depart/exit actions as removal from the present set. This is deliberately conservative: ambiguous mentions are not promoted to presence.
- **Code commit on PR branch:** `8548f1fd51aa64c64027d6f706dfccd1dd5d9bf4`.  
**Regression fixture correction:** `9fec6ce9f023cb0968bf4157d9f1aa46806ca850`.  
**Squash merge commit:** `48d51ef59d9973d8abc0d0a87cad90376f686724`.
- **Regression test added:** `WKW scene presence ignores unrelated nearby actions and clears explicit departures` in `tests/wkw-regression.test.cjs`.
- **CI:** PR run #50693847329 passed: all 85 tests and the JavaScript syntax check. The earlier run #50693725820 failed only because the new test fixture used a first name while the test roster required the canonical full name; this was corrected and the rerun passed. PR #24 was merged as `48d51ef59d9973d8abc0d0a87cad90376f686724`.

### WKW-INJ-002 — Unambiguous first-name references are missed by presence detection

- **Status:** Fixed, CI-verified, and merged in PR #26.
- **Severity:** Medium (false-negative presence can suppress relevant WKW context for a character who is actually in the scene).
- **Evidence:** Baseline `index.js`, `getWkwPresentChars`, compared message speaker names and transcript mentions only against the full canonical roster name. A character canonically stored as `Julian Cross` was not detected from a message speaker or narration that used only `Julian`, even when that first name uniquely identified one roster member.
- **Expected:** Resolve a first-name speaker or mention only when it maps to exactly one canonical roster character. If multiple roster members share that first name, do not guess.
- **Actual:** A unique first-name mention did not mark the canonical character present, causing WKW's present-character filter to omit that character's relevant known facts.
- **Impact:** Under-injection rather than a secret leak: a character may fail to receive WKW guidance despite being present. Ambiguous names must remain unresolved to avoid attributing presence to the wrong character.
- **Fix under review:** Reuse the existing exact/unique-prefix roster resolver for speaker names and add the first token as a presence alias only when it resolves uniquely.
- **Code commit on PR branch:** `9b138b59366a4124e22d3cc55d9a042dc7307970`.  
**Final test-helper commit:** `1b0780bb0cda97494a7ccd3b0ac2fd1679579b5f`.  
**Squash merge commit:** `5248bda507a079d57f94f9223647ee2150430d3b`.
- **Regression test added:** `WKW presence resolves unique first-name aliases but rejects ambiguous ones` in `tests/wkw-regression.test.cjs`.
- **CI:** PR run #50694259120 passed all 86 tests and the JavaScript syntax check. Earlier attempts #50694082725 and #50694196044 failed because the test harness omitted the roster resolver and then had a malformed helper replacement; the final corrected test harness passed. PR #26 merged as `5248bda507a079d57f94f9223647ee2150430d3b`.

### WKW-EXTRACT-001 — Existing-fact updates discard knowledge-event source references

- **Status:** Fixed, CI-verified, and merged in PR #29.
- **Severity:** High (knowledge can remain assigned after the disclosure evidence is edited or deleted).
- **Evidence:** `runWkwExtraction` builds `evidenceWindow` from earlier scene-context messages plus the current candidate batch. `normalizeWkwKnowledgeForRoster` correctly collects both item-level and per-event `sourceMsgIdx` values and resolves them into `normalizedKnowledge.sourceMsgRefs`. New facts use those normalized refs. The existing-fact branch instead called `getWkwSourceRefsForItem(it, batch, activeChat)` again, passing only the current candidate batch and only the raw item's top-level `sourceMsgIdx`. This drops references supplied solely by `knowledgeEvents` and references to earlier scene-context messages.
- **Expected:** Existing-fact updates must merge every validated source reference returned by normalization, including event-only and earlier-scene-context references.
- **Actual:** The knowledge ledger can gain a later `known` event without the corresponding source message being added to `item.evidence.sourceMsgRefs`. `reconcileWkwOnMessageChange` relies on those refs to detect edits/deletions, so the knowledge state may remain stale.
- **Impact:** A deleted disclosure can leave a character incorrectly marked as knowing a secret, risking later WKW injection leakage.
- **Fix under review:** Use `normalizedKnowledge.sourceMsgRefs` in the existing-fact update path, matching the new-item path.
- **Code commit on PR branch:** `6ef25fae83a329d790d10050dac3dd5de874a8a5`.  
**Regression-test commit:** `30f4ffc5628f1895070b2208176d84a6f3823210`.  
**Squash merge commit:** `dd409b771f8451b79b4bcd5ebe8cb15f384bd88c`.
- **Regression test added:** `WKW existing-entry updates retain source refs from knowledge events in prior scene context` in `tests/wkw-regression.test.cjs`.
- **CI:** PR run #50694477467 passed the full test suite and JavaScript syntax check. PR #29 merged as `dd409b771f8451b79b4bcd5ebe8cb15f384bd88c`.

### WKW-EXTRACT-002 — Partial source loss leaves stale knowledge events active

- **Status:** Fixed, CI-verified, and merged in PR #31.
- **Severity:** High (a deleted/edited disclosure can leave a character marked as knowing a secret).
- **Evidence:** `reconcileWkwOnMessageChange` built a set of current source references, removed stale refs, and retained an automatic entry whenever at least one other source ref survived. It did not remove or replay the `knowledgeLedger.history` event supported by the stale source. For an existing fact with both an original fact source and a later disclosure source, deleting the disclosure kept the original ref and the stale `known` event.
- **Expected:** If any source supporting an automatic WKW entry changes or disappears, the entry must not retain knowledge derived from that stale source. Its fact and knowledge history should be rebuilt from the current transcript.
- **Actual:** The entry and its old knowledge ledger survived as long as one unrelated source ref remained. `injectWkwPrompt` then rebuilt the prompt from the unchanged stale ledger.
- **Impact:** A character may continue to be treated as knowing a secret after the only disclosure that established their knowledge was edited or deleted.
- **Fix under review:** Conservatively invalidate the entire automatic entry whenever any tracked supporting source ref is stale, then rewind the extraction cursor to the earliest source ref so the fact and knowledge distribution can be re-extracted. Manual and legacy entries without safe source refs remain preserved.
- **Code commit on PR branch:** `89c6ba5f9da118992c812b8c4ff48947cdd3be49`.  
**Regression-test commit:** `589c11a1d7752a1593b47afcbd481844d114be26`.  
**Squash merge commit:** `7092f84f8d73814c636e7979d6eab371854a4c2c`.
- **Regression test added:** `WKW source reconciliation invalidates an entry when any supporting message changes` in `tests/wkw-regression.test.cjs`.
- **CI:** PR run #50694732279 passed the full test suite and JavaScript syntax check. PR #31 merged as `7092f84f8d73814c636e7979d6eab371854a4c2c`.

### WKW-EXTRACT-003 — Older knowledge histories may lack per-event source refs

- **Status:** Fixed, CI-verified, and merged in PR #33.
- **Severity:** High for legacy automatic entries with knowledge history but incomplete item-level source refs.
- **Evidence:** PR #29 fixed source-ref collection for new existing-entry updates, and PR #31 invalidates entries when any tracked source changes. However, automatic entries created/updated before PR #29 can already contain `knowledgeLedger.history[].sourceMsgIdx` and `evidenceQuote` without a corresponding `item.evidence.sourceMsgRefs` entry. The reconciliation path previously treated those untracked events as legacy and could not detect their disclosure being edited/deleted.
- **Expected:** During mutation reconciliation, recover a missing event reference only when its exact evidence quote identifies one unique current message. If a previously tracked source is gone, or the quote cannot be located unambiguously, invalidate the automatic entry rather than preserve unsupported knowledge.
- **Actual:** Older history could remain untracked, so source mutation might not invalidate its knowledge event.
- **Impact:** A legacy automatic entry could retain stale knowledge after a disclosure was removed, despite the newer source-reference protections.
- **Fix under review:** Backfill event refs only from a unique exact-quote match; update shifted event indices; invalidate when evidence is missing/ambiguous or a previously tracked source is stale. Persist any recovered refs and re-indexed history even when the entry remains valid. Manual entries remain untouched.
- **Code commits on PR branch:** `c158320c8b631e36351c7cc8b715724f9c78b8bc`, `456bcf802a3d9dcd3bc21820b7d98ba005019040`, `1767f47406ba0a4de55a40d1b3633f5bec57c4cf`, `9713b0cf9656ef7885864cd476857463b91c3740`.  
**Final test assertion commit:** `a4d2cb53ae24634f3c9d88eabe98b768cfde452b`.  
**Squash merge commit:** `269c8e397f4f7bd704020ae3fcdcba91ca11930a`.
- **Regression-test commits:** `cfa139a6d6bd24b027cf75b1e2cbf936a7bc7fa2`, `f0c02e4716376e8ff7f0d3de95fbb1f85a34688d`, `a4d2cb53ae24634f3c9d88eabe98b768cfde452b`, `e5faf9b842feacdbf1aa936cdc276604f1e704b4`.
- **Regression tests added:** `WKW reconciliation backfills missing legacy event refs from exact evidence quotes`; `WKW reconciliation does not re-anchor a previously tracked deleted disclosure to a repeated quote`; `WKW legacy source backfill rejects duplicate evidence quotes`; `WKW reconciliation persists source-ref backfills and re-indexed history`.
- **CI:** PR #33 run #50695184918 and persistence follow-up PR #35 run #50695407337 both passed all tests and the JavaScript syntax check. PR #33 merged as `269c8e397f4f7bd704020ae3fcdcba91ca11930a`; PR #35 merged as `3653f1ca148fab6bf6eedb2455b8819e7b4fb490`.

### WKW-INJ-003 — Mutation reconciliation errors can leave stale WKW prompt injected

- **Status:** Fixed, CI-verified, and merged in PR #37.
- **Severity:** High (stale secret knowledge can remain in the model prompt after a message mutation).
- **Evidence:** The WKW message-delete, swipe, swipe-delete, and update handlers caught reconciliation errors only to update the status message. In addition, the save-failure rollback in `reconcileWkwOnMessageChange` restored the old in-memory data and rethrew without clearing the previously injected WKW prompt.
- **Expected:** If message-mutation reconciliation fails for any reason, clear the dynamic WKW prompt immediately. A stale prompt must not remain active while the transcript and memory disagree.
- **Actual:** A deleted/edited disclosure could trigger a reconciliation or save error while the old injected prompt remained in place.
- **Impact:** The model could continue receiving a secret-knowledge assignment that the current transcript no longer supports.
- **Fix under review:** Clear WKW injection on reconciliation save rollback and in all four message-mutation handler error paths; preserve error status reporting.
- **Code commit on PR branch:** `77dd0ce6a77cf8aa3f122d82196a7044e916e470`.  
**Regression-test commit:** `d8e8a479a3fc81fd5d107bc5091b0fd8a70218ec`.  
**Squash merge commit:** `23e54e3af05cb8e28008f2bd75a78ce9f0db7683`.
- **Regression test added:** `WKW mutation reconciliation clears injected knowledge when reconciliation fails` in `tests/wkw-regression.test.cjs`.
- **CI:** PR run #50695608558 passed the full test suite and JavaScript syntax check. PR #37 merged as `23e54e3af05cb8e28008f2bd75a78ce9f0db7683`.

### WKW-EXTRACT-004 — Automatic facts can be accepted without any source reference

- **Status:** Fixed, CI-verified, and merged in PR #39.
- **Severity:** Medium (untraceable automatic facts cannot be safely reconciled after message edits/deletions).
- **Evidence:** `buildWkwExtractionPrompt` asks every fact to cite one or more exact message indices and includes item-level `sourceMsgIdx` in its output shape. `normalizeWkwKnowledgeForRoster` returns an empty `sourceMsgRefs` array when neither the item nor its knowledge events provide a valid source index. `runWkwExtraction` previously still created a new automatic item with that empty array.
- **Expected:** An automatic fact must have at least one valid, stable source reference before it can be added or used to update an existing fact.
- **Actual:** A model response with a fact but no valid source references could still create an automatic WKW item. Reconciliation treats empty-ref entries as legacy/untracked and cannot invalidate them when their supposed source is edited or deleted.
- **Impact:** Untraceable automatic facts can persist without verifiable transcript support and cannot participate in safe mutation reconciliation.
- **Fix under review:** Require `normalizedKnowledge.sourceMsgRefs` to contain at least one valid keyed reference before processing the fact. This still allows a fact with no explicit item-level source index when a validated knowledge event supplies a valid source reference.
- **Code commit on PR branch:** `45220355b62d433f54266904b0fc5f50be1c44ec`.  
**Regression-test commit:** `2b9e7adbaaa0ceb72c59217f8e11811ae7bfe155`; test-loader correction `e56b5cce432655ac718da0443c1f0f2ac408c311`.  
**Squash merge commit:** `5c1c61a2840b8c8979b9b81f265235affd3125c6`.
- **Regression-test commit:** `2b9e7adbaaa0ceb72c59217f8e11811ae7bfe155`.
- **Regression test added:** `WKW extraction rejects facts without verifiable source references` in `tests/wkw-regression.test.cjs`.
- **CI:** PR run #50695857160 passed all tests and the JavaScript syntax check. PR #39 merged as `5c1c61a2840b8c8979b9b81f265235affd3125c6`.


## Injection visibility regression coverage

- **Status:** Verified and merged in PR #41.
- **Coverage:** `WKW prompt injection respects present-knower filtering and explicit visibility settings` in `tests/wkw-regression.test.cjs`.
- **Assertions:** With `filterByPresentChars=true` and `hideUnknownFacts=true`, a fact is omitted when no confirmed knower is present; it is included with the correct Known/Unknown distribution when a confirmed knower is present; disabling present-character filtering intentionally restores unfiltered visibility.
- **Test commit:** `5022ccfb3f51e8d080f3c7f98418ee8c02227aab`.  
**Merge commit:** `184c548a3fb9f2b3ad3df0b9d6f9123cf9d88c65`.
- **CI:** PR run #50696161009 passed all tests and the JavaScript syntax check.

### WKW-INJ-004 — Prompt cache signature omits rendered legacy-claim metadata

- **Status:** Fixed, CI-verified, and merged in PR #42.
- **Severity:** Low/Medium (the prompt can retain stale unverified-claim labels after an import or ledger update).
- **Evidence:** `buildWkwInjectionText` renders each ledger entry's `legacyClaim` in the `Unverified legacy claims` line. The previous `injectWkwPrompt` item signature included item ID, fact, Known By, Unknown To, and `manualEdited`, but not `legacyClaim`. If that metadata changed while those fields stayed the same, the cache equality check returned early and retained old prompt text.
- **Expected:** The cache signature must include every item/ledger field that affects rendered injection text.
- **Actual:** A legacy-claim metadata change could be invisible to the cache.
- **Impact:** The model could receive stale classification context about an unverified legacy knowledge assertion.
- **Fix under review:** Build a deterministic signature from item ID, fact, manual-edit state, and every rendered ledger character/state/legacyClaim tuple.
- **Code commit on PR branch:** `aa4f92e457b1f5831c38e2c7e250ca50192815fe`.  
**Regression-test commit:** `1811fa4daab080e65f71cdbe5178103a6329c8ac`.  
**Squash merge commit:** `d32e80051e12e72c8c25d95c36cb8a2bcbe9e031`.
- **Regression-test commit:** `1811fa4daab080e65f71cdbe5178103a6329c8ac`.
- **Regression test added:** `WKW prompt cache signature changes for every rendered knowledge-state field` in `tests/wkw-regression.test.cjs`.
- **CI:** PR run #50696306784 passed all tests and the JavaScript syntax check. PR #42 merged as `d32e80051e12e72c8c25d95c36cb8a2bcbe9e031`.

### WKW-KNOW-001 — Suspicion was conflated with uncertainty

- **Status:** Implemented, CI-verified, and merged in PR #44.
- **Severity:** Medium (story state loses the distinction between active suspicion and no established awareness).
- **Evidence:** The WKW ledger previously allowed only `known`, `unknown`, and `uncertain`. The extraction prompt directed ambiguous suspicion into `uncertain`, and injection had no separate way to tell the model that a character actively suspected a fact without confirmation. The wider extension already stores `suspectedBy` for Secrets, but WKW did not.
- **Expected:** WKW should represent suspicion separately from confirmed knowledge, explicit ignorance, and no established awareness. A suspected fact must never be labelled or injected as confirmed knowledge.
- **Actual:** Suspicion and no established awareness were merged into the same `uncertain` state.
- **Fix under review:** Add a `suspected` ledger state, extraction instruction, separate prompt-injection section, manual editor field, entry-list display, and import/export validation. Preserve manual legacy `suspectedBy` as suspected; keep automatic legacy claims unverified rather than promoting them.
- **Key implementation commits:** `4066c09980e51d00b51f9b46fa76af9e313d010a`, `191b40ba698ff82e0db58075cd65caa9c22da021`, `0e19f5f02e1050bf4b62b3249603146945ab542d`, `8aa8163e9d600c30bd83f986ddc502246e4c9685`, `aeea8fce7695ec7ce4bd13aea32f819a1b0f5551`, `5e4660d26d84acb1f18e6ca9b095b90e03decd5e`.
- **Regression-test commits:** `2ce2b45eb6da6622fd949f31f42cd697a894d9a4`, `908eb918567280d15a9c517a82bbdd6629ec5a57`, `1c8c034bf2c3952ba048727fe17f5207569ba994`, `bcb90d04bcfdb83d4217a86016eca71ad7e66ad8`, `5772bc1c25290a97e04eae871c895f1198038b06`, `3acdde27e02c53e1aa953855170a235c6e8e122f`, `212944b4143c5e247d5c9042de7293ad6120bb2d`.
- **Regression coverage:** Suspected-to-known progression, legacy manual/automatic migration, prompt instructions, roster projection, import validation, manual editor persistence, injection separation, and default hiding when the suspected character is absent.
- **CI:** PR run #50697594018 passed all tests and the JavaScript syntax check. PR #44 merged as `a6e48fcced305165b2f6bef45eef0b4a0abcb22e`.


## WKW prompt presence/roster cache signature coverage

- **Status:** Verified and merged in PR #46.
- **Coverage:** `WKW prompt cache presence signature changes with roster and present-character changes` in `tests/wkw-regression.test.cjs`.
- **Assertions:** The signature changes when present characters or the roster changes and remains stable when only input ordering changes.
- **Implementation/test commit:** `1d48cdb04b8bb519766a082d16d61707f2041ccb`.
- **Merge commit:** `f64380c4906762d0ed3edfe7e41f7345aafc73c7`.
- **PR CI:** Run #50697913211 passed all tests and the JavaScript syntax check.
- **Post-merge CI:** Run #50697979482 was queued at the time of this documentation update.

## Remaining scoped audit work

### WKW — automated checks verified
- [x] Separate confirmed, suspected, explicitly unknown, and uncertain states, including later suspected-to-known progression. (PR #44; tests: `WKW suspected knowledge stays distinct from confirmation and can later become known`, `WKW extraction prompt explicitly separates suspicion from confirmed knowledge`.)
- [x] Preserve roster growth, unambiguous aliases, ambiguous-name rejection, and active-group roster membership. (Tests: `ledger entries absent from the current roster are preserved and restored when the roster grows`, `first-name ledger aliases resolve only when the roster match is unambiguous`, `active group members are included in the story roster even before they speak`.)
- [x] Preserve import/manual knowledge boundaries and reject overlapping manual states. (Tests: `WKW JSON import preserves ledger fields and merges duplicate fact histories`, `legacy manual Known By assertions are preserved distinctly from auto legacy assertions`, `WKW JSON import accepts suspected state and rejects overlapping manual states`.)
- [x] Reconcile source-backed facts after message edits/deletions, including legacy backfill and fail-closed error handling. (PRs #33, #35, #37; regression tests in `tests/wkw-regression.test.cjs`.)
- [ ] Live-test partial knowledge, suspicion, mistaken beliefs, rumours, staged disclosures, and corrections across real extraction batches.
- [ ] Live-test group-scene presence detection, aliases, departures, and large casts against realistic transcripts.

### Extraction quality — automated checks verified
- [x] Prompt-level atomicity and rumour/belief separation; event-level roster, state, quote, and source-index validation. (Tests: `WKW extraction prompt requires atomic facts and separates rumours from underlying claims`, `knowledge events require a canonical character, valid state and source evidence`.)
- [x] Retry index mapping, chat-change cancellation, abort handling, and source-provenance reconciliation. (Tests: `WKW full-chat retry maps transcript message indices to filtered candidate offsets`, `WKW background visibility wait exits when the chat changes`, `WKW background visibility wait exits when its scan is aborted`.)
- [ ] Live-test multi-clause extraction, partial disclosures, overhearing, public announcements, mistaken beliefs, corrections/retractions, long messages, and multi-batch extraction for omissions or duplicates.

### Injection — automated checks verified
- [x] Present-knower filtering and explicit visibility settings. (PR #41; test: `WKW prompt injection respects present-knower filtering and explicit visibility settings`.)
- [x] Distinguish suspected from confirmed knowledge and keep unconfirmed/unknown facts out of the default filtered prompt when no eligible character is present. (PR #44; tests in `tests/wkw-regression.test.cjs`.)
- [x] Fail closed on message-mutation reconciliation errors and include rendered ledger fields plus roster/presence in cache invalidation. (PRs #37, #42, #46; tests: `WKW mutation reconciliation clears injected knowledge when reconciliation fails`, `WKW prompt cache signature changes for every rendered knowledge-state field`, `WKW prompt cache presence signature changes with roster and present-character changes`.)
- [ ] Live-test roster/presence cache refresh, group-chat behavior, token-budget truncation, prompt placement, chat switching, and disabling injection in SillyTavern.

## Stop condition

Automated work for the scoped WKW, extraction-quality, and injection paths is complete: PR #46 passed CI and merged. Stop code work and provide only the remaining live SillyTavern tests. Do not expand into unrelated audit sections or general refactoring. Do not expand into unrelated audit sections or general refactoring.


---

## 33. FACT-MERGE-001 — Normalized key/value fact de-duplication

- **Status:** Merged, PR CI-verified, and post-merge CI-verified.
- **Finding:** Explicit fact extraction previously de-duplicated only by raw lowercased text. Formatting variants of the same relation/value could survive as duplicate facts, even though reconciliation uses normalized key/value identity.
- **Change:** Added a shared de-duplication helper using `normalizeFactKey(key)::normalizeFactValue(value)`. Applied it to explicit fact extraction, legacy Wiki/Secrets hydration, and structured fact reconciliation. The first valid representation is retained; distinct values remain distinct; unrelated malformed metadata entries are preserved.
- **Regression tests:** `extractFactPairs de-duplicates by normalized key and value, not raw spelling`; `structured fact de-duplication preserves distinct values and invalid metadata`; `fact reconciliation ignores duplicate structured key/value pairs after normalization`.
- **Implementation commit:** `7bc90e6b83295054ec5d3c386d5eea98acd20421`.
- **Regression-test commits:** `77ed73ca081f6a3692c9af75e8ccff261b673177`, `881f28f02c3de08e840bbeb7bc0339c0d42853e1`.
- **PR:** #48.
- **PR CI:** Run #50772310342 passed all 108 tests and the JavaScript syntax check after correcting the test fixture's newline separator. The initial run #50772202278 correctly failed on that fixture issue; it was fixed before the passing run.
- **Squash merge commit:** `6f451dddfba778a2974d1c48b4557381aaaceb8c`.
- **Post-merge CI:** Run #50772510996 passed the full test suite and JavaScript syntax check.


---

## 34. CANON-FACT-001 — Pinned-canon validation and fact-carrying reconciliation

- **Status:** Merged, PR CI-verified, and post-merge CI-verified.
- **Finding:** The pinned-canon guard consumes structured candidate facts, while reconcile create/update/merge/supersede paths separately copy fact metadata. These boundaries needed direct tests to ensure structured contradictions are rejected and facts survive replacement/merge operations.
- **Change:** Reconcile create/update/merge/supersede paths now apply normalized key/value de-duplication to structured facts for Wiki and Secrets. Existing facts are retained during merge; replacement facts are carried into the superseding entry.
- **Regression tests:** `pinned-canon validation checks structured candidate facts against pinned facts`; `pinned-canon validation accepts normalized equivalent facts and complementary keys`; `pinned-canon validation can be explicitly disabled`; `reconcile merge preserves and de-duplicates structured facts for wiki`; `reconcile merge preserves and de-duplicates structured facts for secrets`; `reconcile supersede carries incoming structured facts for wiki`; `reconcile supersede carries incoming structured facts for secrets`.
- **Implementation commit:** `868f50d4813cd631e5f9ca88664c0fbd78e792c2`.
- **Regression-test commits:** `b26f0b4d26253dbce294b82ae6bb3ec7cdb0d7e2`, `ac18c1e18da0f196cc9fc1684d7e19863aa60522`.
- **PR:** #49.
- **PR CI:** Run #50773049904 passed the full test suite and JavaScript syntax check.
- **Squash merge commit:** `bbabcf3a390c90170503cb67f61510f6f66c8352`.
- **Post-merge CI:** Run #50773132260 passed the full test suite and JavaScript syntax check.
- **Stable channel:** The `stable` branch was promoted to `bbabcf3a390c90170503cb67f61510f6f66c8352` after the post-merge run passed.
- **Ambiguous decision:** Fact metadata is de-duplicated by normalized key and value, but distinct values for the same key are retained. This avoids silently discarding competing claims; conflict/supersede logic remains responsible for resolving them.


---

## 35. WKW-PRES-001 — Recent named references and explicit departures

- **Status:** Merged, PR CI-verified, and post-merge CI-verified.
- **Finding:** Presence detection required a nearby physical-action verb after a name mention, so relevant named characters could be omitted when the narration simply referred to them. It also treated a character as present from their speaker name even when their own message explicitly said they had left.
- **Expected:** A named character in recent scene text counts as present without requiring a physical-action verb, while explicit departures and clear off-scene/absence statements remove them. A departed character remains absent through later references until a clear re-entry or a new message from that character. Remembered and hypothetical mentions are not presence evidence.
- **Change:** Reworked the recent-message presence scan to track explicit departures/absence and re-entry, account for a speaker's own departure statement, and retain unique-first-name roster resolution. Existing present-knower filtering remains in place.
- **Regression tests:** `WKW recent scene mentions count as presence without requiring an action verb`; `WKW presence excludes remembered and hypothetical mentions`; `WKW departure remains effective through later references until explicit re-entry`; `WKW speaker self-departure removes that speaker from scene presence`; `WKW injection still hides a confirmed knower after explicit departure`.
- **Implementation commits:** `d328d585bce305279748783534ec210256d6c380`, `6a589453349951635f9b3e9988aed3a7c5336b77`, `de2f766cb714fa6fdfa7ee79bb524188013c7bb0`.
- **Regression-test commits:** `d565b931ab8346f928448674af2d0f539f0cd483`, `8f09ee597d733b114b8df3a19ccc18b227ab2ad4`, `a0e5020af0c62b8d8c500fa278e7d8a28680b76c`.
- **Ambiguous decision:** A plain mention is presence evidence by default, but explicit off-scene/absence, remembered, and hypothetical contexts are excluded. A prior departure is not reversed by a later casual reference; re-entry or a new speaker message is required. This is the conservative boundary chosen to honor the requested broader presence behavior without letting a departed confirmed knower re-enter the injected prompt merely because someone mentions them.


---

## 36. WKW-SOURCE-001 — Ignore formatting-only message edits during source reconciliation

- **Status:** Merged, PR CI-verified, and post-merge CI-verified.
- **Finding:** WKW source identity hashed trimmed raw message text and included mutable message timestamps. Harmless whitespace, heading/markup, or timestamp-header edits could invalidate source-backed facts and their knowledge ledger.
- **Change:** Added a canonical source-text normalizer that preserves text while normalizing Unicode, whitespace, Markdown heading/blockquote/emphasis markers, and HTML presentation tags. Source identity no longer includes mutable send-date/generation-time metadata. Speaker and user-role attribution remain part of identity. Repeated identical messages from the same speaker/role receive occurrence ordinals so they do not collide.
- **Regression tests:** `WKW source normalization ignores whitespace, heading and formatting-only edits`; `WKW source identity keeps identical repeated messages distinct`; `WKW source-history reconciliation tolerates formatting-only evidence edits`. Semantic text changes are still required to invalidate the source identity.
- **Implementation commit:** `69f7ae2896d3de49296277c8ae7b60e57dcc467a`.
- **Regression-test commits:** `74f296513934dff900b4bf05dc4850545a7f0944`, `664e6631a9e9da938bce1b722adc0369231349b4`.
- **PR:** #51.
- **PR CI:** Run #50774463033 passed the full test suite and JavaScript syntax check.
- **Squash merge commit:** `41e56ec56e9bb7a8cf6fbab9b7939d34072a02d8`.
- **Post-merge CI:** Run #50774551683 passed the full test suite and JavaScript syntax check.
- **Stable channel:** The `stable` branch was promoted to `41e56ec56e9bb7a8cf6fbab9b7939d34072a02d8` after the post-merge run passed.
- **Ambiguous decision:** "Header-only" is interpreted as mutable timestamp/generation metadata and presentation headings/markup. Speaker identity and user-vs-character role remain significant because they affect attribution of evidence. If a duplicate identical message is deleted ahead of another, the occurrence ordinal changes and the old ref is invalidated rather than reassigned to the remaining duplicate.


---

## 37. FACT-KEY-001 — Canonical fact-key aliases

- **Status:** Fixed, PR CI-verified, merged, and post-merge CI-verified.
- **Change:** Added a conservative generic alias map shared by extraction, legacy hydration, pinned-canon comparison, and reconciliation. Original display labels remain unchanged; only relation identity uses the canonical key.
- **Tests:** Canonical aliases, normalized duplicates, complementary keys, and distinct relation semantics in `tests/memory-core.test.cjs` and `tests/pinned-canon-facts.test.cjs`.
- **PR:** #52.
- **PR CI:** Run #50774962046 passed.
- **Post-merge CI:** Run #50775081854 passed.
- **Merge commit:** `9084d0af3b77175492048c56ed5ae5c1a2f815db`.

## 38. WKW-DEBUG-001 — Visible injection and extraction diagnostics

- **Status:** Fixed, PR CI-verified, merged, and post-merge CI-verified.
- **Change:** Added the chat-scoped diagnostics panel showing exact injected prompt text, injection state/reason, extraction counters and rejection reasons, and message-edit reconciliation effects. Diagnostics remain ephemeral and are reset on chat changes.
- **Tests:** Diagnostics scope, exact injection capture, safe text rendering, edit reconciliation, scan accounting, and settings UI checks in `tests/wkw-debug.test.cjs` and `tests/wkw-regression.test.cjs`.
- **PR:** #53.
- **PR CI:** Run #50777029615 passed.
- **Post-merge CI:** Run #50777130480 passed.
- **Merge commit:** `c89261d9f7a3e556fcadce3e2877e10a04dbcb47`.

## 39. WKW-PRESENCE-002 — Reject hypothetical, reported, possessive, and object-only mentions

- **Status:** Fixed, PR CI-verified, merged into `dev`, and post-merge CI-verified.
- **Expected:** Presence inference does not treat hypothetical modal statements, reported subordinate propositions, possessive references, or task-object mentions as evidence that a character is physically present. Direct scene participants and addressed interlocutors remain eligible.
- **Change:** Added modal, reported-clause, possessive, and object-only guards. Departure and absence cues are now anchored to the named character's immediate predicate; positive statements such as "Alice is here" are not misclassified as absence, and a different character's later "left" statement cannot mark the earlier name as departed.
- **Regression scene:** `Alice thought what Bob would do about this. And told Carol. 'Don't worry, Bob won't get scared.'` Expected present set: Alice and Carol; Bob excluded.
- **Additional coverage:** `told Y that X`, `asked Y to fetch X`, possessive references, and would/won't/might/could/will modal cues. Existing departure, re-entry, speaker, and ordinary scene-mention tests pass.
- **Generic fixtures:** New presence tests use Alice/Bob/Carol/Dave/Eve/Frank. Fact conflict and negation tests use neutral subjects and multi-token neutral values.
- **PR:** #54.
- **PR CI:** Run #50780192682 passed the full test suite and JavaScript syntax check.
- **Squash merge:** `fa12fc70661da275e3deb59a5f592a435d8f4f11` into `dev`.
- **Post-merge CI:** Run #50780302526 passed.

## 40. WKW-PRESENCE-003 — Per-chat manual Present now override

- **Status:** Fixed, PR CI-verified, merged into `dev`, and post-merge CI-verified.
- **Expected:** A non-empty manual Present now list overrides automatic presence only for prompt injection. An empty list restores automatic detection. The list is stored in the active chat's WKW metadata and persisted through the existing scoped-memory path.
- **Change:** Added a per-chat Present now textarea, save and automatic-reset controls, roster-name validation, chat-scoped WKW metadata storage, and prompt-cache invalidation/reinjection after saving. Extraction continues to use automatic presence.
- **Regression coverage:** Manual override selection, empty-list fallback, injection-only application, per-chat metadata isolation, default empty state, scoped persistence path, and settings controls.
- **PR:** #54.
- **PR CI:** Run #50780192682 passed the full test suite and JavaScript syntax check.
- **Squash merge:** `fa12fc70661da275e3deb59a5f592a435d8f4f11` into `dev`.
- **Post-merge CI:** Run #50780302526 passed.

## 41. Repository branch policy

- **Status:** Development policy and documentation merged into `dev`; physical deletion of the `stable` ref remains uncompleted because the connected GitHub operations expose no branch/ref deletion action.
- `main` remains the repository default and tested installable branch.
- `dev` is the integration branch; work branches are created from `dev` and merged into `dev` only after green PR CI and green post-merge CI.
- `dev` must not be merged into `main` unless the user explicitly says `release`.
- Installation instructions use the plain repository URL without a branch suffix.
- The `stable` branch is no longer part of the release workflow, but its GitHub ref still exists; it has not been falsely recorded as deleted.


## 42. TEST-NEUTRAL-001 — Generic reconciliation conflict and negation fixtures

- **Status:** Fixed, PR CI-verified, merged into `dev`, and post-merge CI-verified.
- **Change:** Replaced remaining story-specific names, academy/location labels, and setting-specific terms in reconciliation contradiction, temporary-condition, pinned-canon, unstructured-prose, and duplicate-fact tests with neutral subjects and values. Test intent and expected outcomes are unchanged.
- **Files:** `tests/memory-core.test.cjs`; the pinned-canon conflict fixtures in `tests/pinned-canon-facts.test.cjs` were already neutralized in PR #54.
- **PR:** #56.
- **PR CI:** Run #50780912663 passed the full test suite and JavaScript syntax check.
- **Squash merge:** `e87e72e6d091f85f03722fc83f4a5019be53f837` into `dev`.
- **Post-merge CI:** Run #50781052320 passed.


## 43. BUDGET-SELECT-001 — Wiki prompt budget selection optimized and verified

- **Status:** Fixed, PR CI-verified, and merged into `dev` through PR #61.
- **Root cause:** `sortInjectionEntries` called `injectionEntryActivity` and `injectionKeywordHits` inside the sort comparator. Keyword matching rebuilt regular expressions repeatedly, multiplying the work across comparator invocations.
- **Implementation:** Entries are decorated once with pinned state, activity, keyword-hit score, lowercased name, and ID, then sorted using only cached values. Recent-message matching is prepared once: a word Set handles plain single-word terms, while regex/sub-string fallbacks for unique multiword or punctuated terms are computed once before per-entry scoring. Static-zone ranking does not construct or evaluate a keyword matcher. The Wiki list is no longer pre-sorted before the category selector, so the production injection path performs only one scoring/sort pass.
- **Behavior preserved:** Deterministic ordering, relevance, category-cap redistribution, static prompt-cache independence, and stored-entry immutability remain covered and pass. No dependencies were added and no stored entries are deleted, modified, or marked by budget selection.
- **Oversized entries:** The category allocator skips an entry that does not fit the remaining budget, continues considering later entries, and includes the skipped entry in the dropped list and per-category dropped-name diagnostics. Regression coverage proves a later fitting entry is still injected.
- **Performance gate:** The 5,000-entry limit remains **200 ms**, measured as the best of five runs. PR CI measured full 5,000-entry injection at **44.0 ms** with **1.48 MiB** heap delta; dynamic ranking plus budget selection at **34.6 ms**; and WKW diagnostics update at **0.38 ms** with a 5,000-line mock-DOM payload (browser paint/layout excluded).
- **Tests / CI:** PR #61; run #50938625119 passed all **151 tests** and `node --input-type=module --check < index.js`. The PR continues the original `work/budget-selection-audit` branch; PR #58 was closed as a historical record when the corrected branch needed a fresh validation run.
- **Current branch status:** Changes are merged into `dev`; `main` was not modified.

## 44. PERF-LARGE-001 — 5,000-entry injection and diagnostics performance

- **Status:** Measured and CI-verified in PR #59; merged into `dev`.
- **Test:** `tests/large-chat-performance.test.cjs` runs the actual `buildInjectionPrompts` path with 5,000 Wiki entries, records heap delta, and measures the WKW diagnostics update with a mock DOM.
- **PR:** #59.
- **PR CI:** Run #50936109942 passed all 142 tests and the JavaScript syntax check.
- **Squash merge:** `7a3445bdeec3e7afd446c9bfc1762d86dd016e16`.
- **Post-merge CI:** Run #50936215854 passed.
- **Measurements (GitHub Actions, Node 20):** Full 5,000-entry injection build 36.7 ms; heap delta 2.06 MiB; WKW diagnostics update with a 5,000-line payload 0.90 ms per update. The settings measurement uses a mock DOM and does not include browser paint/layout; actual SillyTavern UI rendering remains a live check.

## 45. WKW-V2-DRAFT-001 — Historical WKW v2 foundation superseded

- **Status:** Superseded; draft PR closed, not merged.
- **PR:** #15, retitled `[Superseded] WKW v2 evidence-ledger foundation (historical draft)` and closed on 2026-12-22.
- **Disposition:** The draft proposed a separate `epistemic.version: 2` assessment schema with `legacy_unverified` and `disputed` statuses. Current `dev` does not implement that contract; the active source and regression tests are authoritative. The old draft is retained only as historical context and must not be used as an active implementation plan.
- **No draft code or schema from PR #15 was merged as part of this overnight work.
