import test from 'node:test';
import assert from 'node:assert/strict';
import { NexusKernel } from '../core/kernel.js';
import { createLogger } from '../core/logger.js';
import { deepClone } from '../core/validation.js';
import { createMemoryDomainModule } from '../domain/memory.js';
import { createCanonicalDocument, createCanonicalModelModule, createRecord } from '../domain/canonical/index.js';
import { createEntityIdentityModule } from '../domain/identity/index.js';
import { MemoryStorageAdapter } from '../persistence/storage.js';
import { createCanonicalPersistenceModule } from '../persistence/canonical-store.js';
import { createNifModule, exportNif, parseNif, serializeNif, validateNif, previewNifImport, importNif, computeNifChecksum } from '../interchange/nif.js';

const NOW = Date.UTC(2026, 0, 1, 0, 0, 0);
const silentLogger = () => createLogger({ name: 'nif-test', level: 'silent' });

function storyScope(storyId = 'story-a') {
    return { kind: 'story', id: storyId, label: storyId, metadata: { owner: storyId, shared: false } };
}

function evidence(id, text, confidence = 0.8, kind = 'direct_statement') {
    return { kind, ref: `message:${id}`, messageId: id, excerpt: text, confidence };
}

function makeAllTypesDoc() {
    const scope = storyScope('story-a');
    const base = {
        scope,
        sourceEvidence: [evidence('m1', 'evidence')],
        confidence: 0.85,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 2, updatedAt: new Date(NOW).toISOString(), changedBy: 'test', reason: 'fixture' },
        metadata: { fixture: true },
        extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
    };
    const alice = createRecord('entity', { ...base, id: 'ent_alice', name: 'Alice', entityType: 'character', aliases: ['Ali'], description: 'A guard' }, { now: NOW });
    const gate = createRecord('entity', { ...base, id: 'ent_gate', name: 'North Gate', entityType: 'location', description: 'A gate' }, { now: NOW });
    const fact = createRecord('fact', { ...base, id: 'fact_1', statement: 'Alice guards the North Gate', subjectId: alice.id, predicate: 'guards', value: 'North Gate' }, { now: NOW });
    const event = createRecord('event', { ...base, id: 'evt_1', title: 'Gate alarm', description: 'The alarm rang', participants: [alice.id], locationId: gate.id, occurredAt: new Date(NOW).toISOString() }, { now: NOW });
    const relationship = createRecord('relationship', { ...base, id: 'rel_1', fromId: alice.id, toId: gate.id, relationshipType: 'guards', description: 'Alice guards the gate' }, { now: NOW });
    const knowledge = createRecord('knowledge_claim', {
        ...base,
        id: 'kc_1',
        claim: 'The key is under the altar',
        subjectId: gate.id,
        holderId: alice.id,
        knowledgeState: 'known',
        truthStatus: 'true',
        protection: { level: 'secret', locked: false },
        extensions: {
            wkw: {
                fact: 'The key is under the altar',
                normalizedFact: 'the key is under the altar',
                knownBy: ['Alice'],
                unknownTo: ['Bob'],
                suspectedBy: [],
                falseBeliefs: [],
                hidingFrom: [],
                characterStates: {
                    [alice.id]: { characterId: alice.id, characterName: 'Alice', knows: true, acquisition: { method: 'direct_observation' } },
                },
                disclosureHistory: [],
                publicStatus: 'private',
            },
            epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] },
        },
    }, { now: NOW });
    const state = createRecord('state', { ...base, id: 'state_1', subjectId: alice.id, stateType: 'mood', value: 'alert', description: 'Alice is alert', extensions: { temporal: { statePersistence: { persistence: 'temporary', expired: false } }, epistemic: base.extensions.epistemic } }, { now: NOW });
    const rule = createRecord('rule', { ...base, id: 'rule_1', name: 'Gate Rule', description: 'Only guards may open the gate', ruleType: 'world_rule', protection: { level: 'canon', locked: false, pinned: true } }, { now: NOW });
    const recap = createRecord('recap', { ...base, id: 'recap_1', title: 'Recap 1', summary: 'Alice guarded the gate', sequence: 1, messageRange: { from: 0, to: 1 } }, { now: NOW });
    const chapter = createRecord('chapter', { ...base, id: 'chap_1', title: 'Chapter 1', summary: 'The gate chapter', sequence: 1, tags: ['gate'], messageRange: { from: 0, to: 1 } }, { now: NOW });
    return createCanonicalDocument({
        records: [alice, gate, fact, event, relationship, knowledge, state, rule, recap, chapter],
        metadata: { chatId: 'chat-1', fixture: true },
        extensions: {
            identity: { redirects: { old_alice: alice.id }, mergeHistory: [{ from: 'old_alice', to: alice.id }] },
            v1: { migrated: true, source: 'v1' },
            customExtension: { keep: true },
        },
    }, { now: NOW });
}

async function createNifHarness() {
    const kernel = new NexusKernel({ logger: silentLogger() });
    const adapter = new MemoryStorageAdapter();
    kernel.register(createMemoryDomainModule());
    kernel.register(createCanonicalModelModule());
    kernel.register(createEntityIdentityModule());
    kernel.register(createCanonicalPersistenceModule({ adapter, namespace: 'nifTest' }));
    kernel.register(createNifModule());
    await kernel.boot();
    return { kernel, adapter, nif: kernel.getService('interchange.nif'), store: kernel.getService('persistence.canonical') };
}

test('NIF exports all canonical record types, evidence, identity, knowledge, temporal, revisions, protection, checkpoints and integrity', async () => {
    const { kernel, nif } = await createNifHarness();
    const document = makeAllTypesDoc();
    const checkpoints = [{ id: 'cp1', label: 'Checkpoint', timestamp: NOW, lastProcessedMsgIdx: 1, tiers: { wiki: [{ id: 'w1', name: 'Gate' }] } }];
    const settings = { enabled: true, customSetting: 'keep' };
    const lorebook = { enabled: true, targetName: '<Char> - Nexus Memory', entries: [{ id: 'lb1', content: 'Gate lore' }] };
    const v1 = { settings, chatMemory: { tiers: { wiki: [{ id: 'w1' }] } }, wkwData: { items: [] } };
    const exported = nif.export({ document, settings, checkpoints, lorebook, v1, kind: 'backup' }, { now: NOW });
    assert.equal(exported.format, 'nexus-interchange');
    assert.equal(exported.formatVersion, 1);
    assert.equal(exported.nifVersion, 1);
    assert.equal(exported.schemaVersion, 1);
    assert.equal(exported.records.length, 10);
    assert.equal(exported.document.records.length, 10);
    assert.equal(exported.evidence.byRecord.kc_1.length, 1);
    assert.equal(exported.identity.redirects.old_alice, 'ent_alice');
    assert.equal(exported.knowledge.claims.length, 1);
    assert.equal(exported.knowledge.boundaries[0].unknownTo[0], 'Bob');
    assert.equal(exported.temporal.records.some(item => item.recordId === 'state_1'), true);
    assert.equal(exported.revisions.ledger.length, 10);
    assert.equal(exported.protection.records.some(item => item.recordId === 'rule_1'), true);
    assert.equal(exported.checkpoints.length, 1);
    assert.deepEqual(exported.settings, settings);
    assert.deepEqual(exported.lorebook, lorebook);
    assert.deepEqual(exported.v1, v1);
    assert.equal(exported.integrity.algorithm, 'fnv1a');
    assert.equal(exported.integrity.recordCount, 10);
    assert.equal(exported.checksum, exported.integrity.checksum);
    const validation = nif.validate(exported);
    assert.equal(validation.ok, true);
    assert.equal(validation.summary.recordCount, 10);
    assert.equal(validation.summary.recordsByType.entity, 2);
    assert.equal(validation.summary.recordsByType.knowledge_claim, 1);
    assert.equal(validation.summary.checkpointCount, 1);
    await kernel.dispose();
});

test('NIF round-trips through JSON and preserves unknown fields and integrity', async () => {
    const { kernel, nif } = await createNifHarness();
    const document = makeAllTypesDoc();
    const exported = nif.export({ document, settings: { a: 1 }, checkpoints: [], lorebook: {}, v1: {} }, { now: NOW });
    exported.customTopLevel = { preserved: true, nested: [1, 2, 3] };
    const serialized = serializeNif(exported);
    const parsed = parseNif(serialized);
    assert.deepEqual(parsed.unknownFields.customTopLevel, { preserved: true, nested: [1, 2, 3] });
    const validation = validateNif(parsed);
    assert.equal(validation.ok, true);
    assert.equal(validation.warnings.some(warning => warning.includes('unknown top-level')), true);
    const reexported = exportNif(parsed, { now: NOW + 1000 });
    assert.deepEqual(reexported.customTopLevel, { preserved: true, nested: [1, 2, 3] });
    assert.equal(computeNifChecksum(reexported), computeNifChecksum(exported));
    assert.equal(reexported.document.records.find(record => record.id === 'kc_1').extensions.wkw.unknownTo[0], 'Bob');
    await kernel.dispose();
});

test('NIF validation rejects malformed, partial and incompatible files', async () => {
    const { kernel, nif } = await createNifHarness();
    const document = makeAllTypesDoc();
    const exported = nif.export({ document }, { now: NOW });
    assert.throws(() => parseNif('{not json'), error => error.code === 'NM_VALIDATION_ERROR');
    assert.equal(validateNif({}).ok, false);
    assert.equal(validateNif({ ...exported, format: 'other-format' }).ok, false);
    assert.equal(validateNif({ ...exported, formatVersion: 2 }).ok, false);
    assert.equal(validateNif({ ...exported, document: null, records: [] }).ok, false);
    const tampered = deepClone(exported);
    tampered.document.records[0].name = 'Tampered';
    tampered.records[0].name = 'Tampered';
    const tamperedValidation = validateNif(tampered);
    assert.equal(tamperedValidation.ok, false);
    assert.equal(tamperedValidation.errors.some(error => error.includes('checksum mismatch')), true);
    const duplicate = deepClone(exported);
    duplicate.document.records.push(deepClone(duplicate.document.records[0]));
    duplicate.records = deepClone(duplicate.document.records);
    duplicate.integrity.checksum = computeNifChecksum(duplicate);
    duplicate.checksum = duplicate.integrity.checksum;
    duplicate.integrity.sectionChecksums = undefined;
    assert.equal(validateNif(duplicate).ok, false);
    const badCheckpoint = deepClone(exported);
    badCheckpoint.checkpoints = [{ id: 'cp', tiers: { wiki: 'not-array' } }];
    badCheckpoint.integrity.checksum = computeNifChecksum(badCheckpoint);
    badCheckpoint.checksum = badCheckpoint.integrity.checksum;
    badCheckpoint.integrity.sectionChecksums = undefined;
    assert.equal(validateNif(badCheckpoint).ok, false);
    const noIntegrity = deepClone(exported);
    delete noIntegrity.integrity;
    delete noIntegrity.checksum;
    assert.equal(validateNif(noIntegrity).ok, false);
    assert.equal(validateNif(noIntegrity, { requireIntegrity: false }).ok, true);
    await kernel.dispose();
});

test('NIF preview reports record, identity, settings, checkpoint and lorebook conflicts', async () => {
    const { kernel, nif } = await createNifHarness();
    const incomingDoc = makeAllTypesDoc();
    const existingDoc = deepClone(incomingDoc);
    existingDoc.records.find(record => record.id === 'fact_1').statement = 'Alice guards the South Gate';
    existingDoc.records.push(createRecord('entity', {
        id: 'ent_alice_legacy',
        name: 'Alice',
        entityType: 'character',
        scope: storyScope('story-a'),
        sourceEvidence: [evidence('m9', 'Alice')],
        confidence: 0.8,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: {},
    }, { now: NOW }));
    const incoming = nif.export({
        document: incomingDoc,
        settings: { enabled: true, changed: 'incoming' },
        checkpoints: [{ id: 'cp1', label: 'Incoming', tiers: { wiki: [] } }],
        lorebook: { entries: [{ id: 'lb1', content: 'Incoming lore' }] },
    }, { now: NOW });
    const preview = nif.previewImport(incoming, {
        existingDocument: existingDoc,
        existingSettings: { enabled: false, changed: 'existing' },
        existingCheckpoints: [{ id: 'cp1', label: 'Existing', tiers: { wiki: [] } }],
        existingLorebook: { entries: [{ id: 'lb1', content: 'Existing lore' }] },
    });
    assert.equal(preview.ok, true);
    assert.equal(preview.conflicts.some(conflict => conflict.type === 'record_conflict' && conflict.recordId === 'fact_1'), true);
    assert.equal(preview.conflicts.some(conflict => conflict.type === 'identity_conflict' && conflict.name === 'Alice'), true);
    assert.equal(preview.conflicts.some(conflict => conflict.type === 'settings_conflict' && conflict.key === 'changed'), true);
    assert.equal(preview.conflicts.some(conflict => conflict.type === 'checkpoint_conflict' && conflict.checkpointId === 'cp1'), true);
    assert.equal(preview.conflicts.some(conflict => conflict.type === 'lorebook_conflict' && conflict.entryId === 'lb1'), true);
    assert.equal(preview.importPlan.conflictingRecords.includes('fact_1'), true);
    assert.equal(preview.importPlan.duplicateRecords.includes('ent_gate'), true);
    await kernel.dispose();
});

test('NIF safe import supports merge, replace and conflict policies without mutating inputs', async () => {
    const { kernel, nif } = await createNifHarness();
    const incomingDoc = makeAllTypesDoc();
    const existingDoc = deepClone(incomingDoc);
    existingDoc.records.find(record => record.id === 'fact_1').statement = 'Existing fact';
    existingDoc.records.push(createRecord('fact', {
        id: 'fact_existing_only',
        statement: 'Existing only fact',
        scope: storyScope('story-a'),
        sourceEvidence: [evidence('m2', 'Existing only fact')],
        confidence: 0.8,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
    }, { now: NOW }));
    const incoming = nif.export({
        document: incomingDoc,
        settings: { a: 1, b: 2 },
        checkpoints: [{ id: 'cp1', label: 'Incoming', tiers: { wiki: [] } }],
        lorebook: { entries: [{ id: 'lb1', content: 'Incoming' }] },
    }, { now: NOW });
    const existingBefore = deepClone(existingDoc);
    const incomingBefore = deepClone(incoming);
    const preserved = nif.import(incoming, {
        existingDocument: existingDoc,
        existingSettings: { a: 9, c: 3 },
        existingCheckpoints: [{ id: 'cp0', label: 'Existing', tiers: { wiki: [] } }],
        existingLorebook: { entries: [{ id: 'lb0', content: 'Existing' }] },
        conflictPolicy: 'preserve',
    });
    assert.equal(preserved.document.records.find(record => record.id === 'fact_1').statement, 'Existing fact');
    assert.equal(preserved.document.records.some(record => record.id === 'fact_existing_only'), true);
    assert.equal(preserved.settings.a, 9);
    assert.equal(preserved.settings.b, 2);
    assert.equal(preserved.settings.c, 3);
    assert.equal(preserved.checkpoints.some(checkpoint => checkpoint.id === 'cp0'), true);
    assert.equal(preserved.checkpoints.some(checkpoint => checkpoint.id === 'cp1'), true);
    assert.equal(preserved.lorebook.entries.some(entry => entry.id === 'lb0'), true);
    assert.equal(preserved.lorebook.entries.some(entry => entry.id === 'lb1'), true);
    assert.deepEqual(existingDoc, existingBefore);
    assert.deepEqual(incoming, incomingBefore);

    const replaced = nif.import(incoming, { existingDocument: existingDoc, conflictPolicy: 'incoming' });
    assert.equal(replaced.document.records.find(record => record.id === 'fact_1').statement, 'Alice guards the North Gate');
    assert.equal(replaced.document.records.some(record => record.id === 'fact_existing_only'), true);

    const skipped = nif.import(incoming, { existingDocument: existingDoc, conflictPolicy: 'skip' });
    assert.equal(skipped.document.records.find(record => record.id === 'fact_1').statement, 'Existing fact');
    assert.equal(skipped.report.skippedRecords >= 1, true);

    assert.throws(() => nif.import(incoming, { existingDocument: existingDoc, conflictPolicy: 'error' }), error => error.code === 'NM_VALIDATION_ERROR');

    const replaceMode = nif.import(incoming, { existingDocument: existingDoc, mode: 'replace' });
    assert.equal(replaceMode.document.records.some(record => record.id === 'fact_existing_only'), false);
    assert.equal(replaceMode.document.records.length, incomingDoc.records.length);
    assert.deepEqual(replaceMode.settings, { a: 1, b: 2 });
    await kernel.dispose();
});

test('ICA-style NIF imports preserve destination ingestion state in merge and replace modes', async () => {
    const { kernel, nif } = await createNifHarness();
    const source = makeAllTypesDoc();
    source.extensions.ingestion = {
        version: 1,
        chatId: 'source-chat',
        messages: { source_message: { id: 'source_message', index: 0, processedHash: 'source-hash' } },
        order: ['source_message'],
        updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const incoming = nif.export({ document: source }, { now: NOW });

    const destination = makeAllTypesDoc();
    destination.extensions.ingestion = {
        version: 1,
        chatId: 'destination-chat',
        messages: { destination_message: { id: 'destination_message', index: 4, processedHash: 'destination-hash' } },
        order: ['destination_message'],
        updatedAt: '2026-01-02T00:00:00.000Z',
    };
    const expectedDestinationState = deepClone(destination.extensions.ingestion);

    const merged = nif.import(incoming, {
        existingDocument: destination,
        targetStoryId: 'destination-chat',
        preserveIngestionState: true,
    });
    assert.deepEqual(merged.document.extensions.ingestion, expectedDestinationState);
    assert.equal(merged.document.extensions.ingestion.messages.source_message, undefined);

    const replaced = nif.import(incoming, {
        existingDocument: destination,
        targetStoryId: 'destination-chat',
        mode: 'replace',
        preserveIngestionState: true,
    });
    assert.deepEqual(replaced.document.extensions.ingestion, expectedDestinationState);
    assert.equal(replaced.document.extensions.ingestion.messages.source_message, undefined);

    const destinationWithoutHistory = makeAllTypesDoc();
    delete destinationWithoutHistory.extensions.ingestion;
    const cleanImport = nif.import(incoming, {
        existingDocument: destinationWithoutHistory,
        targetStoryId: 'destination-chat',
        preserveIngestionState: true,
    });
    assert.equal(cleanImport.document.extensions.ingestion, undefined);
    await kernel.dispose();
});

test('NIF store export/import creates backup and rolls back on failed save', async () => {
    const { kernel, nif, store } = await createNifHarness();
    const existingDoc = makeAllTypesDoc();
    await store.save('chat-1', existingDoc, { now: NOW });
    const exported = await nif.exportFromStore('chat-1', { now: NOW });
    assert.equal(exported.format, 'nexus-interchange');
    assert.equal(exported.records.length, 10);
    const incomingDoc = deepClone(existingDoc);
    incomingDoc.records.push(createRecord('fact', {
        id: 'fact_new',
        statement: 'New imported fact',
        scope: storyScope('story-a'),
        sourceEvidence: [evidence('m3', 'New imported fact')],
        confidence: 0.8,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
    }, { now: NOW }));
    const incoming = nif.export({ document: incomingDoc }, { now: NOW });
    const imported = await nif.importToStore('chat-1', incoming, { now: NOW });
    assert.equal(imported.saved, true);
    assert.equal(imported.backupSnapshotId, null);
    const saved = await store.load('chat-1', { now: NOW, useCache: false });
    assert.equal(saved.records.some(record => record.id === 'fact_new'), true);

    const originalSave = store.save.bind(store);
    let failOnce = true;
    store.save = async (...args) => {
        if (failOnce) {
            failOnce = false;
            throw new Error('simulated save failure');
        }
        return originalSave(...args);
    };
    const incoming2 = nif.export({ document: { ...incomingDoc, records: [...incomingDoc.records, createRecord('fact', {
        id: 'fact_fail',
        statement: 'Should roll back',
        scope: storyScope('story-a'),
        sourceEvidence: [evidence('m4', 'Should roll back')],
        confidence: 0.8,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
    }, { now: NOW })] } }, { now: NOW });
    await assert.rejects(() => nif.importToStore('chat-1', incoming2, { now: NOW }), /simulated save failure/);
    store.save = originalSave;
    const afterFailure = await store.load('chat-1', { now: NOW, useCache: false });
    assert.equal(afterFailure.records.some(record => record.id === 'fact_fail'), false);
    assert.equal(afterFailure.records.some(record => record.id === 'fact_new'), true);
    await kernel.dispose();
});


test('NIF import remaps story-scoped records to the destination chat without changing global canon', () => {
    const source = makeAllTypesDoc();
    const globalRule = createRecord('rule', {
        id: 'rule_global',
        name: 'Shared rule',
        description: 'A globally shared rule',
        ruleType: 'world_rule',
        scope: { kind: 'global', id: null, label: 'Global', metadata: { owner: 'global', shared: true } },
        sourceEvidence: [evidence('global', 'A globally shared rule')],
        confidence: 0.9,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: {},
    }, { now: NOW });
    source.records.push(globalRule);
    source.records.push(createRecord('fact', {
        id: 'fact_unshared_global',
        statement: 'A non-shared global record must be assigned to the imported story.',
        scope: { kind: 'global', id: null, label: 'Global', metadata: { owner: 'global', shared: false } },
        sourceEvidence: [evidence('global-unshared', 'A non-shared global record')],
        confidence: 0.8,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: {},
    }, { now: NOW }));
    const input = exportNif({ document: source }, { now: NOW });
    const imported = importNif(input, { targetStoryId: 'chat-destination' });
    for (const record of imported.document.records.filter(item => item.scope?.kind === 'story')) {
        assert.equal(record.scope.id, 'chat-destination');
        assert.equal(record.scope.metadata.owner, 'chat-destination');
    }
    assert.equal(imported.document.records.find(record => record.id === 'rule_global').scope.kind, 'global');
    const repairedScope = imported.document.records.find(record => record.id === 'fact_unshared_global').scope;
    assert.equal(repairedScope.kind, 'story');
    assert.equal(repairedScope.id, 'chat-destination');
    assert.equal(repairedScope.metadata.shared, false);
    assert.equal(imported.document.metadata.chatId, 'chat-destination');
    const reimported = importNif(input, { existingDocument: source, targetStoryId: 'chat-destination', conflictPolicy: 'preserve' });
    assert.equal(reimported.document.records.filter(record => record.scope?.kind === 'story').every(record => record.scope.id === 'chat-destination'), true);
});
