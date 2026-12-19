# WKW Epistemic Ledger Redesign

## Why this redesign is necessary

The current WKW pipeline mixes four separate questions:

1. Which people exist in this story?
2. What fact is being tracked, and where did it come from?
3. Which people acquired that information, and by what route?
4. What can safely be said about everyone else?

The current implementation answers these with a chat-derived roster, model-supplied `knownBy`, a small deterministic speaker/addressee regex pass, and a computed roster complement called `unknownTo`. This creates structural errors:

- A partial or contaminated roster makes every downstream knowledge list wrong.
- The model's `knownBy` is accepted after name validation, even when the evidence does not support it.
- A message speaker is not necessarily the in-world speaker when the message is narrated.
- Presence is not equivalent to hearing, seeing, understanding, or learning.
- The roster complement is presented as confirmed ignorance, although lack of evidence is not evidence of ignorance.
- Incremental batches can omit earlier messages needed to establish who learned a fact or whether it was later disclosed.

## Target architecture

### A. Story character registry

Build one canonical, story-scoped registry from explicit evidence sources:

- Actual chat speakers, excluding user/system/narrator/world-card labels.
- Active group participants, resolved against SillyTavern character data.
- Character/person-classified Nexus Memory Wiki records, but only when tied to this story.
- Entries from the active story's World Info/Lorebook only when their metadata or content explicitly identifies a person/character.
- Explicit identity statements in the transcript, retained with their source message.

Each registry record should retain canonical name, aliases, source type, source reference, and identity confidence. A location, organization, faction, room, title, or generic capitalized phrase must never become a person solely because it appears in prose. Global inactive lorebooks and unrelated saved cards must not enter the story registry.

### B. Fact records and source evidence

A fact is a proposition, not just a sentence. Keep:
- Stable fact identity and normalized proposition.
- Original wording and relevant qualifiers (rumour, belief, suspicion, deception, uncertainty).
- Source message references and source text hashes.
- Whether the proposition is asserted, disputed, suspected, false, or unresolved.
- Timeline/order information.

Automatic deduplication uses a conservative normalized proposition key, not word-overlap similarity. Negation, modality, rumour/suspicion qualifiers, and other meaningful words remain part of the key so contradictory or uncertain propositions are not silently merged. This may retain some near-duplicate wording rather than risk merging different claims.

### C. Per-character knowledge ledger

Track knowledge separately for every canonical character and every fact:

- `known`: positive evidence that the character acquired the information.
- `unknown`: positive evidence that the character did not know it at that point (for example, an explicit statement that they have not been told or do not know).
- `uncertain`: the available story evidence does not establish either state.

Every state should carry evidence references, a verbatim quote validated against at least one cited message, acquisition method (direct statement, witnessed event, overheard, read, told, independently discovered, or other model-described route), confidence, and a concise reason. Do not turn a mere absence from the known list into confirmed ignorance.

Knowledge is time-dependent. A later disclosure adds a knowledge event; it must not rewrite the fact's earlier distribution. A character can know a false belief or rumour without the underlying proposition being true.

### D. Evidence-grounded reasoning

The model may interpret natural language and narrative context, but it must return structured claims tied to exact transcript message references. Deterministic code validates:
- Referenced messages exist and are in the supplied evidence window.
- Character names resolve unambiguously to the story registry.
- Each knowledge transition has at least one supporting source.
- Unknown states require affirmative evidence, not omission.
- Contradictions and uncertain narration remain uncertain rather than silently promoted to canon.

No finite collection of sentence-pattern regexes should be the primary reasoning engine. Deterministic code is for identity resolution, schema validation, evidence integrity, chronology, and safe merging—not pretending to understand every way people communicate.

### E. Prompt injection

Inject confirmed knowledge with its holders and relevant acquisition context. Keep uncertain distribution explicitly uncertain. Never instruct the model that every character outside `known` is definitely ignorant unless an explicit unknown state is supported. Knowledge must not transfer merely because characters share a scene, relationship, faction, or location.

## Migration and compatibility

- Do not delete or reset existing WKW records.
- Preserve fact text, IDs, source references, revisions, manual edits, and scan cursors.
- Existing manually edited Known By values remain explicit user assertions.
- Existing automatically generated `unknownTo` complements must not be silently reinterpreted as proven ignorance; migrate them to `uncertain` unless stronger evidence exists.
- Existing automatically generated `knownBy` values are retained as `legacyClaim: known` with `uncertain` state until re-evaluated; only manual assertions remain immediately asserted.
- Existing automatically generated `knownBy` values are retained as `legacyClaim: known` with `uncertain` state until re-evaluated; only manual assertions remain immediately asserted.
- Existing auto-extracted `knownBy` values should be retained as legacy assertions with visibly marked legacy provenance until re-evaluated, rather than discarded or treated as newly verified evidence.
- Keep legacy `knownBy`/`unknownTo` fields as compatibility projections while the UI and injection move to the ledger.
- Migration must be idempotent and must not add model/API calls merely to load or normalize stored data.

## Implementation sequence

1. Add pure schema, identity-resolution, evidence-validation, and migration helpers with tests.
2. Replace the roster builder with a story-scoped registry and verify the actual SillyTavern active World Info API before reading Lorebook data.
3. Change extraction output to per-character knowledge events with exact source references; validate before commit.
4. Make incremental and full scans share the same chronological event processor, with enough preceding evidence to handle disclosures across batch boundaries.
5. Rework merging so later learning events append to the ledger instead of unioning all names forever; use conservative proposition identity to avoid merging negated or qualified facts.
6. Rework injection and UI to distinguish known, explicitly unknown, and uncertain.
7. Run the full regression suite, syntax checks, migration tests, and scenario matrix before merging.

## Required regression matrix

- Multi-person public conversation with established listeners.
- Private conversation with one addressee and absent characters.
- Overheard conversation, including a character who is present but unable to hear.
- Witnessed non-verbal event.
- Character learns later through a third party.
- Character reads a letter/report after the original event.
- Explicitly unknown versus simply not mentioned.
- Rumour, suspicion, mistaken belief, lie, correction, and contradiction.
- Narrator/world-card messages versus actual in-world speakers.
- First-name aliases, duplicate first names, aliases shared by multiple people.
- Person names versus locations, institutions, factions, ranks, titles, and generic capitalized phrases.
- Group chat and individual chat.
- Facts and disclosures split across extraction batch boundaries.
- Edited, deleted, swiped, or reordered source messages.
- Existing manual entries, imported WKW data, and legacy auto-extracted records.
- Large roster and long conversation without additional local-scan API calls.
