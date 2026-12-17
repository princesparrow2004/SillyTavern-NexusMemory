import test from 'node:test';
import assert from 'node:assert/strict';
import { NexusKernel } from '../core/kernel.js';
import { createLogger } from '../core/logger.js';
import { ErrorCodes } from '../core/errors.js';
import {
    CANONICAL_SCHEMA_VERSION,
    COMMITMENT_STATUSES,
    LIFECYCLE_STATES,
    RECORD_TYPES,
    createCanonicalDocument,
    createCanonicalModelModule,
    createRecord,
    updateRecord,
    transitionLifecycle,
    canTransitionLifecycle,
    validateRecord,
    assertValidRecord,
    validateCanonicalDocument,
    assertValidCanonicalDocument,
    validateReferentialIntegrity,
    normalizeRecord,
    normalizeCanonicalDocument,
    collectCommitments,
    getRecordById,
    listRecordsByType,
    listActiveRecords,
    isRecordActive,
    isRecordProtected,
    isTemporallyValid,
    migrateCanonicalDocument,
    migrateV1MemoryToCanonical,
    stableId,
} from '../domain/canonical/index.js';

const NOW = Date.UTC(2026, 0, 1, 0, 0, 0);
const silentLogger = () => createLogger({ name: 'canonical-test', level: 'silent' });

test('canonical model defines nine record types and six lifecycle states', () => {
    assert.deepEqual([...RECORD_TYPES], [
        'entity',
        'fact',
        'event',
        'relationship',
        'knowledge_claim',
        'state',
        'rule',
        'recap',
        'chapter',
    ]);
    assert.deepEqual([...LIFECYCLE_STATES], ['active', 'superseded', 'disproved', 'expired', 'archived', 'quarantined']);
    assert.equal(CANONICAL_SCHEMA_VERSION, 1);
    assert.equal(COMMITMENT_STATUSES.includes('open'), true);
});

test('createRecord builds valid records for all nine canonical types with common fields', () => {
    const samples = {
        entity: { name: 'Alice' },
        fact: { statement: 'Alice is brave' },
        event: { title: 'The battle' },
        relationship: { fromId: 'ent_a', toId: 'ent_b', relationshipType: 'ally' },
        knowledge_claim: { claim: 'Alice is a spy' },
        state: { subjectId: 'ent_a', stateType: 'mood', value: 'calm' },
        rule: { name: 'Magic costs stamina' },
        recap: { summary: 'Alice met Bob' },
        chapter: { summary: 'The beginning' },
    };
    for (const type of RECORD_TYPES) {
        const record = createRecord(type, samples[type], { now: NOW });
        assert.equal(record.type, type);
        assert.equal(typeof record.id, 'string');
        assert.equal(record.id.length > 0, true);
        assert.equal(record.scope.kind, 'chat');
        assert.deepEqual(record.sourceEvidence, []);
        assert.equal(record.confidence, 1);
        assert.equal(typeof record.temporalValidity, 'object');
        assert.equal(record.lifecycle.status, 'active');
        assert.equal(record.protection.level, 'none');
        assert.equal(record.revision.number, 1);
        assert.equal(record.revision.createdAt, new Date(NOW).toISOString());
        assert.deepEqual(record.metadata, {});
        assert.deepEqual(record.extensions, {});
        assert.deepEqual(record.commitments, []);
        assert.equal(validateRecord(record).ok, true);
        assert.equal(assertValidRecord(record), record);
    }
});

test('record identity is stable and updates create revisions without mutating the original', () => {
    const original = createRecord('entity', { id: 'ent_custom', name: 'Alice' }, { now: NOW });
    const updated = updateRecord(original, { name: 'Alicia', description: 'Updated' }, { now: NOW + 1000, reason: 'rename', changedBy: 'user' });
    assert.equal(updated.id, original.id);
    assert.equal(updated.type, original.type);
    assert.equal(updated.name, 'Alicia');
    assert.equal(updated.description, 'Updated');
    assert.equal(updated.revision.number, 2);
    assert.equal(updated.revision.previousNumber, 1);
    assert.equal(updated.revision.reason, 'rename');
    assert.equal(updated.revision.changedBy, 'user');
    assert.equal(updated.revision.updatedAt, new Date(NOW + 1000).toISOString());
    assert.equal(original.name, 'Alice');
    assert.equal(original.revision.number, 1);
    assert.throws(() => updateRecord(original, { id: 'ent_other' }), error => error.code === ErrorCodes.VALIDATION_ERROR);
    assert.throws(() => updateRecord(original, { type: 'fact' }), error => error.code === ErrorCodes.VALIDATION_ERROR);
});

test('lifecycle transitions enforce allowed states and update revision metadata', () => {
    const record = createRecord('fact', { statement: 'The gate is open' }, { now: NOW });
    assert.equal(canTransitionLifecycle('active', 'superseded'), true);
    assert.equal(canTransitionLifecycle('superseded', 'active'), false);
    assert.equal(canTransitionLifecycle('quarantined', 'active'), true);
    const superseded = transitionLifecycle(record, 'superseded', { now: NOW + 1000, reason: 'newer fact', changedBy: 'system', supersededBy: 'fact_new' });
    assert.equal(superseded.lifecycle.status, 'superseded');
    assert.equal(superseded.lifecycle.supersededBy, 'fact_new');
    assert.equal(superseded.lifecycle.reason, 'newer fact');
    assert.equal(superseded.revision.number, 2);
    assert.equal(isRecordActive(superseded), false);
    assert.throws(() => transitionLifecycle(superseded, 'active'), error => error.code === ErrorCodes.LIFECYCLE_ERROR);
    const quarantined = transitionLifecycle(record, 'quarantined', { now: NOW + 2000, reason: 'review' });
    const released = transitionLifecycle(quarantined, 'active', { now: NOW + 3000, reason: 'cleared' });
    assert.equal(released.lifecycle.status, 'active');
    assert.throws(() => transitionLifecycle(record, 'zombie'), error => error.code === ErrorCodes.VALIDATION_ERROR);
});

test('protection and temporal validity helpers work on canonical records', () => {
    const record = createRecord('fact', {
        statement: 'Temporary fact',
        protection: { level: 'locked', locked: true, reason: 'canon' },
        temporalValidity: { from: '2020-01-01T00:00:00Z', to: '2020-12-31T23:59:59Z' },
    }, { now: NOW });
    assert.equal(isRecordProtected(record), true);
    assert.equal(isTemporallyValid(record, '2020-06-01T00:00:00Z'), true);
    assert.equal(isTemporallyValid(record, '2021-01-01T00:00:00Z'), false);
    assert.equal(isTemporallyValid(record, '2019-01-01T00:00:00Z'), false);
    const unprotected = createRecord('fact', { statement: 'Plain fact' }, { now: NOW });
    assert.equal(isRecordProtected(unprotected), false);
});

test('schema validation rejects malformed records and commitments', () => {
    assert.equal(validateRecord({ type: 'entity' }).ok, false);
    assert.equal(validateRecord({ type: 'unknown', id: 'x' }).ok, false);
    assert.equal(validateRecord(createRecord('entity', { name: 'A' }, { now: NOW })).ok, true);
    const badConfidence = { ...createRecord('entity', { name: 'A' }, { now: NOW }), confidence: 2 };
    assert.equal(validateRecord(badConfidence).ok, false);
    const badLifecycle = normalizeRecord({ type: 'entity', name: 'A', lifecycle: { status: 'zombie' } }, { now: NOW });
    assert.equal(validateRecord(badLifecycle).ok, false);
    const badTemporal = normalizeRecord({ type: 'entity', name: 'A', temporalValidity: { from: '2022-01-01', to: '2021-01-01' } }, { now: NOW });
    assert.equal(validateRecord(badTemporal).ok, false);
    const badRange = normalizeRecord({ type: 'recap', summary: 'S', messageRange: { from: 5, to: 2 } }, { now: NOW });
    assert.equal(validateRecord(badRange).ok, false);
    const badCommitment = normalizeRecord({
        type: 'event',
        title: 'E',
        commitments: [{ id: 'c1', description: 'Promise', status: 'unknown_status' }],
    }, { now: NOW });
    assert.equal(validateRecord(badCommitment).ok, false);
    const duplicateCommitments = normalizeRecord({
        type: 'event',
        title: 'E',
        commitments: [
            { id: 'c1', description: 'One', status: 'open' },
            { id: 'c1', description: 'Two', status: 'open' },
        ],
    }, { now: NOW });
    assert.equal(validateRecord(duplicateCommitments).ok, false);
    const selfState = normalizeRecord({ type: 'state', id: 'st_1', subjectId: 'ent_1', stateType: 'mood', previousStateId: 'st_1' }, { now: NOW });
    assert.equal(validateRecord(selfState).ok, false);
    assert.throws(() => assertValidRecord({ type: 'entity', id: 'x' }), error => error.code === ErrorCodes.VALIDATION_ERROR);
});

test('referential integrity validates typed references across all record types and commitments', () => {
    const alice = createRecord('entity', { id: 'ent_alice', name: 'Alice' }, { now: NOW });
    const bob = createRecord('entity', { id: 'ent_bob', name: 'Bob' }, { now: NOW });
    const fact = createRecord('fact', { id: 'fact_1', statement: 'Alice is brave', subjectId: alice.id }, { now: NOW });
    const event = createRecord('event', {
        id: 'evt_1',
        title: 'Battle',
        participants: [alice.id],
        locationId: bob.id,
        causes: [],
        effects: [],
        commitments: [{
            id: 'cmt_1',
            description: 'Alice promises to return',
            status: 'open',
            parties: [alice.id],
            sourceRecordIds: [fact.id],
            fulfilledByRecordIds: [eventIdPlaceholder()],
        }],
    }, { now: NOW });
    function eventIdPlaceholder() { return 'evt_1'; }
    const relationship = createRecord('relationship', { id: 'rel_1', fromId: alice.id, toId: bob.id, relationshipType: 'ally' }, { now: NOW });
    const claim = createRecord('knowledge_claim', { id: 'kc_1', claim: 'Alice is a spy', subjectId: alice.id, holderId: bob.id, relatedRecordIds: [fact.id] }, { now: NOW });
    const state1 = createRecord('state', { id: 'st_1', subjectId: alice.id, stateType: 'mood', value: 'calm' }, { now: NOW });
    const state2 = createRecord('state', { id: 'st_2', subjectId: alice.id, stateType: 'mood', value: 'angry', previousStateId: state1.id }, { now: NOW });
    const rule = createRecord('rule', { id: 'rule_1', name: 'Magic rule', appliesToIds: [alice.id] }, { now: NOW });
    const recap = createRecord('recap', { id: 'recap_1', summary: 'They met', actorIds: [alice.id], eventIds: [event.id], factIds: [fact.id] }, { now: NOW });
    const chapter = createRecord('chapter', { id: 'chap_1', summary: 'Chapter one', recapIds: [recap.id], eventIds: [event.id] }, { now: NOW });
    const doc = createCanonicalDocument({ records: [alice, bob, fact, event, relationship, claim, state1, state2, rule, recap, chapter] }, { now: NOW });
    const result = validateCanonicalDocument(doc);
    assert.equal(result.ok, true, result.errors.join('\n'));
    assert.equal(validateReferentialIntegrity(doc).ok, true);
    assert.equal(getRecordById(doc, 'ent_alice').name, 'Alice');
    assert.equal(listRecordsByType(doc, 'entity').length, 2);
    assert.equal(listActiveRecords(doc).length, 11);

    const missingRef = createCanonicalDocument({ records: [alice, createRecord('fact', { id: 'fact_bad', statement: 'Bad', subjectId: 'ent_missing' }, { now: NOW })] }, { now: NOW });
    assert.equal(validateCanonicalDocument(missingRef).ok, false);
    assert.match(validateCanonicalDocument(missingRef).errors.join('\n'), /missing record/);

    const wrongType = createCanonicalDocument({ records: [alice, fact, createRecord('relationship', { id: 'rel_bad', fromId: fact.id, toId: alice.id, relationshipType: 'ally' }, { now: NOW })] }, { now: NOW });
    assert.equal(validateCanonicalDocument(wrongType).ok, false);
    assert.match(validateCanonicalDocument(wrongType).errors.join('\n'), /expected entity/);

    const duplicate = createCanonicalDocument({ records: [alice, createRecord('entity', { id: alice.id, name: 'Duplicate' }, { now: NOW })] }, { now: NOW });
    assert.equal(validateCanonicalDocument(duplicate).ok, false);
    assert.match(validateCanonicalDocument(duplicate).errors.join('\n'), /duplicate record id/);

    const badSuperseded = createCanonicalDocument({ records: [createRecord('fact', { id: 'fact_s', statement: 'S', lifecycle: { status: 'superseded', supersededBy: 'fact_missing' } }, { now: NOW })] }, { now: NOW });
    assert.equal(validateCanonicalDocument(badSuperseded).ok, false);

    const badCommitmentParty = createCanonicalDocument({ records: [alice, fact, createRecord('event', { id: 'evt_bad', title: 'E', commitments: [{ id: 'c', description: 'D', status: 'open', parties: [fact.id] }] }, { now: NOW })] }, { now: NOW });
    assert.equal(validateCanonicalDocument(badCommitmentParty).ok, false);
    assert.match(validateCanonicalDocument(badCommitmentParty).errors.join('\n'), /expected entity/);
    assert.throws(() => assertValidCanonicalDocument(missingRef), error => error.code === ErrorCodes.VALIDATION_ERROR);
});

test('custom fields, unsupported records and commitment extensions are preserved', () => {
    const record = normalizeRecord({
        type: 'entity',
        id: 'ent_1',
        name: 'Alice',
        worldbuilding: { house: 'Lannister' },
        extensions: { existing: true },
        metadata: { source: 'manual' },
        commitments: [{ id: 'c1', description: 'Keep the oath', status: 'open', customField: 'kept' }],
    }, { now: NOW });
    assert.deepEqual(record.extensions.worldbuilding, { house: 'Lannister' });
    assert.equal(record.extensions.existing, true);
    assert.deepEqual(record.metadata, { source: 'manual' });
    assert.equal(record.commitments[0].extensions.customField, 'kept');

    const doc = normalizeCanonicalDocument({
        schemaVersion: CANONICAL_SCHEMA_VERSION,
        customDocumentField: { preserved: true },
        records: [
            record,
            { type: 'custom_worldbuilding', id: 'custom_1', name: 'Unsupported but kept' },
        ],
    }, { now: NOW });
    assert.deepEqual(doc.extensions.customDocumentField, { preserved: true });
    assert.equal(doc.records.length, 1);
    assert.equal(doc.extensions.unsupportedRecords.length, 1);
    assert.equal(doc.extensions.unsupportedRecords[0].type, 'custom_worldbuilding');
    const validation = validateCanonicalDocument(doc);
    assert.equal(validation.ok, true);
    assert.match(validation.warnings.join('\n'), /Preserved 1 unsupported record/);

    const commitments = collectCommitments(doc);
    assert.equal(commitments.length, 1);
    assert.equal(commitments[0].recordId, 'ent_1');
    assert.equal(commitments[0].recordType, 'entity');
    assert.equal(commitments[0].description, 'Keep the oath');
});

test('document versioning and migrations upgrade legacy data without losing information', () => {
    const entity = createRecord('entity', { id: 'ent_1', name: 'Alice' }, { now: NOW });
    const doc = createCanonicalDocument({ records: [entity] }, { now: NOW });
    assert.equal(validateCanonicalDocument(doc).ok, true);
    assert.equal(validateCanonicalDocument({ ...doc, schemaVersion: 2 }).ok, false);
    assert.equal(validateCanonicalDocument({ ...doc, schemaVersion: 0 }).ok, false);

    const migratedV0 = migrateCanonicalDocument({ schemaVersion: 0, records: [entity] }, { now: NOW });
    assert.equal(migratedV0.schemaVersion, CANONICAL_SCHEMA_VERSION);
    assert.equal(validateCanonicalDocument(migratedV0).ok, true);
    assert.throws(() => migrateCanonicalDocument({ schemaVersion: 99, records: [] }, { now: NOW }), error => error.code === ErrorCodes.VALIDATION_ERROR);

    const v1Memory = {
        version: 1,
        lastProcessedMsgIdx: 5,
        lastProcessedMsgHash: 'hash',
        lastContentHash: 'content-hash',
        tiers: {
            recaps: [{ title: 'R1', content: 'Recap content', actors: ['Alice'] }],
            chapters: [{ title: 'C1', content: 'Chapter content', tags: ['tag'] }],
            wiki: [{ name: 'Wonderland', category: 'location', aliases: ['WL'], keywords: ['wonder'], content: 'A place', knownBy: ['Alice'] }],
            states: [{ character: 'Alice', location: 'Forest', mood: 'calm', status: 'ok', inventory: 'sword', relationships: 'friend', goals: 'win', content: 'Alice state' }],
            secrets: [{ title: 'S1', secret: 'Alice is a spy', knownBy: ['Alice'], unknownTo: ['Bob'], severity: 'high', keywords: ['spy'], suspectedBy: ['Bob'], falseBeliefs: [{ character: 'Bob', belief: 'x' }], hidingFrom: ['Bob'] }],
            pinned: [{ title: 'P1', content: 'The sky is green', category: 'world' }],
            customTier: [{ preserved: true }],
        },
        cacheLock: { hits: 1 },
        checkpoints: [{ id: 'cp' }],
        stats: { done: 2 },
    };
    const migrated = migrateV1MemoryToCanonical(v1Memory, { now: NOW, chatId: 'chat-1' });
    const validation = validateCanonicalDocument(migrated);
    assert.equal(validation.ok, true, validation.errors.join('\n'));
    assert.equal(migrated.schemaVersion, CANONICAL_SCHEMA_VERSION);
    assert.equal(listRecordsByType(migrated, 'entity').length, 2);
    assert.equal(listRecordsByType(migrated, 'recap').length, 1);
    assert.equal(listRecordsByType(migrated, 'chapter').length, 1);
    assert.equal(listRecordsByType(migrated, 'state').length, 1);
    assert.equal(listRecordsByType(migrated, 'knowledge_claim').length, 1);
    assert.equal(listRecordsByType(migrated, 'fact').length, 1);
    const pinned = listRecordsByType(migrated, 'fact')[0];
    assert.equal(pinned.protection.level, 'canon');
    assert.equal(pinned.protection.locked, true);
    assert.equal(pinned.extensions.v1.content, 'The sky is green');
    const state = listRecordsByType(migrated, 'state')[0];
    assert.equal(getRecordById(migrated, state.subjectId).name, 'Alice');
    const recap = listRecordsByType(migrated, 'recap')[0];
    assert.equal(getRecordById(migrated, recap.actorIds[0]).name, 'Alice');
    assert.equal(migrated.extensions.v1.lastProcessedMsgIdx, 5);
    assert.deepEqual(migrated.extensions.v1.unknownTiers.customTier, [{ preserved: true }]);
    assert.deepEqual(migrated.extensions.v1.skippedEntries, []);
    assert.equal(migrated.metadata.chatId, 'chat-1');

    const migratedAgain = migrateV1MemoryToCanonical(v1Memory, { now: NOW, chatId: 'chat-1' });
    assert.deepEqual(migrated.records.map(record => record.id), migratedAgain.records.map(record => record.id));
    assert.equal(stableId('entity', 'alice'), stableId('entity', 'alice'));

    const autoMigrated = migrateCanonicalDocument(v1Memory, { now: NOW, chatId: 'chat-1' });
    assert.equal(validateCanonicalDocument(autoMigrated).ok, true);

    const withSkipped = migrateV1MemoryToCanonical({ tiers: { recaps: ['not-an-object', { title: 'R', content: 'C' }] } }, { now: NOW });
    assert.equal(withSkipped.extensions.v1.skippedEntries.length, 1);
    assert.equal(withSkipped.extensions.v1.skippedEntries[0].value, 'not-an-object');
    assert.equal(listRecordsByType(withSkipped, 'recap').length, 1);
});

test('canonical model module registers its service in the kernel', async () => {
    const kernel = new NexusKernel({ logger: silentLogger() });
    kernel.register(createCanonicalModelModule());
    await kernel.boot();
    const service = kernel.getService('domain.canonical');
    assert.equal(service.RECORD_TYPES.length, 9);
    assert.equal(typeof service.createRecord, 'function');
    assert.equal(typeof service.migrateV1MemoryToCanonical, 'function');
    assert.equal(typeof service.validateCanonicalDocument, 'function');
    const record = service.createRecord('entity', { name: 'Kernel Entity' }, { now: NOW });
    assert.equal(service.validateRecord(record).ok, true);
    await kernel.dispose();
});
