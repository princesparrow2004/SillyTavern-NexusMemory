import test from 'node:test';
import assert from 'node:assert/strict';
import { NexusKernel } from '../core/kernel.js';
import { createLogger } from '../core/logger.js';
import {
    createCanonicalDocument,
    createCanonicalModelModule,
    createRecord,
    getRecordById,
    validateCanonicalDocument,
} from '../domain/canonical/index.js';
import { createEntityIdentityModule } from '../domain/identity/index.js';
import { createIngestionModule } from '../ingestion/index.js';
import { buildEvidence } from '../ingestion/evidence.js';
import { createWkwModule } from '../wkw/index.js';
import {
    createEpistemicModule,
    EpistemicEngine,
    EPISTEMIC_DIMENSIONS,
    ACQUISITION_METHODS,
    DISCLOSURE_TYPES,
} from '../epistemic/index.js';

const NOW = Date.UTC(2026, 0, 1, 0, 0, 0);
const silentLogger = () => createLogger({ name: 'epistemic-test', level: 'silent' });

async function createServices() {
    const kernel = new NexusKernel({ logger: silentLogger() });
    kernel.register(createCanonicalModelModule());
    kernel.register(createEntityIdentityModule());
    kernel.register(createIngestionModule());
    kernel.register(createWkwModule());
    kernel.register(createEpistemicModule());
    await kernel.boot();
    return {
        kernel,
        canonical: kernel.getService('domain.canonical'),
        identity: kernel.getService('domain.identity'),
        wkw: kernel.getService('wkw.service'),
        epistemic: kernel.getService('epistemic.service'),
    };
}

function makeEvidence(messageId, excerpt, kind = 'direct_statement', speaker = 'Narrator') {
    return buildEvidence({
        kind,
        messageId,
        messageIndex: 0,
        chatId: 'epistemic-chat',
        speaker,
        timestamp: null,
        excerpt,
        confidence: kind === 'user_confirmed_canon' ? 1 : 0.8,
        messageRevision: 1,
        contentHash: '',
        swipeId: null,
        isUser: false,
        isSystem: false,
    });
}

function makeSecretRecord(canonical, { id = 'kc_secret', fact = 'The king is a doppelganger', knownBy = ['Elena'], unknownTo = ['Seraphine', 'Third'], aspects = ['identity', 'location', 'plan'], evidence } = {}) {
    return createRecord('knowledge_claim', {
        id,
        claim: fact,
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
                kind: 'direct_statement',
                establishedTruth: true,
                requiresConfirmation: false,
                evidenceKinds: ['direct_statement'],
            },
        },
    }, { now: NOW });
}

test('epistemic dimensions and acquisition methods are explicit', () => {
    assert.deepEqual([...EPISTEMIC_DIMENSIONS], [
        'objective_truth',
        'evidence',
        'knowledge',
        'belief',
        'suspicion',
        'ignorance',
        'misunderstanding',
        'concealment',
    ]);
    assert.equal(ACQUISITION_METHODS.includes('direct_observation'), true);
    assert.equal(ACQUISITION_METHODS.includes('conversation'), true);
    assert.equal(ACQUISITION_METHODS.includes('overhearing'), true);
    assert.equal(ACQUISITION_METHODS.includes('inference'), true);
    assert.equal(ACQUISITION_METHODS.includes('investigation'), true);
    assert.deepEqual([...DISCLOSURE_TYPES], ['private', 'group', 'witnessed', 'public']);
});

test('Test A — identity and name separation: Elena learns Kael, Seraphine does not', async () => {
    const { kernel, identity, epistemic } = await createServices();
    const kael = identity.createEntity({ name: 'Kael', description: 'A young man and knight' }, { now: NOW });
    const elena = identity.createEntity({ name: 'Elena', description: 'A woman and mage' }, { now: NOW });
    const seraphine = identity.createEntity({ name: 'Seraphine', description: 'A woman and priestess' }, { now: NOW });
    let doc = createCanonicalDocument({ records: [kael, elena, seraphine] }, { now: NOW });
    const evidence = makeEvidence('m_name', 'Elena learns his name is Kael', 'direct_statement', 'Elena');
    doc = epistemic.recordNameKnowledge(doc, { characterId: elena.id, entityId: kael.id, name: 'Kael', evidence, now: NOW }).doc;
    assert.equal(validateCanonicalDocument(doc).ok, true);
    const elenaRef = epistemic.getCharacterReference(doc, elena.id, kael.id, { fallback: 'the boy' });
    assert.equal(elenaRef.text, 'Kael');
    assert.equal(elenaRef.knownName, true);
    const seraphineRef = epistemic.getCharacterReference(doc, seraphine.id, kael.id, { fallback: 'the boy' });
    assert.equal(seraphineRef.text, 'the boy');
    assert.equal(seraphineRef.knownName, false);
    assert.equal(epistemic.getCharacterNameForEntity(doc, seraphine.id, kael.id), null);
    assert.equal(identity.getKnownNamesForCharacter(doc, seraphine.id).length, 0);
    const learned = epistemic.recordNameKnowledge(doc, {
        characterId: seraphine.id,
        entityId: kael.id,
        name: 'Kael',
        evidence: makeEvidence('m_name2', 'Seraphine learns his name is Kael', 'direct_statement', 'Seraphine'),
        now: NOW + 1000,
    });
    assert.equal(epistemic.getCharacterReference(learned.doc, seraphine.id, kael.id, { fallback: 'the boy' }).text, 'Kael');
    await kernel.dispose();
});

test('Test B — secret disclosure updates only demonstrably exposed characters', async () => {
    const { kernel, identity, wkw, epistemic } = await createServices();
    const elena = identity.createEntity({ name: 'Elena', description: 'A woman and mage' }, { now: NOW });
    const seraphine = identity.createEntity({ name: 'Seraphine', description: 'A woman and priestess' }, { now: NOW });
    const third = identity.createEntity({ name: 'Third', description: 'A man and merchant' }, { now: NOW });
    let doc = createCanonicalDocument({ records: [elena, seraphine, third] }, { now: NOW });
    const extracted = await wkw.extractManual(doc, {
        chatId: 'epistemic-chat',
        messages: [{ id: 'm_secret', name: 'Elena', is_user: false, mes: 'Elena knows the king is a doppelganger.' }],
        now: NOW,
        settings: { batchSize: 1, maxCyclesPerRun: 1, maxMessagesPerRun: 1, maxRetries: 0 },
    });
    doc = extracted.doc;
    const secret = wkw.getWkwRecords(doc)[0];
    assert.ok(secret);
    assert.equal(epistemic.getCharacterKnowledge(secret, elena.id, doc).knows, true);
    assert.equal(epistemic.getCharacterKnowledge(secret, seraphine.id, doc).knows, false);

    const presenceOnly = epistemic.applyDisclosure(doc, {
        secretRecordId: secret.id,
        disclosureType: 'private',
        presentCharacterIds: [third.id],
        exposedCharacterIds: [],
        evidence: makeEvidence('m_present', 'Third is in the room but does not hear the secret', 'direct_statement', 'Narrator'),
        context: { description: 'Third is present but not exposed' },
        now: NOW + 500,
    });
    doc = presenceOnly.doc;
    assert.equal(epistemic.getCharacterKnowledge(getRecordById(doc, secret.id), third.id, doc).knows, false);

    const disclosure = epistemic.applyDisclosure(doc, {
        secretRecordId: secret.id,
        disclosureType: 'private',
        exposedCharacterIds: [seraphine.id],
        presentCharacterIds: [elena.id, seraphine.id],
        evidence: makeEvidence('m_disclose', 'Elena tells Seraphine the king is a doppelganger', 'direct_statement', 'Elena'),
        context: { description: 'Elena reveals the secret to Seraphine' },
        now: NOW + 1000,
    });
    doc = disclosure.doc;
    assert.equal(validateCanonicalDocument(doc).ok, true);
    const secretAfter = getRecordById(doc, secret.id);
    assert.equal(epistemic.getCharacterKnowledge(secretAfter, seraphine.id, doc).knows, true);
    assert.equal(epistemic.getCharacterKnowledge(secretAfter, seraphine.id, doc).doesNotKnow, false);
    assert.equal(epistemic.getCharacterKnowledge(secretAfter, elena.id, doc).knows, true);
    assert.equal(epistemic.getCharacterKnowledge(secretAfter, third.id, doc).knows, false);
    assert.equal(epistemic.getCharacterKnowledge(secretAfter, third.id, doc).doesNotKnow, true);
    const events = epistemic.getDisclosureEvents(doc, secret.id);
    assert.equal(events.length, 2);
    const revealEvent = events.find(event => event.id === disclosure.disclosureEventId);
    assert.ok(revealEvent);
    assert.equal(revealEvent.type, 'event');
    assert.equal(revealEvent.participants.includes(seraphine.id), true);
    assert.equal(revealEvent.participants.includes(elena.id), true);
    assert.equal(revealEvent.extensions.disclosure.exposedCharacterIds.includes(seraphine.id), true);
    assert.equal(revealEvent.sourceEvidence[0].messageId, 'm_disclose');
    const history = epistemic.getDisclosureHistory(doc, secret.id);
    assert.equal(history.length, 2);
    assert.equal(history.some(entry => entry.eventId === disclosure.disclosureEventId), true);
    await kernel.dispose();
});

test('Test C — public revelation changes public status without granting personal awareness', async () => {
    const { kernel, identity, canonical, epistemic } = await createServices();
    const elena = identity.createEntity({ name: 'Elena', description: 'A woman and mage' }, { now: NOW });
    const seraphine = identity.createEntity({ name: 'Seraphine', description: 'A woman and priestess' }, { now: NOW });
    const third = identity.createEntity({ name: 'Third', description: 'A man and merchant' }, { now: NOW });
    const secret = makeSecretRecord(canonical, { evidence: makeEvidence('m_secret', 'Elena knows the king is a doppelganger', 'direct_statement', 'Elena') });
    let doc = createCanonicalDocument({ records: [elena, seraphine, third, secret] }, { now: NOW });
    const disclosure = epistemic.applyDisclosure(doc, {
        secretRecordId: secret.id,
        disclosureType: 'public',
        publicReveal: true,
        exposedCharacterIds: [seraphine.id],
        evidence: makeEvidence('m_public', 'The herald announces the king is a doppelganger', 'direct_statement', 'Herald'),
        context: { description: 'Public announcement in the square' },
        now: NOW + 1000,
    });
    doc = disclosure.doc;
    const secretAfter = getRecordById(doc, secret.id);
    const publicStatus = epistemic.getPublicStatus(secretAfter);
    assert.equal(publicStatus.publicStatus, 'public');
    assert.equal(publicStatus.publiclyKnown, true);
    assert.equal(epistemic.getCharacterKnowledge(secretAfter, seraphine.id, doc).knows, true);
    assert.equal(epistemic.getCharacterKnowledge(secretAfter, elena.id, doc).knows, true);
    const thirdState = epistemic.getCharacterKnowledge(secretAfter, third.id, doc);
    assert.equal(thirdState.knows, false);
    assert.equal(thirdState.doesNotKnow, true);
    assert.equal(thirdState.publiclyKnown, true);
    assert.equal(validateCanonicalDocument(doc).ok, true);
    await kernel.dispose();
});

test('Test D — partial disclosure preserves known and unknown aspects in retrieval', async () => {
    const { kernel, identity, canonical, epistemic } = await createServices();
    const elena = identity.createEntity({ name: 'Elena', description: 'A woman and mage' }, { now: NOW });
    const seraphine = identity.createEntity({ name: 'Seraphine', description: 'A woman and priestess' }, { now: NOW });
    const secret = makeSecretRecord(canonical, {
        aspects: ['identity', 'location', 'plan'],
        evidence: makeEvidence('m_secret', 'Elena knows the king is a doppelganger', 'direct_statement', 'Elena'),
    });
    let doc = createCanonicalDocument({ records: [elena, seraphine, secret] }, { now: NOW });
    const disclosure = epistemic.applyDisclosure(doc, {
        secretRecordId: secret.id,
        disclosureType: 'private',
        exposedCharacterIds: [seraphine.id],
        aspects: ['identity'],
        evidence: makeEvidence('m_partial', 'Elena tells Seraphine only who the king really is', 'direct_statement', 'Elena'),
        context: { description: 'Partial revelation of identity only' },
        now: NOW + 1000,
    });
    doc = disclosure.doc;
    const secretAfter = getRecordById(doc, secret.id);
    const state = epistemic.getCharacterKnowledge(secretAfter, seraphine.id, doc);
    assert.equal(state.knows, true);
    assert.equal(state.partial, true);
    assert.deepEqual(state.knownAspects, ['identity']);
    assert.deepEqual(state.unknownAspects, ['location', 'plan']);
    const view = epistemic.getCharacterKnowledgeView(doc, seraphine.id);
    const entry = view.find(item => item.recordId === secret.id);
    assert.ok(entry);
    assert.equal(entry.partial, true);
    assert.deepEqual(entry.knownAspects, ['identity']);
    assert.deepEqual(entry.unknownAspects, ['location', 'plan']);
    assert.equal(entry.text.includes('identity'), true);
    assert.equal(entry.text.includes('location'), false);
    assert.equal(entry.text.includes('plan'), false);
    const redacted = epistemic.redactTextForCharacter(doc, seraphine.id, 'The plan is hidden at the location');
    assert.equal(redacted.includes('plan'), false);
    assert.equal(redacted.includes('location'), false);
    assert.equal(redacted.includes('[redacted]'), true);
    await kernel.dispose();
});

test('Test E — concealment is tracked separately from ignorance', async () => {
    const { kernel, identity, canonical, epistemic } = await createServices();
    const elena = identity.createEntity({ name: 'Elena', description: 'A woman and mage' }, { now: NOW });
    const seraphine = identity.createEntity({ name: 'Seraphine', description: 'A woman and priestess' }, { now: NOW });
    const secret = makeSecretRecord(canonical, {
        knownBy: ['Elena'],
        unknownTo: ['Seraphine'],
        evidence: makeEvidence('m_secret', 'Elena knows the king is a doppelganger', 'direct_statement', 'Elena'),
    });
    let doc = createCanonicalDocument({ records: [elena, seraphine, secret] }, { now: NOW });
    const concealed = epistemic.recordConcealment(doc, {
        secretRecordId: secret.id,
        character: elena.id,
        reason: 'protect the kingdom',
        evidence: makeEvidence('m_conceal', 'Elena deliberately hides her knowledge of the king', 'direct_statement', 'Narrator'),
        context: { scene: 'court' },
        now: NOW + 1000,
    });
    doc = concealed.doc;
    const secretAfter = getRecordById(doc, secret.id);
    const elenaState = epistemic.getCharacterKnowledge(secretAfter, elena.id, doc);
    assert.equal(elenaState.knows, true);
    assert.equal(elenaState.conceals, true);
    assert.equal(elenaState.doesNotKnow, false);
    assert.equal(elenaState.concealment.reason, 'protect the kingdom');
    const seraphineState = epistemic.getCharacterKnowledge(secretAfter, seraphine.id, doc);
    assert.equal(seraphineState.knows, false);
    assert.equal(seraphineState.conceals, false);
    assert.equal(seraphineState.doesNotKnow, true);
    assert.equal(validateCanonicalDocument(doc).ok, true);
    await kernel.dispose();
});

test('misinformation, correction, retraction and later discovery preserve history', async () => {
    const { kernel, identity, canonical, epistemic } = await createServices();
    const elena = identity.createEntity({ name: 'Elena', description: 'A woman and mage' }, { now: NOW });
    const third = identity.createEntity({ name: 'Third', description: 'A man and merchant' }, { now: NOW });
    const secret = makeSecretRecord(canonical, {
        knownBy: ['Elena'],
        unknownTo: ['Third'],
        evidence: makeEvidence('m_secret', 'Elena knows the king is a doppelganger', 'direct_statement', 'Elena'),
    });
    let doc = createCanonicalDocument({ records: [elena, third, secret] }, { now: NOW });
    const misinformed = epistemic.recordMisinformation(doc, {
        secretRecordId: secret.id,
        character: third.id,
        falseBelief: 'The king is dead',
        evidence: makeEvidence('m_mis', 'A guard tells Third the king is dead', 'direct_statement', 'Guard'),
        context: { source: 'guard' },
        now: NOW + 1000,
    });
    doc = misinformed.doc;
    let state = epistemic.getCharacterKnowledge(getRecordById(doc, secret.id), third.id, doc);
    assert.equal(state.knows, false);
    assert.equal(state.believes, true);
    assert.equal(state.misunderstands, true);
    assert.equal(state.doesNotKnow, true);
    assert.equal(state.falseBeliefs.length, 1);
    assert.equal(state.falseBeliefs[0].belief, 'The king is dead');

    const corrected = epistemic.recordCorrection(doc, {
        secretRecordId: secret.id,
        character: third.id,
        correction: 'The king is alive',
        evidence: makeEvidence('m_corr', 'Third learns the king is alive', 'direct_statement', 'Third'),
        now: NOW + 2000,
    });
    doc = corrected.doc;
    state = epistemic.getCharacterKnowledge(getRecordById(doc, secret.id), third.id, doc);
    assert.equal(state.knows, true);
    assert.equal(state.believes, false);
    assert.equal(state.misunderstands, false);
    assert.equal(state.falseBeliefs.length, 0);
    assert.equal(state.history.length >= 2, true);

    const retracted = epistemic.recordRetraction(doc, {
        secretRecordId: secret.id,
        character: third.id,
        reason: 'witness recanted',
        evidence: makeEvidence('m_retract', 'The witness recants the claim', 'direct_statement', 'Witness'),
        now: NOW + 3000,
    });
    doc = retracted.doc;
    state = epistemic.getCharacterKnowledge(getRecordById(doc, secret.id), third.id, doc);
    assert.equal(state.knows, false);
    assert.equal(state.doesNotKnow, true);
    assert.equal(state.history.length >= 3, true);

    const discovered = epistemic.recordLaterDiscovery(doc, {
        secretRecordId: secret.id,
        character: third.id,
        acquisitionMethod: 'investigation',
        evidence: makeEvidence('m_later', 'Third investigates and discovers the truth', 'direct_statement', 'Third'),
        now: NOW + 4000,
    });
    doc = discovered.doc;
    state = epistemic.getCharacterKnowledge(getRecordById(doc, secret.id), third.id, doc);
    assert.equal(state.knows, true);
    assert.equal(state.acquisition.method, 'investigation');
    assert.equal(state.history.length >= 4, true);
    assert.equal(getRecordById(doc, secret.id).sourceEvidence.length >= 4, true);
    assert.equal(validateCanonicalDocument(doc).ok, true);
    await kernel.dispose();
});

test('retrieval and leakage prevention separate objective canon from character awareness', async () => {
    const { kernel, identity, canonical, epistemic } = await createServices();
    const elena = identity.createEntity({ name: 'Elena', description: 'A woman and mage' }, { now: NOW });
    const seraphine = identity.createEntity({ name: 'Seraphine', description: 'A woman and priestess' }, { now: NOW });
    const secret = makeSecretRecord(canonical, {
        knownBy: ['Elena'],
        unknownTo: ['Seraphine'],
        evidence: makeEvidence('m_secret', 'Elena knows the king is a doppelganger', 'direct_statement', 'Elena'),
    });
    const fact = createRecord('fact', {
        id: 'fact_sky',
        statement: 'The sky is blue',
        sourceEvidence: [makeEvidence('m_fact', 'The sky is blue', 'direct_statement', 'Narrator')],
        confidence: 0.8,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: {
            epistemic: {
                kind: 'direct_statement',
                establishedTruth: true,
                requiresConfirmation: false,
                evidenceKinds: ['direct_statement'],
            },
        },
    }, { now: NOW });
    const doc = createCanonicalDocument({ records: [elena, seraphine, secret, fact] }, { now: NOW });
    assert.equal(epistemic.getCharacterKnowledgeView(doc, seraphine.id).some(entry => entry.recordId === secret.id), false);
    assert.equal(epistemic.getCharacterKnowledgeView(doc, elena.id).some(entry => entry.recordId === secret.id), true);
    const objective = epistemic.buildObjectiveCanonView(doc);
    assert.equal(objective.some(entry => entry.recordId === fact.id && entry.awareness === 'objective_canon' && entry.characterKnowledge === false), true);
    assert.equal(objective.some(entry => entry.recordId === secret.id), false);
    const context = epistemic.buildCharacterContext(doc, seraphine.id, { includeObjectiveCanon: true });
    assert.equal(context.characterKnowledge.length, 0);
    assert.equal(context.objectiveCanon.some(entry => entry.recordId === fact.id), true);
    assert.equal(context.text.includes('Objective canon (not character awareness)'), true);
    assert.equal(context.text.includes('The sky is blue'), true);
    assert.equal(context.text.includes('The king is a doppelganger'), false);
    const prompt = epistemic.buildPromptContextForCharacter(doc, seraphine.id);
    assert.equal(prompt.includes('The king is a doppelganger'), false);
    const redacted = epistemic.redactTextForCharacter(doc, seraphine.id, 'The king is a doppelganger and the sky is blue');
    assert.equal(redacted.includes('The king is a doppelganger'), false);
    assert.equal(redacted.includes('[redacted]'), true);
    const recap = epistemic.filterRecapForCharacter(doc, { summary: 'The king is a doppelganger. The sky is blue.' }, seraphine.id);
    assert.equal(recap.summary.includes('The king is a doppelganger'), false);
    assert.equal(recap.summary.includes('[redacted]'), true);
    const filtered = epistemic.filterRecordsForCharacter(doc, seraphine.id, doc.records, { includeObjectiveCanon: true });
    assert.equal(filtered.some(record => record.id === secret.id), false);
    assert.equal(filtered.some(record => record.id === fact.id && record.awareness === 'objective_canon'), true);
    const globalCanon = epistemic.buildGlobalCanonView(doc);
    assert.equal(globalCanon.some(entry => entry.recordId === fact.id), true);
    assert.equal(globalCanon.some(entry => entry.recordId === secret.id), false);
    await kernel.dispose();
});

test('disclosure operations are idempotent and safe to retry', async () => {
    const { kernel, identity, canonical, epistemic } = await createServices();
    const elena = identity.createEntity({ name: 'Elena', description: 'A woman and mage' }, { now: NOW });
    const seraphine = identity.createEntity({ name: 'Seraphine', description: 'A woman and priestess' }, { now: NOW });
    const secret = makeSecretRecord(canonical, {
        knownBy: ['Elena'],
        unknownTo: ['Seraphine'],
        evidence: makeEvidence('m_secret', 'Elena knows the king is a doppelganger', 'direct_statement', 'Elena'),
    });
    const doc = createCanonicalDocument({ records: [elena, seraphine, secret] }, { now: NOW });
    const params = {
        secretRecordId: secret.id,
        disclosureType: 'private',
        exposedCharacterIds: [seraphine.id],
        evidence: makeEvidence('m_disclose', 'Elena tells Seraphine the king is a doppelganger', 'direct_statement', 'Elena'),
        context: { description: 'Elena reveals the secret to Seraphine' },
        now: NOW + 1000,
    };
    const first = epistemic.applyDisclosure(doc, params);
    const second = epistemic.applyDisclosure(first.doc, params);
    assert.equal(epistemic.getDisclosureEvents(second.doc, secret.id).length, 1);
    assert.equal(epistemic.getDisclosureHistory(second.doc, secret.id).length, 1);
    const state = epistemic.getCharacterKnowledge(getRecordById(second.doc, secret.id), seraphine.id, second.doc);
    assert.equal(state.knows, true);
    assert.equal(state.history.length, 1);
    assert.equal(validateCanonicalDocument(second.doc).ok, true);
    await kernel.dispose();
});

test('epistemic module registers its service in the kernel', async () => {
    const { kernel, epistemic } = await createServices();
    assert.equal(epistemic instanceof EpistemicEngine, true);
    assert.equal(typeof epistemic.applyDisclosure, 'function');
    assert.equal(typeof epistemic.getCharacterKnowledge, 'function');
    assert.equal(typeof epistemic.recordConcealment, 'function');
    assert.equal(typeof epistemic.buildCharacterContext, 'function');
    await kernel.dispose();
});
