import test from 'node:test';
import assert from 'node:assert/strict';
import { NexusKernel } from '../core/kernel.js';
import { createLogger } from '../core/logger.js';
import { ErrorCodes } from '../core/errors.js';
import {
    createCanonicalDocument,
    createCanonicalModelModule,
    createRecord,
    getRecordById,
    validateCanonicalDocument,
} from '../domain/canonical/index.js';
import { createMemoryDomainModule } from '../domain/memory.js';
import { createEntityIdentityModule } from '../domain/identity/index.js';
import { createIngestionModule } from '../ingestion/index.js';
import { buildEvidence } from '../ingestion/evidence.js';
import { createWkwModule } from '../wkw/index.js';
import { createEpistemicModule } from '../epistemic/index.js';
import { createTemporalModule } from '../temporal/index.js';
import { createSceneModule } from '../scene/index.js';
import { createReconciliationModule } from '../reconciliation/reconciliation-service.js';
import {
    createViewsModule,
    ViewProjectionEngine,
    VIEW_NAMES,
} from '../views/index.js';

const NOW = Date.UTC(2026, 0, 1, 0, 0, 0);
const silentLogger = () => createLogger({ name: 'views-test', level: 'silent' });

async function createServices() {
    const kernel = new NexusKernel({ logger: silentLogger() });
    kernel.register(createMemoryDomainModule());
    kernel.register(createCanonicalModelModule());
    kernel.register(createEntityIdentityModule());
    kernel.register(createIngestionModule());
    kernel.register(createWkwModule());
    kernel.register(createEpistemicModule());
    kernel.register(createTemporalModule());
    kernel.register(createSceneModule());
    kernel.register(createReconciliationModule());
    kernel.register(createViewsModule());
    await kernel.boot();
    return {
        kernel,
        canonical: kernel.getService('domain.canonical'),
        identity: kernel.getService('domain.identity'),
        epistemic: kernel.getService('epistemic.service'),
        temporal: kernel.getService('temporal.service'),
        reconciliation: kernel.getService('reconciliation.service'),
        views: kernel.getService('views.service'),
    };
}

function storyScope(storyId = 'story-a') {
    return { kind: 'story', id: storyId, label: storyId, metadata: { owner: storyId, shared: false } };
}

function globalScope() {
    return { kind: 'global', id: null, label: 'Global', metadata: { owner: 'global', shared: true } };
}

function makeEvidence(messageId, excerpt, { kind = 'direct_statement', confidence = 0.8 } = {}) {
    return buildEvidence({
        kind,
        messageId,
        messageIndex: 0,
        chatId: 'views-chat',
        speaker: 'Narrator',
        timestamp: null,
        excerpt,
        confidence,
        messageRevision: 1,
        contentHash: '',
        swipeId: null,
        isUser: false,
        isSystem: false,
    });
}

function makeFact(canonical, { id, statement, scope = storyScope(), confidence = 0.8, evidence, protection = { level: 'none', locked: false }, lifecycle = { status: 'active' }, extensions = {} }) {
    return createRecord('fact', {
        id,
        statement,
        scope,
        sourceEvidence: [evidence],
        confidence,
        lifecycle,
        protection,
        revision: { number: 1 },
        metadata: {},
        extensions: {
            epistemic: {
                kind: evidence.kind,
                establishedTruth: lifecycle.status === 'active',
                requiresConfirmation: false,
                evidenceKinds: [evidence.kind],
            },
            ...extensions,
        },
    }, { now: NOW });
}

function makeSecret(canonical, { id, fact, scope = storyScope(), knownBy = ['Elena'], unknownTo = ['Seraphine', 'Third'], aspects = ['identity', 'location', 'plan'], evidence }) {
    return createRecord('knowledge_claim', {
        id,
        claim: fact,
        scope,
        knowledgeState: 'known',
        truthStatus: 'unknown',
        sourceEvidence: [evidence],
        confidence: 0.8,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: {
            wkw: {
                fact,
                normalizedFact: fact.toLowerCase(),
                knownBy,
                unknownTo,
                knownByIds: [],
                unknownToIds: [],
                aspects,
                characterStates: {},
                disclosureHistory: [],
            },
            epistemic: {
                kind: evidence.kind,
                establishedTruth: true,
                requiresConfirmation: false,
                evidenceKinds: [evidence.kind],
            },
        },
    }, { now: NOW });
}

function makeEvent(canonical, { id, title, scope = storyScope(), occurredAt = null, extensions = {}, lifecycle = { status: 'active' } }) {
    return createRecord('event', {
        id,
        title,
        description: title,
        occurredAt,
        scope,
        sourceEvidence: [makeEvidence(`m_${id}`, title)],
        confidence: 0.8,
        lifecycle,
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: {
            epistemic: { kind: 'direct_statement', establishedTruth: lifecycle.status === 'active', requiresConfirmation: false, evidenceKinds: ['direct_statement'] },
            ...extensions,
        },
    }, { now: NOW });
}

test('all six views project consistently from canonical records and never mutate canon', async () => {
    const { kernel, canonical, identity, reconciliation, views } = await createServices();
    const alice = identity.createEntity({ name: 'Alice', description: 'A woman and knight', scope: storyScope() }, { now: NOW });
    const bob = identity.createEntity({ name: 'Bob', description: 'A man and merchant', scope: storyScope() }, { now: NOW });
    const gate = identity.createEntity({ name: 'North Gate', entityType: 'Location', scope: storyScope() }, { now: NOW });
    const tavern = identity.createEntity({ name: 'The Tavern', entityType: 'Location', scope: storyScope() }, { now: NOW });
    const fact = makeFact(canonical, { id: 'fact_gate', statement: 'The North Gate is open', evidence: makeEvidence('m_fact', 'The North Gate is open') });
    const event = makeEvent(canonical, { id: 'evt_gate', title: 'Alice opened the gate', occurredAt: '2020-01-01' });
    const relationship = createRecord('relationship', {
        id: 'rel_ab',
        fromId: alice.id,
        toId: bob.id,
        relationshipType: 'ally',
        description: 'Alice and Bob are allies',
        scope: storyScope(),
        sourceEvidence: [makeEvidence('m_rel', 'Alice and Bob are allies')],
        confidence: 0.8,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
    }, { now: NOW });
    const state = createRecord('state', {
        id: 'st_alice',
        subjectId: alice.id,
        stateType: 'mood',
        value: 'calm',
        description: 'Alice is calm',
        scope: storyScope(),
        sourceEvidence: [makeEvidence('m_state', 'Alice is calm')],
        confidence: 0.8,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
    }, { now: NOW });
    const rule = createRecord('rule', {
        id: 'rule_gate',
        name: 'Only the king can open the gate',
        description: 'Only the king can open the gate',
        ruleType: 'world_rule',
        scope: storyScope(),
        sourceEvidence: [makeEvidence('m_rule', 'Only the king can open the gate')],
        confidence: 0.8,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
    }, { now: NOW });
    const recap = createRecord('recap', {
        id: 'recap_1',
        title: 'Recap One',
        summary: 'Alice opened the gate.',
        eventIds: [event.id],
        actorIds: [alice.id],
        sequence: 1,
        scope: storyScope(),
        sourceEvidence: [makeEvidence('m_recap', 'Alice opened the gate.')],
        confidence: 0.8,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
    }, { now: NOW });
    const chapter = createRecord('chapter', {
        id: 'chap_1',
        title: 'Chapter One',
        summary: 'Alice opened the gate.',
        recapIds: [recap.id],
        eventIds: [event.id],
        sequence: 1,
        messageRange: { from: 1, to: 5 },
        scope: storyScope(),
        sourceEvidence: [makeEvidence('m_chap', 'Chapter One')],
        confidence: 0.8,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
    }, { now: NOW });
    const secret = makeSecret(canonical, { id: 'kc_secret', fact: 'The king is a doppelganger', evidence: makeEvidence('m_secret', 'The king is a doppelganger') });
    const pinned = makeFact(canonical, {
        id: 'fact_pinned',
        statement: 'The sky is green',
        protection: { level: 'canon', pinned: true, locked: false },
        evidence: makeEvidence('m_pinned', 'The sky is green'),
    });
    let doc = createCanonicalDocument({ records: [alice, bob, gate, tavern, fact, event, relationship, state, rule, recap, chapter, secret, pinned] }, { now: NOW });
    const before = JSON.stringify(doc);
    const all = views.getAllViews(doc, { storyId: 'story-a' });
    assert.deepEqual(Object.keys(all), [...VIEW_NAMES]);
    assert.equal(all.rolling_recaps.sections.recaps.length, 1);
    assert.equal(all.rolling_recaps.sections.events.some(entry => entry.recordId === event.id), false);
    assert.equal(all.chapter_archives.chapters.length, 1);
    assert.equal(all.dynamic_wiki.sections.entities.length, 4);
    assert.equal(all.dynamic_wiki.sections.facts.some(entry => entry.recordId === fact.id), true);
    assert.equal(all.dynamic_wiki.sections.relationships.length, 1);
    assert.equal(all.dynamic_wiki.sections.rules.length, 1);
    assert.equal(all.character_states.states.length, 1);
    assert.equal(all.secrets.secrets.some(entry => entry.recordId === secret.id), true);
    assert.equal(all.pinned_canon.entries.some(entry => entry.recordId === pinned.id), true);
    assert.equal(JSON.stringify(doc), before);

    const updated = reconciliation.reconcileRecord(doc, {
        recordId: fact.id,
        operation: 'update',
        proposed: { statement: 'The North Gate is closed' },
        evidence: makeEvidence('m_fact2', 'The North Gate is closed', { confidence: 0.95 }),
        actor: 'system',
        now: NOW + 1000,
    });
    doc = updated.doc;
    const wikiAfter = views.getView(doc, 'dynamic_wiki', { storyId: 'story-a' });
    assert.equal(wikiAfter.sections.facts.find(entry => entry.recordId === fact.id).statement, 'The North Gate is closed');
    assert.equal(validateCanonicalDocument(doc).ok, true);
    await kernel.dispose();
});

test('secrets view tracks partial disclosure, public status and character boundaries', async () => {
    const { kernel, canonical, identity, reconciliation, views } = await createServices();
    const elena = identity.createEntity({ name: 'Elena', description: 'A woman and mage', scope: storyScope() }, { now: NOW });
    const seraphine = identity.createEntity({ name: 'Seraphine', description: 'A woman and priestess', scope: storyScope() }, { now: NOW });
    const third = identity.createEntity({ name: 'Third', description: 'A man and merchant', scope: storyScope() }, { now: NOW });
    const secret = makeSecret(canonical, { id: 'kc_secret', fact: 'The king is a doppelganger', evidence: makeEvidence('m_secret', 'The king is a doppelganger') });
    let doc = createCanonicalDocument({ records: [elena, seraphine, third, secret] }, { now: NOW });
    const initial = views.getView(doc, 'secrets', { storyId: 'story-a' });
    assert.equal(initial.secrets[0].status, 'partially_disclosed');
    assert.equal(initial.sections.partiallyDisclosed.length, 1);

    const partial = reconciliation.reconcileDisclosure(doc, {
        secretRecordId: secret.id,
        disclosureType: 'private',
        exposedCharacterIds: [seraphine.id],
        aspects: ['identity'],
        evidence: makeEvidence('m_partial', 'Elena tells Seraphine only who the king really is'),
        actor: 'system',
        now: NOW + 1000,
    });
    doc = partial.doc;
    const seraphineView = views.getView(doc, 'secrets', { storyId: 'story-a', character: seraphine.id });
    assert.equal(seraphineView.secrets.length, 1);
    assert.equal(seraphineView.secrets[0].status, 'partially_disclosed');
    assert.equal(seraphineView.secrets[0].characterKnowledge.partial, true);
    assert.deepEqual(seraphineView.secrets[0].characterKnowledge.knownAspects, ['identity']);
    assert.deepEqual(seraphineView.secrets[0].characterKnowledge.unknownAspects, ['location', 'plan']);
    assert.equal(seraphineView.secrets[0].disclosureHistory.length, 1);
    const thirdView = views.getView(doc, 'secrets', { storyId: 'story-a', character: third.id });
    assert.equal(thirdView.secrets.length, 0);

    const publicReveal = reconciliation.reconcileDisclosure(doc, {
        secretRecordId: secret.id,
        disclosureType: 'public',
        publicReveal: true,
        exposedCharacterIds: [seraphine.id],
        evidence: makeEvidence('m_public', 'The herald announces the king is a doppelganger'),
        actor: 'system',
        now: NOW + 2000,
    });
    doc = publicReveal.doc;
    const publicView = views.getView(doc, 'secrets', { storyId: 'story-a' });
    assert.equal(publicView.secrets[0].status, 'publicly_revealed');
    assert.equal(publicView.sections.publiclyRevealed.length, 1);
    assert.equal(views.getView(doc, 'secrets', { storyId: 'story-a', character: third.id }).secrets.length, 0);
    await kernel.dispose();
});

test('character-specific knowledge filtering prevents objective canon leakage', async () => {
    const { kernel, canonical, identity, views } = await createServices();
    const alice = identity.createEntity({ name: 'Alice', description: 'A woman and knight', scope: storyScope() }, { now: NOW });
    const bob = identity.createEntity({ name: 'Bob', description: 'A man and merchant', scope: storyScope() }, { now: NOW });
    const secret = makeSecret(canonical, {
        id: 'kc_secret',
        fact: 'The king is a doppelganger',
        knownBy: ['Alice'],
        unknownTo: ['Bob'],
        evidence: makeEvidence('m_secret', 'The king is a doppelganger'),
    });
    const fact = makeFact(canonical, { id: 'fact_sky', statement: 'The sky is blue', evidence: makeEvidence('m_fact', 'The sky is blue') });
    const doc = createCanonicalDocument({ records: [alice, bob, secret, fact] }, { now: NOW });
    const bobRecaps = views.getView(doc, 'rolling_recaps', { storyId: 'story-a', character: bob.id });
    assert.equal(bobRecaps.sections.unresolved.some(entry => entry.recordId === secret.id), false);
    const aliceRecaps = views.getView(doc, 'rolling_recaps', { storyId: 'story-a', character: alice.id });
    assert.equal(aliceRecaps.sections.unresolved.some(entry => entry.recordId === secret.id), true);
    const bobStates = views.getView(doc, 'character_states', { storyId: 'story-a', character: bob.id, includeObjectiveCanon: true });
    assert.equal(bobStates.characterKnowledge[0].entries.some(entry => entry.recordId === secret.id), false);
    assert.equal(bobStates.objectiveCanon.some(entry => entry.recordId === fact.id && entry.awareness === 'objective_canon'), true);
    assert.equal(bobStates.characterKnowledge[0].entries.some(entry => entry.recordId === fact.id), false);
    const aliceStates = views.getView(doc, 'character_states', { storyId: 'story-a', character: alice.id });
    assert.equal(aliceStates.characterKnowledge[0].entries.some(entry => entry.recordId === secret.id), true);
    assert.equal(views.getView(doc, 'secrets', { storyId: 'story-a', character: bob.id }).secrets.length, 0);
    assert.equal(views.getView(doc, 'secrets', { storyId: 'story-a', character: alice.id }).secrets.length, 1);
    await kernel.dispose();
});

test('all six views enforce strict cross-story isolation and explicit global sharing', async () => {
    const { kernel, canonical, identity, views } = await createServices();
    const gateA = identity.createEntity({ name: 'North Gate', entityType: 'Location', scope: storyScope('story-a') }, { now: NOW });
    const gateB = identity.createEntity({ name: 'North Gate', entityType: 'Location', scope: storyScope('story-b') }, { now: NOW });
    const factA = makeFact(canonical, { id: 'fact_a', statement: 'Story A gate is open', scope: storyScope('story-a'), evidence: makeEvidence('m_a', 'Story A gate is open') });
    const factB = makeFact(canonical, { id: 'fact_b', statement: 'Story B gate is closed', scope: storyScope('story-b'), evidence: makeEvidence('m_b', 'Story B gate is closed') });
    const eventA = makeEvent(canonical, { id: 'evt_a', title: 'Story A event', scope: storyScope('story-a'), occurredAt: '2020-01-01' });
    const eventB = makeEvent(canonical, { id: 'evt_b', title: 'Story B event', scope: storyScope('story-b'), occurredAt: '2020-01-01' });
    const secretA = makeSecret(canonical, { id: 'kc_a', fact: 'Story A secret', scope: storyScope('story-a'), evidence: makeEvidence('m_sa', 'Story A secret') });
    const secretB = makeSecret(canonical, { id: 'kc_b', fact: 'Story B secret', scope: storyScope('story-b'), evidence: makeEvidence('m_sb', 'Story B secret') });
    const chapterA = createRecord('chapter', {
        id: 'chap_a', title: 'Chapter A', summary: 'A', eventIds: [eventA.id], sequence: 1, scope: storyScope('story-a'),
        sourceEvidence: [makeEvidence('m_ca', 'Chapter A')], confidence: 0.8, lifecycle: { status: 'active' }, protection: { level: 'none', locked: false }, revision: { number: 1 }, metadata: {}, extensions: {},
    }, { now: NOW });
    const chapterB = createRecord('chapter', {
        id: 'chap_b', title: 'Chapter B', summary: 'B', eventIds: [eventB.id], sequence: 1, scope: storyScope('story-b'),
        sourceEvidence: [makeEvidence('m_cb', 'Chapter B')], confidence: 0.8, lifecycle: { status: 'active' }, protection: { level: 'none', locked: false }, revision: { number: 1 }, metadata: {}, extensions: {},
    }, { now: NOW });
    const pinnedA = makeFact(canonical, { id: 'fact_pa', statement: 'Pinned A', scope: storyScope('story-a'), protection: { level: 'canon', pinned: true, locked: false }, evidence: makeEvidence('m_pa', 'Pinned A') });
    const pinnedB = makeFact(canonical, { id: 'fact_pb', statement: 'Pinned B', scope: storyScope('story-b'), protection: { level: 'canon', pinned: true, locked: false }, evidence: makeEvidence('m_pb', 'Pinned B') });
    const globalFact = makeFact(canonical, { id: 'fact_global', statement: 'Shared world rule', scope: globalScope(), evidence: makeEvidence('m_g', 'Shared world rule') });
    const doc = createCanonicalDocument({ records: [gateA, gateB, factA, factB, eventA, eventB, secretA, secretB, chapterA, chapterB, pinnedA, pinnedB, globalFact] }, { now: NOW });
    const viewsA = views.getAllViews(doc, { storyId: 'story-a' });
    const viewsB = views.getAllViews(doc, { storyId: 'story-b' });
    assert.equal(viewsA.dynamic_wiki.sections.entities.some(entry => entry.recordId === gateB.id), false);
    assert.equal(viewsA.dynamic_wiki.sections.facts.some(entry => entry.recordId === factB.id), false);
    assert.equal(viewsA.secrets.secrets.some(entry => entry.recordId === secretB.id), false);
    assert.equal(viewsA.chapter_archives.chapters.some(entry => entry.recordId === chapterB.id), false);
    assert.equal(viewsA.pinned_canon.entries.some(entry => entry.recordId === pinnedB.id), false);
    assert.equal(viewsA.rolling_recaps.sections.events.some(entry => entry.recordId === eventB.id), false);
    assert.equal(viewsB.dynamic_wiki.sections.entities.some(entry => entry.recordId === gateA.id), false);
    assert.equal(viewsB.secrets.secrets.some(entry => entry.recordId === secretA.id), false);
    assert.equal(viewsA.dynamic_wiki.sections.facts.some(entry => entry.recordId === globalFact.id), false);
    const viewsAGlobal = views.getView(doc, 'dynamic_wiki', { storyId: 'story-a', includeGlobal: true });
    assert.equal(viewsAGlobal.sections.facts.some(entry => entry.recordId === globalFact.id), true);
    const missingStory = views.getView(doc, 'dynamic_wiki', {});
    assert.equal(missingStory.entries.length, 0);
    assert.equal(missingStory.warnings.length, 1);
    await kernel.dispose();
});

test('pinned canon view reflects protection precedence and preserved conflicts', async () => {
    const { kernel, canonical, reconciliation, views } = await createServices();
    const pinned = makeFact(canonical, {
        id: 'fact_pinned',
        statement: 'The sky is green',
        protection: { level: 'canon', pinned: true, locked: false },
        evidence: makeEvidence('m1', 'The sky is green'),
    });
    const locked = makeFact(canonical, {
        id: 'fact_locked',
        statement: 'The wall is stone',
        protection: { level: 'manual', manual: true, pinned: true, locked: false },
        extensions: { reconciliation: { fieldLocks: { statement: { locked: true, lockedBy: 'user' } } } },
        evidence: makeEvidence('m2', 'The wall is stone'),
    });
    let doc = createCanonicalDocument({ records: [pinned, locked] }, { now: NOW });
    const conflict = reconciliation.reconcileRecord(doc, {
        recordId: pinned.id,
        operation: 'update',
        proposed: { statement: 'The sky is blue' },
        evidence: makeEvidence('m3', 'The sky is blue', { confidence: 0.99 }),
        actor: 'system',
        now: NOW + 1000,
    });
    doc = conflict.doc;
    const view = views.getView(doc, 'pinned_canon', { storyId: 'story-a' });
    const pinnedEntry = view.entries.find(entry => entry.recordId === pinned.id);
    assert.ok(pinnedEntry);
    assert.equal(pinnedEntry.text, 'The sky is green');
    assert.equal(pinnedEntry.precedence.includes('pinned_protection'), true);
    assert.equal(pinnedEntry.conflicts.length, 1);
    assert.equal(pinnedEntry.proposedChanges[0].proposedValue, 'The sky is blue');
    const lockedEntry = view.entries.find(entry => entry.recordId === locked.id);
    assert.deepEqual(lockedEntry.precedence, ['user_field_lock', 'manual_protection', 'pinned_protection']);
    assert.equal(view.conflicts.length, 1);
    await kernel.dispose();
});

test('chapter archives preserve chronology, merged metadata, historical versions and unassigned events', async () => {
    const { kernel, canonical, views } = await createServices();
    const e1 = makeEvent(canonical, { id: 'evt_1', title: 'First event', occurredAt: '2020-01-01' });
    const e2 = makeEvent(canonical, { id: 'evt_2', title: 'Second event', occurredAt: '2020-02-01' });
    const e3 = makeEvent(canonical, { id: 'evt_3', title: 'Undated event' });
    const e4 = makeEvent(canonical, { id: 'evt_4', title: 'Unassigned event', occurredAt: '2020-03-01' });
    const chapter1 = createRecord('chapter', {
        id: 'chap_1',
        title: 'Chapter One',
        summary: 'First two events',
        eventIds: [e2.id, e1.id],
        sequence: 1,
        messageRange: { from: 1, to: 10 },
        scope: storyScope(),
        sourceEvidence: [makeEvidence('m_c1', 'Chapter One')],
        confidence: 0.8,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: { chapter: { mergedFrom: ['old_chapter_1', 'old_chapter_2'] } },
    }, { now: NOW });
    const chapter2 = createRecord('chapter', {
        id: 'chap_2',
        title: 'Chapter Two',
        summary: 'Undated event',
        eventIds: [e3.id],
        sequence: 2,
        scope: storyScope(),
        sourceEvidence: [makeEvidence('m_c2', 'Chapter Two')],
        confidence: 0.8,
        lifecycle: { status: 'superseded' },
        protection: { level: 'none', locked: false },
        revision: { number: 2 },
        metadata: {},
        extensions: {},
    }, { now: NOW });
    const doc = createCanonicalDocument({ records: [e1, e2, e3, e4, chapter1, chapter2] }, { now: NOW });
    const view = views.getView(doc, 'chapter_archives', { storyId: 'story-a' });
    assert.equal(view.chapters.length, 2);
    const first = view.chapters.find(chapter => chapter.recordId === chapter1.id);
    assert.deepEqual(first.events.map(event => event.recordId), [e1.id, e2.id]);
    assert.equal(first.events[0].temporal.eventTime.value, '2020-01-01');
    assert.equal(first.coverage.complete, true);
    assert.deepEqual(first.mergedFrom, ['old_chapter_1', 'old_chapter_2']);
    const second = view.chapters.find(chapter => chapter.recordId === chapter2.id);
    assert.equal(second.historical, true);
    assert.equal(second.events[0].temporal.eventTime.status, 'unknown');
    assert.equal(view.unassignedEvents.some(event => event.recordId === e4.id), true);
    await kernel.dispose();
});

test('rolling recaps avoid duplicate information and preserve chronology', async () => {
    const { kernel, canonical, views } = await createServices();
    const e1 = makeEvent(canonical, { id: 'evt_1', title: 'Alice opened the gate', occurredAt: '2020-01-01' });
    const e2 = makeEvent(canonical, { id: 'evt_2', title: 'Bob arrived', occurredAt: '2020-01-02' });
    const recap1 = createRecord('recap', {
        id: 'recap_1', title: 'Recap One', summary: 'Alice opened the gate.', eventIds: [e1.id], sequence: 1, scope: storyScope(),
        sourceEvidence: [makeEvidence('m_r1', 'Alice opened the gate.')], confidence: 0.8, lifecycle: { status: 'active' }, protection: { level: 'none', locked: false }, revision: { number: 1 }, metadata: {}, extensions: {},
    }, { now: NOW });
    const recap2 = createRecord('recap', {
        id: 'recap_2', title: 'Recap Two', summary: 'Alice opened the gate.', eventIds: [], sequence: 2, scope: storyScope(),
        sourceEvidence: [makeEvidence('m_r2', 'Alice opened the gate.')], confidence: 0.8, lifecycle: { status: 'active' }, protection: { level: 'none', locked: false }, revision: { number: 1 }, metadata: {}, extensions: {},
    }, { now: NOW });
    const doc = createCanonicalDocument({ records: [e1, e2, recap1, recap2] }, { now: NOW });
    const view = views.getView(doc, 'rolling_recaps', { storyId: 'story-a' });
    assert.equal(view.sections.recaps.length, 1);
    assert.equal(view.sections.recaps[0].text, 'Alice opened the gate.');
    assert.equal(view.sections.events.some(entry => entry.recordId === e1.id), false);
    assert.equal(view.sections.events.some(entry => entry.recordId === e2.id), true);
    assert.equal(view.sections.events.some(entry => entry.text === 'Alice opened the gate'), false);
    await kernel.dispose();
});

test('corrections, superseded, archived and disproved records are reflected correctly', async () => {
    const { kernel, canonical, reconciliation, views } = await createServices();
    const active = makeFact(canonical, { id: 'fact_active', statement: 'The gate is open', evidence: makeEvidence('m1', 'The gate is open') });
    const superseded = makeFact(canonical, { id: 'fact_superseded', statement: 'Old gate fact', lifecycle: { status: 'superseded' }, evidence: makeEvidence('m2', 'Old gate fact') });
    const archived = makeFact(canonical, { id: 'fact_archived', statement: 'Deleted gate fact', lifecycle: { status: 'archived' }, evidence: makeEvidence('m3', 'Deleted gate fact') });
    const disproved = makeFact(canonical, { id: 'fact_disproved', statement: 'False gate fact', lifecycle: { status: 'disproved' }, evidence: makeEvidence('m4', 'False gate fact') });
    let doc = createCanonicalDocument({ records: [active, superseded, archived, disproved] }, { now: NOW });
    const all = views.getView(doc, 'dynamic_wiki', { storyId: 'story-a' });
    assert.equal(all.sections.facts.length, 4);
    assert.equal(all.sections.facts.find(entry => entry.recordId === superseded.id).historical, true);
    assert.equal(all.sections.facts.find(entry => entry.recordId === archived.id).lifecycle, 'archived');
    assert.equal(all.sections.facts.find(entry => entry.recordId === disproved.id).lifecycle, 'disproved');
    const activeOnly = views.getView(doc, 'dynamic_wiki', { storyId: 'story-a', includeHistorical: false });
    assert.deepEqual(activeOnly.sections.facts.map(entry => entry.recordId), [active.id]);
    const corrected = reconciliation.reconcileRecord(doc, {
        recordId: active.id,
        operation: 'correction',
        proposed: { statement: 'The gate is closed' },
        evidence: makeEvidence('m5', 'The gate is closed', { confidence: 0.9 }),
        actor: 'system',
        now: NOW + 1000,
    });
    doc = corrected.doc;
    const after = views.getView(doc, 'dynamic_wiki', { storyId: 'story-a' });
    assert.equal(after.sections.facts.find(entry => entry.recordId === active.id).statement, 'The gate is closed');
    assert.equal(getRecordById(doc, active.id).extensions.reconciliation.decisions.length, 1);
    await kernel.dispose();
});

test('projection updates recover safely after an interrupted update', async () => {
    const { kernel, canonical, reconciliation, views } = await createServices();
    const fact = makeFact(canonical, { id: 'fact_recover', statement: 'The gate is open', evidence: makeEvidence('m1', 'The gate is open') });
    const doc1 = createCanonicalDocument({ records: [fact] }, { now: NOW });
    const initial = views.getView(doc1, 'dynamic_wiki', { storyId: 'story-a' });
    assert.equal(initial.sections.facts[0].statement, 'The gate is open');
    assert.equal(views.getProjectionStatus('story-a').status, 'ready');
    assert.equal(views.getProjectionStatus('story-a').cachedViews.some(key => key.startsWith('dynamic_wiki|')), true);

    const updated = reconciliation.reconcileRecord(doc1, {
        recordId: fact.id,
        operation: 'update',
        proposed: { statement: 'The gate is closed' },
        evidence: makeEvidence('m2', 'The gate is closed', { confidence: 0.95 }),
        actor: 'system',
        now: NOW + 1000,
    });
    const doc2 = updated.doc;
    const failed = views.updateViews(doc2, {
        storyId: 'story-a',
        changedRecordIds: [fact.id],
        failView: 'dynamic_wiki',
        now: NOW + 2000,
    });
    assert.equal(failed.ok, false);
    assert.equal(failed.previousCachePreserved, true);
    assert.match(failed.error, /Simulated projection failure/);
    assert.equal(views.getProjectionStatus('story-a').status, 'failed');
    assert.equal(views.getProjectionStatus('story-a').cachedViews.some(key => key.startsWith('dynamic_wiki|')), true);

    const recovered = views.recoverViews(doc2, { storyId: 'story-a', now: NOW + 3000 });
    assert.equal(recovered.ok, true);
    assert.equal(recovered.rebuilt, VIEW_NAMES.length);
    assert.equal(recovered.views.dynamic_wiki.sections.facts[0].statement, 'The gate is closed');
    assert.equal(views.getProjectionStatus('story-a').status, 'ready');
    assert.equal(views.getView(doc2, 'dynamic_wiki', { storyId: 'story-a' }).sections.facts[0].statement, 'The gate is closed');

    const updatedAgain = reconciliation.reconcileRecord(doc2, {
        recordId: fact.id,
        operation: 'correction',
        proposed: { statement: 'The gate is locked' },
        evidence: makeEvidence('m3', 'The gate is locked', { confidence: 0.99 }),
        actor: 'system',
        now: NOW + 4000,
    });
    const doc3 = updatedAgain.doc;
    const incremental = views.updateViews(doc3, {
        storyId: 'story-a',
        changedRecordIds: [fact.id],
        now: NOW + 5000,
    });
    assert.equal(incremental.ok, true);
    assert.equal(incremental.updatedViews.includes('dynamic_wiki'), true);
    assert.equal(views.getView(doc3, 'dynamic_wiki', { storyId: 'story-a' }).sections.facts[0].statement, 'The gate is locked');
    await kernel.dispose();
});

test('views module registers its service and caches incrementally by dependency', async () => {
    const { kernel, identity, views } = await createServices();
    assert.equal(views instanceof ViewProjectionEngine, true);
    assert.equal(typeof views.getView, 'function');
    assert.equal(typeof views.getAllViews, 'function');
    assert.equal(typeof views.updateViews, 'function');
    assert.equal(typeof views.recoverViews, 'function');
    assert.throws(() => views.getView(createCanonicalDocument({ records: [] }, { now: NOW }), 'unknown_view', { storyId: 'story-a' }), error => error.code === ErrorCodes.VALIDATION_ERROR);
    const alice = identity.createEntity({ name: 'Alice', description: 'A woman and knight', scope: storyScope() }, { now: NOW });
    const doc1 = createCanonicalDocument({ records: [alice] }, { now: NOW });
    views.getView(doc1, 'dynamic_wiki', { storyId: 'story-a' });
    views.getView(doc1, 'rolling_recaps', { storyId: 'story-a' });
    assert.equal(views.getProjectionStatus('story-a').cachedViews.length, 2);
    const updatedAlice = { ...alice, description: 'A woman and captain', revision: { ...alice.revision, number: 2 } };
    const doc2 = createCanonicalDocument({ records: [updatedAlice] }, { now: NOW });
    const update = views.updateViews(doc2, { storyId: 'story-a', changedRecordIds: [alice.id], now: NOW + 1000 });
    assert.equal(update.ok, true);
    assert.equal(update.updatedViews.includes('dynamic_wiki'), true);
    assert.equal(update.updatedViews.includes('character_states'), true);
    assert.equal(update.updatedViews.includes('rolling_recaps'), false);
    assert.equal(views.getProjectionStatus('story-a').cachedViews.some(key => key.startsWith('rolling_recaps|')), true);
    await kernel.dispose();
});
