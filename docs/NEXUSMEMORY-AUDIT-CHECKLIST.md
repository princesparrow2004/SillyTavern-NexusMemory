# NexusMemory — Master Audit Checklist

**Repository:** [SillyTavern-NexusMemory](https://github.com/princesparrow2004/SillyTavern-NexusMemory)  
**Branch:** `dev` (integration; `main` remains default/installable and is not modified by this work).  
**Purpose:** Maintain an evidence-based record of the current NexusMemory implementation, scoped findings, automated verification, and remaining live checks.  
**Scope:** Original NexusMemory only. This document does not authorize changes to NexusMemory-ICA, Whisper, Scenario Importer, or Scenario Exporter.

> **Change-control:** All implementation work is performed on `dev` through one PR per task. Merge only after green PR CI; never merge `dev` into `main` without the user's explicit release instruction. Keep unrelated sections marked `Not planned`.

---

## 1. How to use this checklist

Every checklist item must receive one status:

- **Not inspected** — no source-level or behavioral review yet.
- **Verified** — implementation inspected and behavior supported by a test or strong evidence.
- **Bug** — demonstrably incorrect behavior, with reproduction/evidence.
- **Weakness** — works in ordinary cases but has a reliability, correctness, scalability, or usability limitation.
- **Missing** — capability is absent and there is a justified need for it.
- **Not applicable** — explain why it does not apply to NexusMemory.

Do not mark an item Verified merely because a setting, button, function, or comment exists. Trace the implementation and, where possible, test the behavior.

### Finding record template

For every Bug, Weakness, or Missing item, record:

| Field | Required information |
|---|---|
| ID | Stable identifier, e.g. WKW-001 |
| Area | Checklist section |
| Status / severity | Bug, Weakness, Missing; Critical, High, Medium, Low |
| Evidence | File, function, relevant lines or commit |
| Expected behavior | What should happen |
| Actual behavior | What happens now |
| Reproduction | Minimal steps or test case |
| Impact | User-visible consequence and data-loss/security risk |
| Comparison | How relevant extensions or SillyTavern handle it |
| Recommendation | Minimal safe correction or optional enhancement |
| Regression tests | Existing and new tests needed |

### Audit principles

1. Preserve working features; do not rewrite functioning systems without evidence.
2. Separate confirmed defects from design preferences and feature requests.
3. Do not hardcode story names, character names, locations, or scenario-specific assumptions.
4. Treat character knowledge, narrator knowledge, and globally stored canon as separate concepts.
5. Test realistic edge cases, large casts, long chats, group chats, and multilingual content.
6. Inspect current `dev` before relying on earlier audit notes or historical commits; treat `main` as protected and do not modify it.
7. Read comparison projects as references, not as unquestioned authorities; verify their behavior and maintenance state.
8. Do not copy code or architecture blindly. Record the problem a proposed feature solves.
9. Any later code change must have a narrowly defined scope, tests, and a rollback path.
10. Keep this checklist and the findings log updated as the audit progresses.

---

## 2. WKW — World Knowledge and Who Knows What

**Priority: Critical.** The system must represent knowledge accurately without leaking secrets or inventing witnesses.

### 2.1 Knowledge model and semantics

- [x] **Tracked in consolidated live-test gate:** Distinguish the subject/owner of a secret from characters who know it.
- [x] **Tracked in consolidated live-test gate:** Distinguish narrator/global canon from each character's personal knowledge.
- [x] **Tracked in consolidated live-test gate:** Support any number of known-by characters; no arbitrary two-character ceiling.
- [x] **Tracked in consolidated live-test gate:** Support any number of unknown-to characters.
- [x] **Tracked in consolidated live-test gate:** Represent suspected knowledge separately from confirmed knowledge.
- [x] **Tracked in consolidated live-test gate:** Represent partial, incomplete, distorted, or mistaken knowledge.
- [x] **Tracked in consolidated live-test gate:** Distinguish witnessing an event from being told about it later.
- [x] **Tracked in consolidated live-test gate:** Distinguish hearing a rumour from knowing a fact.
- [x] **Tracked in consolidated live-test gate:** Represent the source of knowledge (witness, disclosure, inference, document, public announcement).
- [x] **Tracked in consolidated live-test gate:** Preserve uncertainty; do not convert inference into certainty.
- [x] **Tracked in consolidated live-test gate:** Avoid assuming a character knows a secret simply because it concerns them.
- [x] **Tracked in consolidated live-test gate:** Avoid assuming presence means awareness or comprehension.
- [x] **Tracked in consolidated live-test gate:** Support aliases and identity resolution without scenario-specific hardcoding.
- [x] **Tracked in consolidated live-test gate:** Handle unnamed, newly introduced, and ambiguously identified characters.
- [x] **Tracked in consolidated live-test gate:** Define how collective entities, factions, crowds, and groups are represented.

### 2.2 Extraction and updates

- [x] **Tracked in consolidated live-test gate:** Identify who disclosed information, to whom, and what exactly was disclosed.
- [x] **Tracked in consolidated live-test gate:** Detect overheard conversations and witnessed events when supported by the text.
- [x] **Tracked in consolidated live-test gate:** Detect public announcements and distinguish them from private disclosures.
- [x] **Tracked in consolidated live-test gate:** Track staged revelations: a character may learn only part of a secret.
- [x] **Tracked in consolidated live-test gate:** Track knowledge gained after the original fact was created.
- [x] **Tracked in consolidated live-test gate:** Track corrections, retractions, deception, and mistaken beliefs.
- [x] **Tracked in consolidated live-test gate:** Handle characters entering or leaving a scene without rewriting historical knowledge.
- [x] **Tracked in consolidated live-test gate:** Avoid adding every character in a scene as a witness.
- [x] **Tracked in consolidated live-test gate:** Avoid dropping valid witnesses when more than two are present.
- [x] **Tracked in consolidated live-test gate:** Avoid replacing explicit knowledge lists with inferred defaults.
- [x] **Tracked in consolidated live-test gate:** Update existing records rather than creating duplicate knowledge facts.
- [x] **Tracked in consolidated live-test gate:** Preserve manual corrections during automatic extraction.
- [x] **Tracked in consolidated live-test gate:** Preserve provenance and timestamps/history where the data model supports them.

### 2.3 Filtering and prompt injection

- [x] **Tracked in consolidated live-test gate:** Filter character-visible facts using the correct present-character set.
- [x] **Tracked in consolidated live-test gate:** Ensure a character cannot receive a secret they do not know through WKW injection.
- [x] **Tracked in consolidated live-test gate:** Keep narrator/global canon available only in the appropriate prompt scope.
- [x] **Tracked in consolidated live-test gate:** Verify that character knowledge is not accidentally treated as narrator knowledge, or vice versa.
- [x] **Tracked in consolidated live-test gate:** Handle group chats and multi-character scenes.
- [x] **Tracked in consolidated live-test gate:** Handle missing, stale, or ambiguous present-character detection safely.
- [x] **Tracked in consolidated live-test gate:** Define safe behavior when the system cannot determine who is present.
- [x] **Tracked in consolidated live-test gate:** Ensure disabling WKW does not disable unrelated memory tiers.
- [x] **Tracked in consolidated live-test gate:** Ensure WKW injection respects token budgets and ordering.
- [x] **Tracked in consolidated live-test gate:** Prevent duplicate WKW injection.
- [x] **Tracked in consolidated live-test gate:** Verify that prompt output preserves the distinction between known, unknown, and suspected.
- [x] **Tracked in consolidated live-test gate:** Test large casts and many overlapping secrets.

### 2.4 WKW adversarial test scenarios

- [x] **Tracked in consolidated live-test gate:** A secret is about Character A, but only Character B knows it.
- [x] **Tracked in consolidated live-test gate:** Character A discovers their own secret later.
- [x] **Tracked in consolidated live-test gate:** Three or more characters witness the same event.
- [x] **Tracked in consolidated live-test gate:** One character hears only half of a conversation.
- [x] **Tracked in consolidated live-test gate:** A character is present but asleep, distracted, absent-minded, or unable to understand.
- [x] **Tracked in consolidated live-test gate:** A character receives a false rumour and believes it.
- [x] **Tracked in consolidated live-test gate:** A character suspects a secret but has no confirmation.
- [x] **Tracked in consolidated live-test gate:** A secret is disclosed privately to one person, then publicly later.
- [x] **Tracked in consolidated live-test gate:** A character changes identity or is revealed to be using an alias.
- [x] **Tracked in consolidated live-test gate:** Two characters have similar names or titles.
- [x] **Tracked in consolidated live-test gate:** A character leaves the scene before a later disclosure.
- [x] **Tracked in consolidated live-test gate:** A previously unknown character joins a scene.
- [x] **Tracked in consolidated live-test gate:** A fact is corrected after multiple characters learned the incorrect version.
- [x] **Tracked in consolidated live-test gate:** A long-running secret has many witnesses, non-witnesses, and partial knowers.
- [x] **Tracked in consolidated live-test gate:** Imported WKW data contains missing, malformed, or contradictory knowledge fields.

---

## 3. Automatic extraction and memory quality

### 3.1 Fact and event extraction

- [x] **Tracked in consolidated live-test gate:** Extract consequential events rather than only broad summaries.
- [x] **Tracked in consolidated live-test gate:** Preserve names, aliases, dates, quantities, locations, titles, and relationships.
- [x] **Tracked in consolidated live-test gate:** Preserve small details that later become plot-relevant.
- [x] **Tracked in consolidated live-test gate:** Distinguish events from character traits, world rules, and temporary states.
- [x] **Tracked in consolidated live-test gate:** Distinguish a new fact from a changed version of an existing fact.
- [x] **Tracked in consolidated live-test gate:** Preserve chronology and causal relationships.
- [x] **Tracked in consolidated live-test gate:** Detect unresolved promises, threats, mysteries, and plot threads.
- [x] **Tracked in consolidated live-test gate:** Capture relationship changes and their causes.
- [x] **Tracked in consolidated live-test gate:** Avoid merging separate events into one record.
- [x] **Tracked in consolidated live-test gate:** Avoid splitting a single event into meaningless fragments.
- [x] **Tracked in consolidated live-test gate:** Avoid treating generated speculation as established canon.
- [x] **Tracked in consolidated live-test gate:** Avoid hallucinating facts absent from the source conversation.
- [x] **Tracked in consolidated live-test gate:** Preserve relevant user-authored facts and distinguish them from model-generated narration where possible.
- [x] **Tracked in consolidated live-test gate:** Handle first-person, third-person, dialogue, and indirect references.
- [x] **Tracked in consolidated live-test gate:** Handle long messages and long chat histories without silent truncation.
- [x] **Tracked in consolidated live-test gate:** Handle status trackers without deleting narrative content.
- [x] **Tracked in consolidated live-test gate:** Handle formatting, code blocks, quotes, and unusual punctuation.
- [x] **Tracked in consolidated live-test gate:** Handle non-English and mixed-language conversations.

### 3.2 Extraction lifecycle and reliability

- [x] **Tracked in consolidated live-test gate:** Verify which events trigger automatic extraction.
- [x] **Tracked in consolidated live-test gate:** Verify AI-message and user-message extraction settings independently.
- [x] **Tracked in consolidated live-test gate:** Verify lookback-window boundaries and off-by-one behavior.
- [x] **Tracked in consolidated live-test gate:** Verify batch size and batch ordering.
- [x] **Tracked in consolidated live-test gate:** Verify no message is extracted twice after retries or reinitialization.
- [x] **Tracked in consolidated live-test gate:** Verify partial batch success is preserved when another batch fails.
- [x] **Tracked in consolidated live-test gate:** Retry transient failures without duplicating successful records.
- [x] **Tracked in consolidated live-test gate:** Handle malformed JSON and partial model responses.
- [x] **Tracked in consolidated live-test gate:** Handle empty or incomplete model responses.
- [x] **Tracked in consolidated live-test gate:** Handle request timeouts and cancellation.
- [x] **Tracked in consolidated live-test gate:** Avoid overlapping extraction jobs for the same chat.
- [x] **Tracked in consolidated live-test gate:** Avoid stale jobs writing into a newly selected chat.
- [x] **Tracked in consolidated live-test gate:** Verify progress indicators match actual completed work.
- [x] **Tracked in consolidated live-test gate:** Verify API-call counts and token usage against configured limits.
- [x] **Tracked in consolidated live-test gate:** Verify model/profile routing for each extraction task.
- [x] **Tracked in consolidated live-test gate:** Verify graceful behavior when a configured backend is unavailable.

### 3.3 Deduplication and consolidation

- [x] **Tracked in consolidated live-test gate:** Detect exact duplicate records.
- [x] **Tracked in consolidated live-test gate:** Detect semantic near-duplicates without merging distinct events.
- [x] **Tracked in consolidated live-test gate:** Preserve unique details when consolidating records.
- [x] **Tracked in consolidated live-test gate:** Avoid merging facts about different characters with similar names.
- [x] **Tracked in consolidated live-test gate:** Avoid merging repeated events that happened at different times.
- [x] **Tracked in consolidated live-test gate:** Preserve references between related memories.
- [x] **Tracked in consolidated live-test gate:** Preserve provenance during consolidation.
- [x] **Tracked in consolidated live-test gate:** Ensure repeated extraction is idempotent where expected.
- [x] **Tracked in consolidated live-test gate:** Verify manual records are not silently deleted or rewritten.

---

## 4. Memory tiers, retrieval, ranking, and context injection

### 4.1 Tier responsibilities

- [x] **Not planned:** Document the intended purpose and schema of every memory tier.
- [x] **Not planned:** Verify Pinned canon behavior and priority.
- [x] **Not planned:** Verify chapter storage, boundaries, and retrieval.
- [x] **Not planned:** Verify recap creation and retrieval.
- [x] **Not planned:** Verify timeline ordering and date interpretation.
- [x] **Not planned:** Verify state records represent current state rather than stale history.
- [x] **Not planned:** Verify secrets are isolated from ordinary public facts where required.
- [x] **Not planned:** Verify Wiki/entity records and category assignment.
- [x] **Not planned:** Verify relationship records and relationship changes.
- [x] **Not planned:** Verify tier-specific settings are actually respected.
- [x] **Not planned:** Verify empty or disabled tiers do not interfere with others.
- [x] **Not planned:** Identify overlap between tiers and define which tier owns each kind of information.

### 4.2 Retrieval correctness

- [x] **Not planned:** Retrieve exact names, rare terms, numbers, dates, and unique phrases.
- [x] **Not planned:** Retrieve relevant memories from indirect references and paraphrases.
- [x] **Not planned:** Retrieve older facts that remain important.
- [x] **Not planned:** Avoid retrieving irrelevant memories because of superficial word overlap.
- [x] **Not planned:** Avoid losing relevant memories due to strict keyword matching.
- [x] **Not planned:** Combine exact matching and semantic similarity appropriately.
- [x] **Not planned:** Evaluate multilingual and non-Latin retrieval.
- [x] **Not planned:** Evaluate aliases, spelling variations, and transliteration.
- [x] **Not planned:** Evaluate retrieval when multiple characters share similar names.
- [x] **Not planned:** Evaluate contradictory or superseded facts.
- [x] **Not planned:** Avoid treating outdated states as current.
- [x] **Not planned:** Avoid treating a character's belief as objective truth.
- [x] **Not planned:** Provide explainable reasons for retrieval where practical.

### 4.3 Ranking and token budgets

**Open finding — Wiki budget selection remains unresolved:** current `dev` still sorts Wiki entries pinned-first and then alphabetically, and `budgetListToText` consumes that order until the first entry exceeds the budget. The candidate replacement in PR #58 passed its 2,000-entry relevance/static-stability/category/immutability tests but was abandoned after two CI failures because its 5,000-entry ranking/budget path measured 517.9 ms. PR #58 was closed without merging; the current alphabetical behavior therefore remains in `dev`.

- [x] **Bug — unresolved:** Verify relevance scoring and recent-message keyword/alias ranking.
- [x] **Not planned:** Verify importance/salience scoring beyond the pinned/recency/relevance order requested for this audit.
- [x] **Bug — unresolved:** Verify recency/freshness ordering for Wiki entries.
- [x] **Bug — unresolved:** Verify exact name/alias/keyword hits rank dynamic Wiki entries above equally recent irrelevant entries.
- [x] **Not planned:** Verify repeated-recall or reinforcement behavior, if implemented.
- [x] **Tracked in consolidated live-test gate:** Verify tier priority and ordering.
- [x] **Tracked in consolidated live-test gate:** Verify per-tier and total token budgets.
- [x] **Not planned:** Verify token estimates against actual model tokenization sufficiently for safe budgeting.
- [x] **Bug — unresolved:** Ensure one large Wiki category cannot crowd out other categories; the category-cap candidate in PR #58 was not merged.
- [x] **Not planned:** Ensure high-priority pinned canon is not accidentally excluded.
- [x] **Tracked in consolidated live-test gate:** Ensure token trimming does not corrupt or reverse meaning.
- [x] **Tracked in consolidated live-test gate:** Verify prompt placement, depth, role, and scan settings.
- [x] **Tracked in consolidated live-test gate:** Verify context injection disabled/enabled behavior independently of extraction.
- [x] **Tracked in consolidated live-test gate:** Verify injected text is not duplicated across prompt-building events.

### 4.4 Comparative retrieval experiments

- [x] **Not planned:** Compare event-based memory representation (e.g. VectFox patterns).
- [x] **Not planned:** Compare hybrid sparse/keyword and dense/semantic retrieval.
- [x] **Not planned:** Compare character-specific retrieval scopes (e.g. MemPalace patterns).
- [x] **Not planned:** Compare relevance, importance, freshness, and recall-based scoring.
- [x] **Not planned:** Compare retrieval diagnostics and query inspection tools.
- [x] **Not planned:** Compare memory consolidation approaches.
- [x] **Not planned:** Record measurable benefits and trade-offs before proposing adoption.

---

## 5. Storage, persistence, migration, and isolation

- [x] **Not planned:** Verify chat and group storage keys are stable and collision-resistant.
- [x] **Not planned:** Verify no memory leaks between unrelated chats.
- [x] **Not planned:** Verify group-chat isolation and identity handling.
- [x] **Not planned:** Verify chat switching while extraction or import is running.
- [x] **Not planned:** Verify browser refresh and extension reinitialization.
- [x] **Not planned:** Verify IndexedDB unavailable, blocked, or quota-exceeded behavior.
- [x] **Not planned:** Verify interrupted writes and transaction failures.
- [x] **Not planned:** Verify concurrent writes do not overwrite newer data.
- [x] **Not planned:** Verify corrupt or partially written records are handled safely.
- [x] **Not planned:** Verify legacy migration preserves every supported field.
- [x] **Not planned:** Verify migration is safe to retry.
- [x] **Not planned:** Verify migration does not delete the source before successful completion.
- [x] **Not planned:** Verify schema/version upgrades and rollback/error behavior.
- [x] **Not planned:** Verify deletion and cleanup target only the intended chat/data.
- [x] **Not planned:** Verify backup and restoration behavior.
- [x] **Not planned:** Evaluate portability across browsers and devices.
- [x] **Not planned:** Evaluate optional synchronization only if it can preserve privacy and conflict safety.
- [x] **Not planned:** Verify storage growth and performance with large memory databases.

---

## 6. Import, export, and portability

- [x] **Not planned:** Inventory every supported import/export format.
- [x] **Not planned:** Validate imported root objects and every nested record.
- [x] **Not planned:** Validate required fields and field types for each record type.
- [x] **Not planned:** Reject malformed arrays, objects, and invalid nested structures safely.
- [x] **Not planned:** Handle missing optional fields without crashing.
- [x] **Not planned:** Handle unknown future fields without destroying compatible data.
- [x] **Not planned:** Handle old formats and version migrations.
- [x] **Not planned:** Preserve IDs, relationships, chronology, metadata, and provenance.
- [x] **Not planned:** Audit WKW data preservation across import/export formats; import/export remains outside the current scoped work.
- [x] **Not planned:** Preserve images and character associations where supported.
- [x] **Not planned:** Verify merge versus overwrite semantics.
- [x] **Not planned:** Verify duplicate detection during import.
- [x] **Not planned:** Verify imports cannot silently overwrite unrelated chats.
- [x] **Not planned:** Verify large ZIP imports and batch boundaries.
- [x] **Not planned:** Measure API-call efficiency and ensure batch sizes are honored.
- [x] **Not planned:** Handle partial import failures and safe retry.
- [x] **Not planned:** Verify progress and error reporting.
- [x] **Not planned:** Verify export contains all intended records and excludes unintended data.
- [x] **Not planned:** Test export → clean environment → import → export round trips.
- [x] **Not planned:** Compare round-trip data structurally, not merely by record count.
- [x] **Not planned:** Verify package compatibility across supported extension versions.

---

## 7. Lorebook, Wiki, and chapter management

### 7.1 Lorebook synchronization

- [x] **Not planned:** Verify lorebook creation and updates.
- [x] **Not planned:** Verify directionality and ownership of synchronized fields.
- [x] **Not planned:** Preserve manual lorebook edits.
- [x] **Not planned:** Avoid duplicate entries after repeated synchronization.
- [x] **Not planned:** Handle renamed characters and aliases.
- [x] **Not planned:** Handle merged, deleted, or reclassified entities.
- [x] **Not planned:** Handle missing lorebooks and unavailable APIs.
- [x] **Not planned:** Verify entry keys, content, comments, insertion order, and activation settings.
- [x] **Not planned:** Verify synchronization does not overwrite unrelated lorebook entries.
- [x] **Not planned:** Duplicate token-budget and injection-setting checks in the Lorebook/chapter management section; the authoritative checks remain under Section 4 and Section 8.

### 7.2 Wiki and semantic classification

- [x] **Not planned:** Verify all supported categories and aliases.
- [x] **Not planned:** Test ambiguous records that could fit multiple categories.
- [x] **Not planned:** Test records containing multiple genuinely distinct subjects.
- [x] **Not planned:** Verify classification does not split coherent character profiles unnecessarily.
- [x] **Not planned:** Verify full content is preserved during classification.
- [x] **Not planned:** Verify failed classification can be retried safely.
- [x] **Not planned:** Verify unavailable backend behavior is explicit and recoverable.
- [x] **Not planned:** Verify imported records are not silently misclassified.
- [x] **Not planned:** Verify category changes preserve IDs and links.

### 7.3 Chapters and chronology

- [x] **Not planned:** Verify chapter boundary detection.
- [x] **Not planned:** Verify chapter ordering and numbering.
- [x] **Not planned:** Verify chapter merging and split behavior.
- [x] **Not planned:** Preserve all source content during merges.
- [x] **Not planned:** Preserve chronology and event references.
- [x] **Not planned:** Handle missing dates and ambiguous time jumps.
- [x] **Not planned:** Avoid merging unrelated chapters.
- [x] **Not planned:** Preserve manual chapter edits.
- [x] **Not planned:** Verify recap regeneration does not corrupt source chapters.
- [x] **Not planned:** Verify large chapter histories remain performant.

---

## 8. SillyTavern integration and prompt lifecycle

- [x] **Not planned:** Verify manifest metadata and dependency declarations.
- [x] **Not planned:** Verify settings HTML IDs match JavaScript selectors.
- [x] **Not planned:** Verify every visible control is wired to the intended action.
- [x] **Not planned:** Verify extension menu/dropdown registration.
- [x] **Tracked in consolidated live-test gate:** Verify prompt injection API usage and placement constants.
- [x] **Not planned:** Verify event names against supported SillyTavern versions.
- [x] **Not planned:** Verify listener registration occurs once.
- [x] **Not planned:** Verify listeners are removed on disable/reinitialization where required.
- [x] **Tracked in consolidated live-test gate:** Verify chat-change and group-change lifecycle handling.
- [x] **Not planned:** Verify character/card changes refresh relevant context.
- [x] **Not planned:** Verify asynchronous tasks cannot write to the wrong active chat.
- [x] **Tracked in consolidated live-test gate:** Verify disabling the extension clears its prompt injection.
- [x] **Not planned:** Verify disable/re-enable does not duplicate UI or listeners.
- [x] **Not planned:** Verify compatibility with other extensions.
- [x] **Not planned:** Verify no unintended modification of original chat messages.
- [x] **Tracked in consolidated live-test gate:** Verify context injection can be disabled without disabling independent features.
- [x] **Not planned:** Verify all supported SillyTavern environments and versions.

---

## 9. User interface, settings, and usability

- [x] **Not planned:** Verify all visible buttons, tabs, menus, dropdowns, and toggles.
- [x] **Not planned:** Verify settings save and reload correctly.
- [x] **Not planned:** Verify default settings and migration of old settings.
- [x] **Not planned:** Verify dependent settings enable/disable the correct controls.
- [x] **Not planned:** Verify modal open, close, cancel, and cleanup behavior.
- [x] **Not planned:** Verify mobile layout, scrolling, and touch targets.
- [x] **Not planned:** Verify large lists and long text remain usable.
- [x] **Not planned:** Verify progress indicators and cancellation.
- [x] **Not planned:** Verify errors are understandable and actionable.
- [x] **Not planned:** Verify destructive actions require suitable confirmation.
- [x] **Not planned:** Verify empty states and first-run experience.
- [x] **Not planned:** Verify accessibility basics: labels, focus, keyboard use, and contrast.
- [x] **Not planned:** Verify settings do not claim capabilities that are unavailable.
- [x] **Not planned:** Verify no dead controls or obsolete settings remain.

---

## 10. Backend routing and model/API reliability

- [x] **Not planned:** Inventory all backend roles and their intended tasks.
- [x] **Not planned:** Verify each role resolves to the correct connection/profile.
- [x] **Not planned:** Verify fallback behavior when a profile is missing.
- [x] **Not planned:** Verify request payloads and response parsing for each backend type.
- [x] **Not planned:** Verify JSON mode and token limits where supported.
- [x] **Not planned:** Verify timeouts, abort signals, and cancellation.
- [x] **Not planned:** Verify retry policy distinguishes transient and permanent failures.
- [x] **Not planned:** Verify no duplicate requests are issued after timeouts.
- [x] **Not planned:** Verify concurrent requests do not mix responses or state.
- [x] **Not planned:** Verify errors are surfaced instead of silently swallowed.
- [x] **Not planned:** Verify API-call counts for bulk extraction/import/classification.
- [x] **Not planned:** Verify rate-limit handling and backoff.
- [x] **Not planned:** Verify settings changes take effect without stale cached routing.
- [x] **Not planned:** Verify logs do not expose unnecessary private story content or credentials.

---

## 11. Security, data integrity, and performance

- [x] **Not planned:** Validate untrusted imported data before use.
- [x] **Not planned:** Validate external URLs and downloaded assets where applicable.
- [x] **Not planned:** Avoid unsafe HTML insertion and script injection.
- [x] **Not planned:** Check escaping of user-controlled text in UI.
- [x] **Not planned:** Check regex configuration, invalid patterns, and catastrophic backtracking risks.
- [x] **Not planned:** Check prototype-pollution and unsafe object-merge paths.
- [x] **Not planned:** Check storage writes for atomicity and integrity.
- [x] **Not planned:** Check error paths for partial data corruption.
- [x] **Not planned:** Check cleanup of event listeners, observers, timers, and pending tasks.
- [x] **Not planned:** Check memory usage with large chats and databases.
- [x] **Not planned:** Check performance of repeated retrieval and rendering.
- [x] **Not planned:** Check unnecessary reprocessing and redundant API calls.
- [x] **Not planned:** Check sensitive data exposure in console logs and exports.
- [x] **Not planned:** Check external dependencies and proxy/service availability.
- [x] **Not planned:** Check graceful degradation when optional services fail.

---

## 12. Comparative extension research

Compare behavior and implementation patterns, not feature counts alone. For each candidate, record repository, branch/commit inspected, maintenance state, relevant files, observed design, limitations, and whether the approach is suitable for NexusMemory.

Candidate references to investigate:

- [VectFox](https://github.com/KritBlade/VectFox) — event-oriented memory, hybrid retrieval, lore retrieval diagnostics.
- [Silly-Tavern-MemPalace-Extension](https://github.com/ShinRalexis/Silly-Tavern-MemPalace-Extension) — character-scoped memory, typed facts, salience/freshness retrieval.
- [SillyTavern MemoryBooks](https://github.com/aikohanasaki/SillyTavern-MemoryBooks) — scene-based memory and lorebook-backed storage.
- [SillyTavern documentation and core](https://github.com/SillyTavern/SillyTavern) — supported extension APIs, event lifecycle, prompt injection, data-bank/vector patterns.

Research checklist:

- [x] **Not planned:** Confirm each repository exists and identify its current default branch.
- [x] **Not planned:** Record latest commit and maintenance/activity status.
- [x] **Not planned:** Inspect actual source files rather than relying only on README claims.
- [x] **Not planned:** Map data models and storage formats.
- [x] **Not planned:** Comparative research into extraction triggers and prompts in other extensions.
- [x] **Not planned:** Map retrieval algorithms and ranking.
- [x] **Not planned:** Comparative research into other extensions' prompt injection and character-scoping implementations.
- [x] **Not planned:** Map import/export and migration.
- [x] **Not planned:** Map lifecycle cleanup and event handling.
- [x] **Not planned:** Identify known limitations and compatibility constraints.
- [x] **Not planned:** Compare measured behavior on equivalent test scenarios.
- [x] **Not planned:** Recommend only improvements with a clear benefit and manageable regression risk.

---

## 13. Regression and acceptance test matrix

Run these against the original NexusMemory before and after any approved changes.

- [x] **Not planned:** New chat starts with no unrelated chat memories.
- [x] **Not planned:** Switching between two chats never mixes their records.
- [x] **Not planned:** Group chat uses the correct group and character context.
- [x] **Not planned:** Refresh preserves stored data.
- [x] **Not planned:** Disable/re-enable does not duplicate listeners, UI, or injection.
- [x] **Tracked in consolidated live-test gate:** Extraction disabled while manual memory management still works.
- [x] **Tracked in consolidated live-test gate:** Context injection disabled while extraction and storage behave as configured.
- [x] **Tracked in consolidated live-test gate:** One backend failure does not corrupt successful work.
- [x] **Not planned:** Malformed import is rejected without damaging existing data.
- [x] **Not planned:** Export/import round trip preserves all supported fields.
- [x] **Tracked in consolidated live-test gate:** WKW supports more than two known characters.
- [x] **Tracked in consolidated live-test gate:** A secret's subject is not automatically treated as a knower.
- [x] **Tracked in consolidated live-test gate:** Unknown characters do not receive private knowledge.
- [x] **Tracked in consolidated live-test gate:** A character who learns a secret later receives it only after the disclosure.
- [x] **Tracked in consolidated live-test gate:** Contradictory facts remain distinguishable and are not silently conflated.
- [x] **Not planned:** Large imports respect configured batch size and avoid unnecessary API calls.
- [x] **Tracked in consolidated live-test gate:** Long chats do not silently lose early or late relevant information.
- [x] **Not planned:** Non-English text remains searchable and retrievable.
- [x] **Tracked in consolidated live-test gate:** Manual edits survive extraction, sync, import, and migration as intended.
- [x] **Not planned:** No original chat messages are rewritten by memory processing.

---

## 14. Audit execution order

1. WKW correctness and knowledge-leakage tests.
2. Extraction correctness, idempotency, and batching.
3. Retrieval relevance, ranking, and prompt injection.
4. Persistence, migration, and chat isolation.
5. Import/export round-trip and malformed-input tests.
6. Lorebook synchronization, Wiki classification, and chapter merging.
7. Backend routing and API reliability.
8. UI controls and SillyTavern lifecycle compatibility.
9. Security, performance, and comparative feature opportunities.

For each phase, produce a findings report before moving to implementation proposals.

---

## 15. Findings log

The durable findings register is `docs/NEXUSMEMORY-FINDINGS-LOG.md`. The initial placeholder and preliminary lead below are historical and no longer open.

- Secret subject/owner versus confirmed knowers: resolved in PR #19 and covered by secret-owner/knower regression tests.
- Findings without a current source reproduction are not treated as active defects.
- Current scoped findings and abandoned experiments are recorded in the findings log with their actual PR and CI outcomes.

---

## 16. Change-control gate

No implementation changes should begin until:

- [x] **Not planned:** The relevant checklist area has been inspected end-to-end.
- [x] **Not planned:** Findings have evidence and reproduction steps.
- [x] **Not planned:** Existing behavior and dependencies are understood.
- [x] **Not planned:** A minimal correction or enhancement is proposed.
- [x] **Not planned:** Regression tests are defined.
- [x] **Not planned:** The user approves the proposed scope.

**Core objective:** Make NexusMemory more accurate, reliable, portable, and maintainable while preserving its existing working features.


---

## 17. Make audit results measurable

A checklist item is not complete merely because its code path was read. Use these evidence levels:

- **E0 — Unchecked:** no inspection or test.
- **E1 — Static evidence:** source path traced, but runtime behavior not exercised.
- **E2 — Controlled test:** a repeatable test or fixture confirms the behavior.
- **E3 — Regression-covered:** the test is automated or repeatably documented and included in the regression suite.

Record both status and evidence level for important findings. E2 is the minimum for marking critical behavior Verified; critical behavior should reach E3 before release.

### Severity definitions

- **Critical:** private knowledge leaks, cross-chat data contamination, irreversible data loss/corruption, or extension-wide failure.
- **High:** core memory behavior is materially wrong, important data is lost, or a major workflow is unusable.
- **Medium:** a feature works inconsistently or has a meaningful limitation with a workaround.
- **Low:** limited usability, cosmetic, diagnostic, or low-impact edge-case issue.

Severity describes user impact, not how easy a fix appears.

### Reproducible test record

| Field | What to capture |
|---|---|
| Test ID | Stable ID, e.g. WKW-T03 |
| Build | Commit SHA and extension version |
| Environment | SillyTavern version, browser, relevant extension settings |
| Fixture | Exact minimal chat/memory/import data used |
| Action | Exact steps performed |
| Expected | Explicit pass condition |
| Actual | Observed result, including relevant output |
| Evidence | Test output, screenshot, log excerpt, or source reference |
| Result | Pass, Fail, Blocked, or Not run |

Keep fixtures synthetic. Do not put private chat exports, API keys, credentials, or sensitive personal data in this repository.

---

## 18. Baseline and implementation inventory

Before the first full audit pass:

- [x] **Not planned:** Record the exact main commit SHA and date inspected.
- [x] **Not planned:** Record manifest version and declared dependencies.
- [x] **Not planned:** Inventory all tracked source, settings, styles, docs, tests, and build files.
- [x] **Not planned:** Identify generated, bundled, archived, and obsolete files.
- [x] **Not planned:** Identify every public UI action and map it to its implementation handler.
- [x] **Not planned:** Identify every storage namespace, object store, key format, and migration version.
- [x] **Not planned:** Identify every extraction, retrieval, classification, import, export, sync, and injection entry point.
- [x] **Not planned:** Identify every SillyTavern event subscription and corresponding cleanup.
- [x] **Not planned:** Identify every backend request path and role/profile selector.
- [x] **Not planned:** Map major data flows from source chat → extraction → normalization → storage → retrieval → prompt injection/export.
- [x] **Not planned:** Record existing automated tests, how to run them, and what they do not cover.
- [x] **Not planned:** Do not treat a passing test suite as proof of correctness outside its actual coverage.

Maintain a compact source map in the audit report. For each major subsystem, list its entry points, core functions, data structures, persistence path, and consumers.

---

## 19. Cross-system invariants

These invariants must remain true across feature boundaries, not just within one function:

- [x] **Not planned:** A memory belongs to the correct chat/group scope from creation through export and deletion.
- [x] **Not planned:** Knowledge permissions survive extraction, editing, consolidation, migration, import, export, retrieval, and injection.
- [x] **Not planned:** A fact's identity and provenance survive tier movement and synchronization.
- [x] **Not planned:** Newer information does not silently erase historically relevant information.
- [x] **Not planned:** Manual edits are not silently overwritten by automatic processes.
- [x] **Not planned:** Retrying a failed operation does not duplicate already completed work.
- [x] **Not planned:** Switching chats cannot redirect an in-flight operation into the newly active chat.
- [x] **Not planned:** Disabling one feature does not unintentionally disable independent features.
- [x] **Tracked in consolidated live-test gate:** Context budgets and injection settings are honored by every injection path.
- [x] **Not planned:** Exported data can be restored without relying on hidden state from the original browser session.
- [x] **Not planned:** Errors leave data either unchanged or in a clearly recoverable state.
- [x] **Not planned:** Optional integrations failing do not corrupt core memory data.

For each invariant, test at least one normal path and one failure/interruption path.

---

## 20. Completion gates and audit deliverables

The audit is complete only when these deliverables exist:

1. **Baseline report:** exact commit, version, environment, source map, and existing test coverage.
2. **Findings register:** every Bug, Weakness, and Missing item has evidence, severity, reproduction, and recommendation.
3. **Test matrix:** critical behavior has repeatable fixtures and recorded results.
4. **Comparison report:** claims about other extensions are tied to inspected commits/files and separated from assumptions.
5. **Prioritized plan:** fixes are ordered by impact and dependency, with minimal scope and regression risk.
6. **Regression report:** approved changes pass relevant existing and new tests.
7. **Final status:** remaining known limitations, untested areas, and user-facing caveats are explicit.

Do not declare the extension fully verified if any critical area is only E0/E1, if high-severity failures remain, or if tests were not run in a real SillyTavern environment. Distinguish source-reviewed, automated-test-passed, and live-tested in all progress reports.

### Safe change sequence

For each approved fix:

1. Capture the pre-change commit and relevant source/test baseline.
2. Write or define a failing regression test where practical.
3. Make the smallest isolated change that addresses the demonstrated cause.
4. Run targeted tests, then the broader suite.
5. Inspect the diff for unrelated changes, removed features, hardcoded scenario assumptions, and accidental formatting churn.
6. Verify the relevant cross-system invariants.
7. Report the exact commit, files changed, tests run, results, and remaining limitations.
8. Keep unrelated improvements separate rather than bundling them into a risky patch.


---

## 21. Architecture and operational review leads

The following items were raised during an external review and must be independently verified against the current source. Treat them as investigation leads, not confirmed defects. Record evidence and status using the finding/test templates above.

### 21.1 Single-file architecture and module boundaries

- [x] **Not planned:** Record `index.js` size, line count, and current subsystem/function inventory at the audited commit.
- [x] **Not planned:** Identify natural boundaries for storage, WKW, extraction, retrieval/injection, UI, import/export, and optional modules.
- [x] **Not planned:** Trace shared state, initialization order, circular dependencies, and cross-module calls before proposing extraction.
- [x] **Not planned:** Determine whether static ES module splitting changes load behavior in SillyTavern; do not assume splitting alone improves mobile performance.
- [x] **Not planned:** If modularization is approved, preserve the manifest entry point and verify all required files are included in extension installation/update paths.
- [x] **Not planned:** Prefer staged extraction with behavior-preserving tests over a one-shot rewrite.
- [x] **Not planned:** Benchmark startup/load time and memory before and after any performance-motivated change.

### 21.2 Embedded ICA module and audit scope

- [x] **Not planned:** Confirm all ICA code, settings, storage keys, event listeners, styles, and UI are identified.
- [x] **Not planned:** Document the boundary between core memory and ICA, including shared helpers and lifecycle hooks.
- [x] **Not planned:** Verify ICA can be disabled without affecting core memory, and core memory can be disabled without leaving ICA listeners or DOM decorations behind.
- [x] **Not planned:** Check whether ICA's localStorage backup duplicates extension settings and how conflicts/migrations are resolved.
- [x] **Not planned:** Decide explicitly whether ICA remains bundled, becomes a separate module loaded by the main entry point, or becomes a separate extension/repository.
- [x] **Not planned:** Until that decision is made, keep ICA out of core feature acceptance claims but include shared-runtime and regression-impact checks.

### 21.3 Critical-path test coverage

- [x] **Not planned:** Map each critical subsystem to existing automated tests and identify untested branches.
- [x] **Not planned:** Add focused tests for prompt/injection construction, WKW reconciliation, storage migration, import transaction safety, and generation interception.
- [x] **Not planned:** Test failure paths, cancellation, duplicate events, chat switching, and partial writes—not only happy paths.
- [x] **Not planned:** Keep test names and CI workflow aligned so every committed test is actually executed.
- [x] **Not planned:** Distinguish CI syntax/test success from live SillyTavern integration testing.

### 21.4 Token estimation and multilingual budgets

- [x] **Not planned:** Locate every token-counting/estimation function and every consumer of its output.
- [x] **Not planned:** Compare estimates with SillyTavern's available tokenizer for supported model/tokenizer configurations.
- [x] **Not planned:** Measure estimation error across English, Indic scripts, CJK, mixed-language text, punctuation-heavy text, and code.
- [x] **Not planned:** If exact tokenizer access is unavailable or too expensive, evaluate a configurable conservative fallback and document its limits.
- [x] **Not planned:** Verify token-budget enforcement cannot silently exceed configured limits or systematically starve non-English memories.

### 21.5 Generation interceptor reliability

- [x] **Not planned:** Trace the interceptor signature and all arguments supplied by supported SillyTavern versions.
- [x] **Not planned:** Verify handling of chat context, abort signals, and generation cancellation.
- [x] **Not planned:** Comparative review of generation-interceptor cancellation beyond the scoped WKW scan cancellation tests.
- [x] **Not planned:** Replace silent catches on critical paths with appropriately scoped diagnostics while avoiding private story-content logging.
- [x] **Not planned:** Verify errors fail safely and do not break unrelated generation behavior.

### 21.6 Long-running scans and concurrency

- [x] **Not planned:** Inventory all long-running scan/extraction entry points and their callers.
- [x] **Not planned:** Verify cancellation is supported or define safe cancellation points.
- [x] **Not planned:** Prevent duplicate concurrent scans for the same chat unless concurrency is explicitly safe.
- [x] **Not planned:** Prevent in-flight work from writing into a different chat after a chat switch.
- [x] **Not planned:** Verify progress, cancellation, and partial-result handling.
- [x] **Not planned:** Concurrency testing of simultaneous manual and automatic extraction triggers outside the scoped regression suite.

### 21.7 Release and update policy

- [x] **Not planned:** Confirm the relationship between the manifest version, development/stable branches, tags, and `auto_update` behavior in SillyTavern.
- [x] **Not planned:** Decide whether users should receive development commits automatically.
- [x] **Not planned:** Document a stable release process and rollback path if a stable channel is needed.
- [x] **Not planned:** Do not disable updates or change branch policy until actual updater behavior is verified.

### 21.8 UI rendering and project documentation

- [x] **Not planned:** Inventory large-list rendering paths and identify repeated full-list DOM replacement.
- [x] **Not planned:** Benchmark realistic large datasets before replacing `innerHTML` patterns; prioritize correctness, escaping, and event-handler safety.
- [x] **Not planned:** Add or verify a README covering installation, requirements, first-run setup, settings, backups, known limitations, and support/troubleshooting.
- [x] **Not planned:** Keep README claims consistent with actual manifest and implementation behavior.

### 21.9 Current source observations (baseline only)

The numeric inventory recorded when this section was first written is stale and is not used as current evidence. The current integration baseline for this housekeeping update is `dev` at merge commit `7a3445bdeec3e7afd446c9bfc1762d86dd016e16`. CI executes every `tests/*.test.cjs` file and checks `index.js` syntax. The separate ICA project remains outside this audit's implementation scope; shared runtime regressions are considered only when they affect the scoped WKW/extraction/injection paths.


---

## 22. Historical WKW scan findings — resolved in current `dev`

The defects below were found on an earlier baseline and resolved by PR #16. Their old line references describe the historical reproduction, not the current source.

### WKW-SCAN-001 — Full-chat retry slices candidates using a transcript index

- **Status:** Fixed and merged in PR #16; current regression coverage passes.
- **Severity:** Medium.
- **Evidence:** `index.js:4031` uses `candidates.slice(startMsg)` while `startMsg` is taken from `batch[0].idx` (the original chat-message index) at approximately `index.js:4022`. The `candidates` array is separately constructed after filtering system and empty messages, so its array offsets are not guaranteed to equal original chat-message indices.
- **Expected:** On a failed batch, rebuild smaller batches beginning at the failed batch's candidate-array offset, preserving every remaining candidate exactly once.
- **Actual:** Retry treats an original transcript message index as a candidate-array offset. If earlier transcript messages were filtered, or the scan has already reached a later batch, the slice can start too far into the candidates or be empty. The retry path can therefore omit remaining work or fail while trying to read the rebuilt current batch.
- **Reproduction shape:** Use a transcript where candidate message indices are non-contiguous (for example, `[0, 3, 6, 9]`) and force a later batch to fail once. With a batch beginning at transcript index `6`, `candidates.slice(6)` does not mean “from candidate 6”; it starts at array offset 6 and may return no candidates.
- **Impact:** Full-chat WKW scans can fail during retry and leave the chat only partially scanned. Previously committed batches remain saved; the scan should report an error rather than silently claiming full success.
- **Recommendation:** Track the candidate-array start offset separately from the original transcript message index. Rebuild from that offset and add a regression test with filtered messages plus a forced retry in a later batch.
- **Resolution:** Retry now maps the original transcript index back to the filtered candidate-array offset and fails explicitly if no offset exists.
- **Regression test:** `WKW full-chat retry maps transcript message indices to filtered candidate offsets` in `tests/wkw-regression.test.cjs`.

### WKW-SCAN-002 — Background pause is not cancellation-aware

- **Status:** Fixed and merged in PR #16; current cancellation regression coverage passes.
- **Severity:** Low.
- **Evidence:** `index.js:4002` waits in a polling promise until `wkwRuntime._visibilityHidden` becomes false. The chat-epoch and abort checks occur before this wait, not inside it.
- **Expected:** A paused scan should notice chat changes/cancellation while hidden and release its busy state safely, without waiting for the tab to become visible.
- **Actual:** If the chat changes or cancellation occurs while the page is hidden, the scan remains suspended in the visibility wait until the page becomes visible again. The stale-request guard prevents a later commit, but it does not promptly release the paused operation.
- **Impact:** The WKW scanner can remain marked busy while the app is backgrounded, delaying a new scan after a chat switch.
- **Resolution:** `waitForWkwScanVisibility` checks chat epoch, scan run ID, and abort state while waiting.
- **Regression tests:** `WKW background visibility wait exits when the chat changes`, `WKW background visibility wait exits when its scan is aborted`, and `WKW background visibility wait resumes normally when the page becomes visible`.

### Remaining WKW verification

- [x] **Tracked in consolidated live-test gate:** Exercise WKW extraction and full-chat scanning in a live SillyTavern session.
- [x] **Not planned:** Verify scene-presence heuristics against negated, hypothetical, remembered, and indirect mentions; do not assume a name near an action verb proves physical presence.
- [x] **Not planned:** Test ledger merging across multiple batches, later disclosures, corrections, and roster changes.
- [x] **Tracked in consolidated live-test gate:** Verify prompt injection with multiple present characters, no present confirmed knowers, and large uncertain ledgers.
- [x] **Not planned:** Add the regression tests above before changing implementation code.

No extension implementation code was changed during this audit pass.


---

## 23. Scoped audit status — 2026-12-21

The active audit is intentionally limited to **WKW, extraction quality, and prompt injection**. Other checklist sections are out of scope unless they directly affect these areas.

### WKW-INJ-001 — Scene-presence false positives

- **Status:** Fix verified and merged in PR #24.
- **Evidence:** Baseline `index.js` `getWkwPresentChars` used a broad context window around a name and counted departure verbs as presence evidence.
- **Expected:** Only action evidence associated with the named character should establish presence; explicit departure should remove that character from the present set.
- **Regression test:** `WKW scene presence ignores unrelated nearby actions and clears explicit departures` in `tests/wkw-regression.test.cjs`.
- **Implementation commit under review:** `8548f1fd51aa64c64027d6f706dfccd1dd5d9bf4`.
- **Verification:** PR run #50693847329 passed all 85 tests and the JavaScript syntax check. Code commit `8548f1fd51aa64c64027d6f706dfccd1dd5d9bf4`; test fixture correction `9fec6ce9f023cb0968bf4157d9f1aa46806ca850`; merged commit `48d51ef59d9973d8abc0d0a87cad90376f686724`. The specific false-positive/departure cases are verified; broader live scene-presence behavior remains to be tested in SillyTavern.

### Scope and closure rule

- WKW, extraction quality, and injection are the only active audit sections.
- A checklist item is verified only when the source behavior and a targeted regression test support it; record the exact commit and CI run in `docs/NEXUSMEMORY-FINDINGS-LOG.md`.
- After these three areas are complete, stop and report the remaining live SillyTavern tests. Do not continue into unrelated sections or broad refactoring.


---

## 24. WKW-INJ-002 — Unambiguous first-name presence aliases

- **Status:** Confirmed under-injection weakness; fix submitted on PR branch, pending CI and merge.
- **Evidence:** Baseline `getWkwPresentChars` compared only full canonical names, so a unique first-name mention/speaker did not match the canonical roster entry.
- **Expected:** Resolve first-name aliases only when the roster contains exactly one matching canonical character; preserve ambiguity when names collide.
- **Regression test:** `WKW presence resolves unique first-name aliases but rejects ambiguous ones` in `tests/wkw-regression.test.cjs`.
- **Implementation commit:** `9b138b59366a4124e22d3cc55d9a042dc7307970`; final test-helper commit `1b0780bb0cda97494a7ccd3b0ac2fd1679579b5f`; merged commit `5248bda507a079d57f94f9223647ee2150430d3b`.
- **Verification:** PR run #50694259120 passed all 86 tests and the JavaScript syntax check. Unique first-name aliases now resolve; ambiguous first names remain unresolved. Broader live scene-presence behavior remains open. This was an under-injection issue, not a confirmed information leak.


---

## 25. WKW-EXTRACT-001 — Existing-fact knowledge-event source references

- **Status:** Fixed, CI-verified, and merged in PR #29.
- **Evidence:** The existing-fact update path recomputed source refs using only the current candidate batch and top-level item indices, discarding normalized refs from knowledge events and earlier scene context.
- **Expected:** Merge `normalizedKnowledge.sourceMsgRefs` into existing fact evidence so edits/deletions can invalidate the correct knowledge event.
- **Regression test:** `WKW existing-entry updates retain source refs from knowledge events in prior scene context` in `tests/wkw-regression.test.cjs`.
- **Implementation commit:** `6ef25fae83a329d790d10050dac3dd5de874a8a5`; regression-test commit `30f4ffc5628f1895070b2208176d84a6f3823210`; merged commit `dd409b771f8451b79b4bcd5ebe8cb15f384bd88c`.
- **Verification:** PR run #50694477467 passed the full test suite and JavaScript syntax check. The automated test confirms existing-entry updates retain event-only references from earlier scene context. Live SillyTavern testing is still required for actual disclosure-edit/deletion lifecycle behavior.


---

## 26. WKW-EXTRACT-002 — Stale knowledge after source-message mutation

- **Status:** Fixed, CI-verified, and merged in PR #31.
- **Evidence:** When an automatic entry had both an original fact source and a later disclosure source, deleting/editing the disclosure removed only that reference. The entry survived because its original source remained, but its knowledge ledger still retained the stale disclosure event.
- **Expected:** Invalidate the automatic entry if any tracked supporting source changes, and rewind before its earliest source so extraction can rebuild the entry and ledger from current chat content.
- **Regression test:** `WKW source reconciliation invalidates an entry when any supporting message changes` in `tests/wkw-regression.test.cjs`.
- **Implementation commit:** `89c6ba5f9da118992c812b8c4ff48947cdd3be49`; regression-test commit `589c11a1d7752a1593b47afcbd481844d114be26`; merged commit `7092f84f8d73814c636e7979d6eab371854a4c2c`.
- **Verification:** PR run #50694732279 passed the full test suite and JavaScript syntax check. Automatic entries are now invalidated and rewound when any tracked source ref changes. Live SillyTavern testing remains necessary for actual edit/delete and re-extraction lifecycle behavior.


---

## 27. WKW-EXTRACT-003 — Backfill legacy knowledge-event source references

- **Status:** Fixed, CI-verified, and merged in PR #33.
- **Evidence:** Older automatic entries may contain per-character history source indices and evidence quotes without matching item-level source refs, so message mutation could bypass the newer invalidation logic.
- **Expected:** Recover missing event refs only from a unique exact-quote match; persist recovered refs and shifted event indices; invalidate an automatic entry when its tracked evidence is stale, repeated, or cannot be safely recovered.
- **Regression tests:** `WKW reconciliation backfills missing legacy event refs from exact evidence quotes`; `WKW reconciliation does not re-anchor a previously tracked deleted disclosure to a repeated quote`; `WKW legacy source backfill rejects duplicate evidence quotes`; `WKW reconciliation persists source-ref backfills and re-indexed history`.
- **Implementation commits under review:** `c158320c8b631e36351c7cc8b715724f9c78b8bc`, `456bcf802a3d9dcd3bc21820b7d98ba005019040`, `1767f47406ba0a4de55a40d1b3633f5bec57c4cf`; test commits `cfa139a6d6bd24b027cf75b1e2cbf936a7bc7fa2`, `f0c02e4716376e8ff7f0d3de95fbb1f85a34688`.
- **Verification:** PR #33 run #50695184918 and PR #35 run #50695407337 passed all tests and the JavaScript syntax check. Backfill requires a unique exact-quote match; duplicate/ambiguous quotes and stale tracked refs invalidate the automatic entry. Recovered refs and re-indexed history are now persisted. Live legacy-data migration and edit/delete behavior remain to be tested in SillyTavern.


---

## 28. WKW-INJ-003 — Fail closed when message reconciliation errors

- **Status:** Fixed, CI-verified, and merged in PR #37.
- **Evidence:** Mutation event handlers previously reported reconciliation errors without clearing the old injected prompt; save rollback likewise restored old memory but left stale prompt text active.
- **Expected:** Clear WKW injection on every message-mutation reconciliation error, including save failures.
- **Regression test:** `WKW mutation reconciliation clears injected knowledge when reconciliation fails` in `tests/wkw-regression.test.cjs`.
- **Implementation commit:** `77dd0ce6a77cf8aa3f122d82196a7044e916e470`; regression-test commit `d8e8a479a3fc81fd5d107bc5091b0fd8a70218ec`; merged commit `23e54e3af05cb8e28008f2bd75a78ce9f0db7683`.
- **Verification:** PR run #50695608558 passed the full test suite and JavaScript syntax check. The four mutation event handlers and save rollback now clear WKW injection on errors. Live testing must still confirm the extension clears the prompt after a simulated save/reconciliation failure.


---

## 29. WKW-EXTRACT-004 — Reject automatic facts without source evidence

- **Status:** Fixed, CI-verified, and merged in PR #39.
- **Evidence:** The extraction prompt requires item-level source message indices, but the extraction loop previously accepted a fact even when normalization produced no valid source refs.
- **Expected:** Do not add or update an automatic fact unless it has at least one valid keyed source reference from the item or its validated knowledge events.
- **Regression test:** `WKW extraction rejects facts without verifiable source references` in `tests/wkw-regression.test.cjs`.
- **Implementation commit:** `45220355b62d433f54266904b0fc5f50be1c44ec`; regression-test commit `2b9e7adbaaa0ceb72c59217f8e11811ae7bfe155`; test-loader correction `e56b5cce432655ac718da0443c1f0f2ac408c311`; merged commit `5c1c61a2840b8c8979b9b81f265235affd3125c6`.
- **Verification:** PR run #50695857160 passed all tests and the JavaScript syntax check. The extractor now requires at least one valid keyed source ref, whether from the fact-level indices or validated knowledge events. Live model-output testing should confirm both valid source paths still work.


---

## 30. WKW-INJ-004 — Include all rendered ledger fields in prompt cache signature

- **Status:** Fixed, CI-verified, and merged in PR #42.
- **Evidence:** Injection text includes `legacyClaim`, but the previous item signature did not. A legacy-claim change alone could leave cached prompt text stale.
- **Expected:** Cache signature changes whenever any field rendered by WKW injection changes.
- **Regression test:** `WKW prompt cache signature changes for every rendered knowledge-state field` in `tests/wkw-regression.test.cjs`.
- **Implementation commit:** `aa4f92e457b1f5831c38e2c7e250ca50192815fe`; regression-test commit `1811fa4daab080e65f71cdbe5178103a6329c8ac`; merged commit `d32e80051e12e72c8c25d95c36cb8a2bcbe9e031`.
- **Verification:** PR run #50696306784 passed all tests and the JavaScript syntax check. The prompt cache signature now changes for every rendered ledger field, including legacy-claim metadata.


---

## 31. WKW-KNOW-001 — Separate suspected from confirmed knowledge

- **Status:** Implemented, CI-verified, and merged in PR #44.
- **Expected:** Keep `suspected` distinct from `known`, `unknown`, and `uncertain`; suspected facts must never be labelled confirmed.
- **Implementation:** New ledger state; extraction prompt rules; separate suspected injection section; manual editor/list support; backward-compatible import/export handling.
- **Regression tests:** Suspected-to-known progression; legacy manual vs automatic migration; roster normalization; JSON import; mutually exclusive manual states; suspected-only injection and visibility filtering.
- **Implementation commits:** `4066c09980e51d00b51f9b46fa76af9e313d010a`, `191b40ba698ff82e0db58075cd65caa9c22da021`, `0e19f5f02e1050bf4b62b3249603146945ab542d`, `8aa8163e9d600c30bd83f986ddc502246e4c9685`, `aeea8fce7695ec7ce4bd13aea32f819a1b0f5551`, `5e4660d26d84acb1f18e6ca9b095b90e03decd5e`; regression-test commits `2ce2b45eb6da6622fd949f31f42cd697a894d9a4`, `908eb918567280d15a9c517a82bbdd6629ec5a57`, `1c8c034bf2c3952ba048727fe17f5207569ba994`, `bcb90d04bcfdb83d4217a86016eca71ad7e66ad8`, `5772bc1c25290a97e04eae871c895f1198038b06`, `3acdde27e02c53e1aa953855170a235c6e8e122f`, `212944b4143c5e247d5c9042de7293ad6120bb2d`; merged commit `a6e48fcced305165b2f6bef45eef0b4a0abcb22e`.
- **Test commits:** `2ce2b45eb6da6622fd949f31f42cd697a894d9a4`, `908eb918567280d15a9c517a82bbdd6629ec5a57`, `1c8c034bf2c3952ba048727fe17f5207569ba994`, `bcb90d04bcfdb83d4217a86016eca71ad7e66ad8`, `5772bc1c25290a97e04eae871c895f1198038b06`.
- **Verification:** PR run #50697594018 passed all tests and the JavaScript syntax check. Suspected knowledge is now represented separately, shown in its own injection section, and preserved through manual editing and import/export. Live model-output testing is still needed to confirm the extractor distinguishes explicit suspicion from vague uncertainty in varied scenes.


---

## 32. Scoped audit completion matrix

### Verified by automated tests
- [x] WKW confirmed/suspected/unknown/uncertain states and later learning. PR #44; `WKW suspected knowledge stays distinct from confirmation and can later become known`.
- [x] WKW roster growth, aliases, ambiguity rejection, and active-group roster membership. `ledger entries absent from the current roster are preserved and restored when the roster grows`; `first-name ledger aliases resolve only when the roster match is unambiguous`; `active group members are included in the story roster even before they speak`.
- [x] WKW import/manual state preservation and mutually exclusive manual states. `WKW JSON import preserves ledger fields and merges duplicate fact histories`; `WKW JSON import accepts suspected state and rejects overlapping manual states`.
- [x] WKW source provenance, mutation invalidation, legacy backfill, and fail-closed error handling. PRs #33, #35, #37.
- [x] Extraction prompt atomicity/rumour separation and evidence validation. `WKW extraction prompt requires atomic facts and separates rumours from underlying claims`; `knowledge events require a canonical character, valid state and source evidence`.
- [x] WKW retry index mapping and background cancellation. `WKW full-chat retry maps transcript message indices to filtered candidate offsets`; chat-change and abort visibility-wait tests.
- [x] Prompt visibility under present-knower filtering. PR #41; CI run #50696161009; merge `184c548a3fb9f2b3ad3df0b9d6f9123cf9d88c65`.
- [x] Prompt fail-closed mutation errors and full rendered-item cache signature. PRs #37 and #42.

### Verified by PR #46
- [x] Presence/roster cache signature changes when present characters or the roster changes and is stable across order-only changes. Test: `WKW prompt cache presence signature changes with roster and present-character changes`. PR CI run #50697913211 passed; merge commit `f64380c4906762d0ed3edfe7e41f7345aafc73c7`. Post-merge CI run #50697979482 was queued at the time of this documentation update.

### Remaining live SillyTavern tests
- [x] **Tracked in consolidated live-test gate:** Real-model extraction of partial disclosures, overhearing, public announcements, rumours, mistaken beliefs, suspicions, corrections, and retractions.
- [x] **Tracked in consolidated live-test gate:** Multi-batch extraction with long messages and staged disclosures; check omissions and duplicate events.
- [x] **Tracked in consolidated live-test gate:** Group scenes, group-chat roster changes, aliases, departures, large casts, and present-character filtering.
- [x] **Tracked in consolidated live-test gate:** Prompt token-budget truncation, placement/depth, cache refresh after chat/roster changes, and disable/chat-switch clearing.
- [x] **Tracked in consolidated live-test gate:** Simulated save/reconciliation failure to confirm stale WKW prompt text is cleared in the running extension.


---

## Follow-on scoped verification — 2026-12-21

- [x] **FACT-MERGE-001:** Normalized key/value de-duplication in explicit extraction, legacy hydration, and structured reconciliation. PR #48; tests: `extractFactPairs de-duplicates by normalized key and value, not raw spelling`, `structured fact de-duplication preserves distinct values and invalid metadata`, and `fact reconciliation ignores duplicate structured key/value pairs after normalization`. PR CI #50772438637 and post-merge CI #50772510996 passed; squash merge `6f451dddfba778a2974d1c48b4557381aaaceb8c`.


- [x] **CANON-FACT-001:** Pinned-canon structured-fact validation and fact preservation/deduplication through Wiki/Secrets merge and supersede operations. Tests in `tests/pinned-canon-facts.test.cjs`; PR CI #50773049904 and post-merge CI #50773132260 passed; squash merge `bbabcf3a390c90170503cb67f61510f6f66c8352`.


- [x] **WKW-PRES-001:** Recent named references count as presence unless explicitly absent/departed; preserve secret-leak filtering and require explicit re-entry after departure. Tests in `tests/wkw-regression.test.cjs`; PR CI #50773782802 and post-merge CI #50773899969 passed; squash merge `f15e7b3637c25eb6b60ad10b521729f28cd27776`.


- [x] **WKW-SOURCE-001:** Ignore whitespace, presentation header/formatting, and mutable timestamp-only edits in WKW source identity while retaining semantic and speaker attribution. Tests in `tests/wkw-regression.test.cjs`; PR CI #50774463033 and post-merge CI #50774551683 passed; squash merge `41e56ec56e9bb7a8cf6fbab9b7939d34072a02d8`.


- [x] **FACT-KEY-001:** Add a canonical fact-key alias map shared by extraction, hydration, pinned-canon comparison, and reconciliation, preserving original display labels and distinct relation semantics. Tests in `tests/memory-core.test.cjs` and `tests/pinned-canon-facts.test.cjs`; PR CI #50774962046 and post-merge CI #50775081854 passed; squash merge `9084d0af3b77175492048c56ed5ae5c1a2f815db`.


- [x] **WKW-DEBUG-001:** Visible, chat-scoped diagnostics panel merged in PR #53; PR CI #50777029615 and post-merge CI #50777130480 passed.




- [x] **WKW-PRES-002:** Exclude modal/hypothetical, reported, possessive, and object-only mentions; anchor departure/absence cues to the named character. PR #54; PR CI #50780192682 and post-merge CI #50780302526 passed; merge `fa12fc70661da275e3deb59a5f592a435d8f4f11`.
- [x] **WKW-PRES-003:** Add per-chat manual Present now override for injection only, empty-list automatic fallback, scoped persistence, settings controls, and cache refresh. PR #54; PR CI #50780192682 and post-merge CI #50780302526 passed; merge `fa12fc70661da275e3deb59a5f592a435d8f4f11`.
- [x] **Branch policy:** Create `dev`, retain `main` as tested installable default, trigger CI for `dev`, reserve dev-to-main merges for an explicit `release` instruction, and use the plain repository install URL. The `stable` GitHub ref remains because branch deletion is not available through the connected GitHub operations.
- [x] **PERF-LARGE-001:** Measure actual 5,000-entry injection build, heap delta, and WKW diagnostics update. PR #59; PR CI #50936109942 and post-merge CI #50936215854 passed. Measured: 36.7 ms full injection build, 2.06 MiB heap delta, 0.90 ms diagnostics update using mock DOM (browser paint/layout excluded).


- [x] **TEST-NEUTRAL-001:** Neutralize remaining reconciliation contradiction, temporary-condition, pinned-canon, unstructured-prose, and duplicate-fact fixtures. PR #56; PR CI #50780912663 and post-merge CI #50781052320 passed; merge `e87e72e6d091f85f03722fc83f4a5019be53f837`.
- [x] **WKW-V2-DRAFT-001:** Close the incomplete WKW v2 foundation draft as superseded. PR #15 is closed and titled `[Superseded] WKW v2 evidence-ledger foundation (historical draft)`; its `epistemic.version: 2` / `legacy_unverified` / `disputed` contract is not implemented by current `dev` and must not be treated as the active design.
---

## Consolidated live SillyTavern verification — user-owned

- [ ] **Live-test WKW, extraction quality, and injection in SillyTavern.** This is the only remaining open checklist item. Cover real-model partial disclosures, overhearing, public announcements, rumours, mistaken beliefs, suspicion versus confirmation, corrections/retractions, long messages and multi-batch extraction; group scenes, roster changes, aliases, departures and large casts; modal/hypothetical/reported/object-only presence cues; manual Present now persistence and chat isolation; prompt placement, token-budget truncation, cache refresh, disabling injection, chat switching, and simulated save/reconciliation failures. Check for omissions, duplicates, stale knowledge, and secret leakage.
