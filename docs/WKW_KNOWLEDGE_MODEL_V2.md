# WKW v2: Evidence-led knowledge model

## Purpose

Replace sentence-pattern attribution and roster-complement guesses with a source-backed model of how each character acquired (or did not acquire) each fact. The model must reason across the transcript, but every stored conclusion must be traceable to transcript evidence. No character names, story locations, titles, or phrasing patterns may be hardcoded.

This document defines the migration contract before changing the live extraction path. The existing WKW data remains readable during rollout.

## Core distinction

WKW tracks knowledge of a proposition, not merely who uttered a sentence or appeared in a scene.

- A speaker is evidence that they made an utterance. It is **not automatically evidence that they know the proposition is true**; they may be lying, mistaken, quoting someone, roleplaying, or expressing uncertainty.
- A recipient may learn the proposition through communication, but only when the content and delivery support that conclusion.
- Presence is evidence only for information that could actually be perceived (audible, visible, readable, etc.) in the established scene.
- A name mention is identity evidence at most; it is not evidence of knowledge or presence.
- Failure to find evidence that someone knows a fact is not proof that they definitely do not know it.

## v2 data contract

Each fact remains a WKW item and gains a versioned `epistemic` object:

```json
{
  "epistemic": {
    "version": 2,
    "assessments": [
      {
        "character": "Canonical character name",
        "status": "confirmed | probable | unknown | confirmed_not_known | disputed",
        "confidence": "high | medium | low",
        "evidence": [
          {
            "eventId": "stable event id",
            "sourceMsgRefs": ["existing stable WKW source reference keys"],
            "mode": "direct_disclosure | overheard | witnessed | read | discovered | inference | prior_knowledge | correction",
            "basis": "short explanation grounded in source text",
            "scope": "exact fact or subclaim supported"
          }
        ]
      }
    ],
    "events": [
      {
        "id": "stable event id",
        "type": "disclosure | observation | overhearing | reading | discovery | correction | denial | concealment",
        "sourceMsgRefs": ["existing stable WKW source reference keys"],
        "actors": ["canonical names"],
        "recipients": ["canonical names"],
        "audience": "explicit | inferred | unknown",
        "contentScope": "the exact fact/subclaim conveyed",
        "reliability": "reliable | uncertain | deceptive | unknown"
      }
    ]
  }
}
```

The actual implementation may add fields, but it must preserve these semantics. Assessments are per character and per fact; no global scene-presence list may silently become a knowledge list.

## Status semantics

- `confirmed`: source evidence directly establishes that the character knows this proposition (or was given it as information, where the tracked fact is explicitly about being told rather than objective truth).
- `probable`: plausible evidence exists, but a necessary link is uncertain (for example, audibility or attention).
- `unknown`: the transcript does not establish whether the character knows.
- `confirmed_not_known`: the story explicitly establishes lack of knowledge at a relevant point in time. This is rare and must have evidence.
- `disputed`: conflicting evidence exists and cannot safely be resolved.

The UI may continue to display a compact Known By / Unknown To view for compatibility, but the authoritative record is the per-character assessment. "Unknown To" must never be presented as proven ignorance merely because a character is absent from Known By.

## Reasoning pipeline

1. **Character registry**
   - Build a story-scoped registry from actual chat speakers, active group membership, relevant active lorebook/world-info person entries, and explicitly person-classified Wiki entries.
   - Keep provenance for every candidate (speaker, group, lorebook, Wiki, explicit user addition).
   - Exclude locations, organizations, factions, generic entities, the narrator/world card title, and unrelated global character cards.
   - Resolve aliases only with unambiguous identity evidence. Preserve ambiguous aliases as unresolved references rather than merging people.
   - A character may be in the registry without being present in a scene.

2. **Fact and event extraction**
   - The model identifies facts/subclaims and the events that may transmit or establish them.
   - It must cite exact transcript message references and quote/paraphrase the supporting span briefly.
   - It returns events separately from character assessments. It must not simply output an ungrounded `knownBy` list.
   - Statements, beliefs, accusations, lies, questions, hypotheticals, rumours, and confirmed facts remain distinct.

3. **Evidence validation**
   - Reject source references outside the supplied transcript window.
   - Resolve every named participant against the registry; retain unresolved names for review rather than silently inventing roster members.
   - Validate that cited source messages actually exist and that the cited evidence scope corresponds to the tracked fact.
   - Do not manufacture evidence from message speaker, name mentions, physical-presence heuristics, or roster membership alone.
   - Deterministic code validates structure and provenance; semantic reasoning remains model-assisted, not a growing pile of language-specific regexes.

4. **Temporal knowledge ledger**
   - Apply events in transcript order.
   - Knowledge is acquired at an event and remains known unless the story provides a reason to revise it (correction, revealed deception, memory loss, etc.).
   - Later disclosure updates only the recipients supported by that event.
   - Conflicting evidence is retained and surfaced as disputed; it is not silently overwritten.
   - A character's knowledge of a false claim is tracked separately from whether the claim is true.

5. **Compatibility projection**
   - Keep legacy `knownBy`, `unknownTo`, and evidence fields during migration.
   - `knownBy` is a compatibility projection of v2 `confirmed` assessments only.
   - `unknownTo` is a UI compatibility projection of characters not confirmed to know, but the UI must label it as "not established to know" unless explicit `confirmed_not_known` evidence exists.
   - Existing manual edits remain authoritative and must not be overwritten by automatic migration or scans.
   - Existing records without v2 evidence are marked `legacy_unverified`; do not fabricate v2 evidence for them.

## Migration and rollout

- Add v2 fields without deleting or renaming existing fields.
- Read old records unchanged; do not infer missing evidence from their old `knownBy` / `unknownTo` lists.
- New scans write v2 assessments and then update compatibility projections.
- Manual edits continue to work and are represented explicitly as user-authored evidence.
- Provide a reversible migration path and preserve source references, revisions, statuses, and IDs.
- Do not switch prompt injection to v2 until v2 validation and projection tests pass.
- Do not make full-history local registry scans call the model/API. Model calls remain limited to configured extraction.

## Test matrix / acceptance criteria

### Identity and roster
- World/location/organization/narrator card titles are never automatically characters.
- Relevant active lorebook people are included; unrelated global lorebooks and non-person entries are excluded.
- Group candidates are scoped to the active story and validated.
- First-name aliases resolve only when unique; ambiguous aliases remain unresolved.
- Characters appearing only in earlier chat history remain in the story registry.

### Knowledge acquisition
- Direct disclosure to one recipient does not inform everyone in the room.
- A public announcement informs only an established audience with evidence of audibility/attention.
- Overhearing requires an established opportunity to hear; mere presence is insufficient.
- Witnessing applies only to perceptible events and facts actually observable.
- Reading requires access to the relevant written content.
- Independent discovery requires its own source evidence.
- A character can know a claim was made without knowing that claim is true.
- Lies, suspicion, questions, hypotheticals, rumours, and mistaken beliefs are not upgraded into objective facts.
- Later disclosures update only supported recipients.
- Corrections and revealed deception can change the character's assessment without deleting the historical event.
- A character who speaks is not automatically credited with objective knowledge of every proposition in their message.
- Unknown is not converted into confirmed ignorance.

### Reliability, persistence, and compatibility
- Every assessment has valid source references or explicit user-authored provenance.
- Invalid/out-of-batch message references are rejected.
- Duplicate fact merging preserves all independent evidence events.
- Manual edits, imports, exports, revisions, and existing IDs survive migration.
- Incremental and full-chat scans produce compatible results for the same transcript.
- No extra API calls are introduced for local character registry construction.
- WKW works independently of other Nexus Memory extraction tiers.

## Implementation sequence

1. Introduce and test pure v2 schema/validation/projection helpers.
2. Replace the current extraction contract with event + assessment output, retaining one configured extraction call per batch.
3. Add active lorebook character-registry provenance using the supported SillyTavern runtime APIs.
4. Add chronological ledger application, deduplication, and conflict handling.
5. Update inspector/editor/export/import and prompt injection to expose v2 semantics.
6. Run the full regression suite, add scenario fixtures covering the matrix above, and only then enable v2 by default.

The old regex attribution helper is not part of the v2 reasoning path. It may remain temporarily for legacy compatibility tests, but it must not add knowledge to v2 assessments.
