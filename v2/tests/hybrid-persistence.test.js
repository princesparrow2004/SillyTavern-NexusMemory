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
import { MemoryStorageAdapter } from '../persistence/storage.js';
import { IndexedDBAdapter } from '../persistence/indexeddb.js';
import { CanonicalDocumentStore, createCanonicalPersistenceModule } from '../persistence/canonical-store.js';
import { createFakeIndexedDBFactory } from './helpers/fake-indexeddb.js';

const NOW = Date.UTC(2026, 0, 1, 0, 0, 0);
const silentLogger = () => createLogger({ name: 'hybrid-persistence-test', level: 'silent' });

function storyScope(storyId = 'story-a') {
    return { kind: 'story', id: storyId, label: storyId, metadata: { owner: storyId, shared: false } };
}

function makeFact(id, statement, storyId = 'story-a') {
    return createRecord('fact', {
        id,
        statement,
        scope: storyScope(storyId),
        sourceEvidence: [{ kind: 'direct_statement', ref: `message:${id}`, messageId: id, excerpt: statement, confidence: 0.8 }],
        confidence: 0.8,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
    }, { now: NOW });
}

function makeEntity(id, name, storyId = 'story-a') {
    return createRecord('entity', {
        id,
        name,
        entityType: 'character',
        scope: storyScope(storyId),
        sourceEvidence: [{ kind: 'direct_statement', ref: `message:${id}`, messageId: id, excerpt: name, confidence: 0.8 }],
        confidence: 0.8,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: {},
    }, { now: NOW });
}

function makeSecret(id, fact, characterId, storyId = 'story-a') {
    return createRecord('knowledge_claim', {
        id,
        claim: fact,
        scope: storyScope(storyId),
        sourceEvidence: [{ kind: 'direct_statement', ref: `message:${id}`, messageId: id, excerpt: fact, confidence: 0.8 }],
        confidence: 0.8,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: {
            wkw: {
                fact,
                normalizedFact: fact.toLowerCase(),
                knownBy: ['Alice'],
                unknownTo: [],
                characterStates: {
                    [characterId]: { characterId, characterName: 'Alice', knows: true, acquisition: { method: 'direct_observation' } },
                },
                disclosureHistory: [],
            },
            epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] },
        },
    }, { now: NOW });
}

async function createHybridStore({ factory = createFakeIndexedDBFactory(), adapter = new MemoryStorageAdapter(), namespace = 'hybridTest', maxSnapshots = 3, autoSnapshotEvery = 1 } = {}) {
    const indexedDB = new IndexedDBAdapter({ dbName: 'nexusMemoryV2Test', version: 1, indexedDB: factory, logger: silentLogger(), clock: () => NOW });
    const kernel = new NexusKernel({ logger: silentLogger() });
    kernel.register(createCanonicalModelModule());
    kernel.register(createCanonicalPersistenceModule({ adapter, indexedDB, namespace, maxSnapshots, autoSnapshotEvery }));
    await kernel.boot();
    return { kernel, store: kernel.getService('persistence.canonical'), adapter, factory, indexedDB };
}

test('hybrid persistence splits portable chat metadata from IndexedDB supporting state and survives reloads', async () => {
    const factory = createFakeIndexedDBFactory();
    const adapter = new MemoryStorageAdapter();
    const { kernel, store } = await createHybridStore({ factory, adapter });
    const alice = makeEntity('ent_alice', 'Alice');
    const fact = makeFact('fact_1', 'The gate is open');
    const secret = makeSecret('kc_1', 'The king is a doppelganger', alice.id);
    const doc = createCanonicalDocument({
        records: [alice, fact, secret],
        metadata: { chatId: 'chat-1' },
        extensions: {
            ingestion: { messages: { m1: { id: 'm1', contentHash: 'abc' } }, order: ['m1'] },
            wkw: { cycles: 2, processedHashes: { m1: 'abc' } },
            identity: { redirects: { old_entity: 'ent_alice' }, mergeHistory: [] },
            v1: { migrated: true },
        },
    }, { now: NOW });
    await store.save('chat-1', doc, { now: NOW, snapshot: true });
    const portable = await adapter.read('hybridTest:canonical:chat-1');
    assert.equal(portable.format, 'nexus-canonical-portable');
    assert.equal(portable.version, 2);
    assert.equal(portable.records.length, 3);
    assert.equal(portable.redirects.old_entity, 'ent_alice');
    assert.equal(portable.revisionLedger.length, 3);
    assert.equal(portable.evidenceRefs.fact_1.length, 1);
    assert.equal(portable.migration.migrated, true);
    assert.equal(typeof portable.integrity.checksum, 'string');
    assert.equal(portable.extensions.ingestion, undefined);
    assert.equal(portable.extensions.wkw, undefined);
    assert.equal(portable.extensions.identity.redirects.old_entity, 'ent_alice');
    const summary = await store.getSummary('chat-1');
    assert.equal(summary.recordCount, 3);
    assert.equal(summary.checksum, portable.checksum);
    assert.equal(summary.largeExtensionKeys.includes('ingestion'), true);
    const snapshots = await store.listSnapshots('chat-1');
    assert.equal(snapshots.length, 1);
    assert.equal(snapshots[0].recordCount, 3);

    const reloaded = await createHybridStore({ factory, adapter });
    const loaded = await reloaded.store.load('chat-1', { now: NOW + 1000 });
    assert.equal(loaded.records.length, 3);
    assert.equal(loaded.extensions.ingestion.messages.m1.contentHash, 'abc');
    assert.equal(loaded.extensions.wkw.cycles, 2);
    assert.equal(loaded.extensions.identity.redirects.old_entity, 'ent_alice');
    assert.equal(loaded.extensions.v1.migrated, true);
    assert.equal(validateCanonicalDocument(loaded).ok, true);
    assert.equal((await reloaded.store.loadRecordsByType('chat-1', 'fact')).length, 1);
    assert.equal((await reloaded.store.loadStory('chat-1', 'story-a')).length, 3);
    assert.equal((await reloaded.store.loadRecordsByCharacter('chat-1', alice.id)).some(record => record.id === secret.id), true);
    await kernel.dispose();
    await reloaded.kernel.dispose();
});

test('hybrid persistence isolates chats, supports chat switching and removes chat data cleanly', async () => {
    const factory = createFakeIndexedDBFactory();
    const adapter = new MemoryStorageAdapter();
    const { kernel, store } = await createHybridStore({ factory, adapter });
    const docA = createCanonicalDocument({ records: [makeFact('fact_a', 'Story A fact', 'story-a')], metadata: { chatId: 'chat-a' } }, { now: NOW });
    const docB = createCanonicalDocument({ records: [makeFact('fact_b', 'Story B fact', 'story-b')], metadata: { chatId: 'chat-b' } }, { now: NOW });
    await store.save('chat-a', docA, { now: NOW });
    await store.save('chat-b', docB, { now: NOW });
    store.setActiveChat('chat-a');
    assert.equal(store.getActiveChat(), 'chat-a');
    assert.equal((await store.load('chat-a', { now: NOW })).records[0].id, 'fact_a');
    assert.equal((await store.load('chat-b', { now: NOW })).records[0].id, 'fact_b');
    assert.deepEqual((await store.loadStory('chat-a', 'story-a')).map(record => record.id), ['fact_a']);
    assert.deepEqual(await store.loadStory('chat-a', 'story-b'), []);
    assert.deepEqual((await store.loadStory('chat-b', 'story-b')).map(record => record.id), ['fact_b']);
    await store.remove('chat-a');
    assert.equal(await store.has('chat-a'), false);
    assert.equal(await store.has('chat-b'), true);
    assert.equal((await store.load('chat-b', { now: NOW })).records[0].id, 'fact_b');
    assert.equal((await store.getSummary('chat-a')), null);
    await kernel.dispose();
});

test('hybrid persistence recovers from interrupted IndexedDB writes and corrupt portable metadata', async () => {
    const factory = createFakeIndexedDBFactory();
    const adapter = new MemoryStorageAdapter();
    const { kernel, store } = await createHybridStore({ factory, adapter, autoSnapshotEvery: 1 });
    const doc1 = createCanonicalDocument({
        records: [makeFact('fact_1', 'Version one')],
        metadata: { chatId: 'chat-recover' },
        extensions: { ingestion: { messages: { m1: { id: 'm1' } } } },
    }, { now: NOW });
    await store.save('chat-recover', doc1, { now: NOW, snapshot: true });
    const doc2 = createCanonicalDocument({
        records: [makeFact('fact_1', 'Version two')],
        metadata: { chatId: 'chat-recover' },
        extensions: { ingestion: { messages: { m1: { id: 'm1' }, m2: { id: 'm2' } } } },
    }, { now: NOW });
    factory.failNextWrite = true;
    await assert.rejects(() => store.save('chat-recover', doc2, { now: NOW + 1000 }), error => error.code === ErrorCodes.STORAGE_ERROR && error.details?.portableSaved === true);
    const portableAfterFailure = await adapter.read('hybridTest:canonical:chat-recover');
    assert.equal(portableAfterFailure.records[0].statement, 'Version two');
    const reloaded = await createHybridStore({ factory, adapter, autoSnapshotEvery: 1 });
    const recovered = await reloaded.store.loadWithRecovery('chat-recover', { now: NOW + 2000 });
    assert.equal(recovered.recovered, true);
    assert.equal(recovered.doc.records[0].statement, 'Version two');
    assert.equal(recovered.warnings.length >= 1, true);
    assert.equal(recovered.doc.extensions.ingestion.messages.m1.id, 'm1');
    await reloaded.store.save('chat-recover', recovered.doc, { now: NOW + 3000, snapshot: true });
    const healthy = await reloaded.store.loadWithRecovery('chat-recover', { now: NOW + 4000, useCache: false });
    assert.equal(healthy.recovered, false);
    assert.equal(healthy.source, 'hybrid');
    assert.equal(healthy.doc.extensions.ingestion.messages.m1.id, 'm1');

    await adapter.write('hybridTest:canonical:chat-recover', {
        format: 'nexus-canonical-portable',
        version: 2,
        schemaVersion: 1,
        records: [],
        metadata: {},
        extensions: {},
        integrity: { checksum: 'corrupt' },
        checksum: 'corrupt',
    });
    const fromSnapshot = await reloaded.store.loadWithRecovery('chat-recover', { now: NOW + 5000, useCache: false });
    assert.equal(fromSnapshot.recovered, true);
    assert.equal(fromSnapshot.source, 'mirror');
    assert.equal(fromSnapshot.recovered, true);
    assert.equal(fromSnapshot.doc.records[0].statement, 'Version two');
    assert.equal((await reloaded.store.validateStored('chat-recover', { now: NOW + 6000 })).ok, true);
    await kernel.dispose();
    await reloaded.kernel.dispose();
});

test('hybrid persistence detects IndexedDB summary corruption and recovers supporting state from snapshot', async () => {
    const factory = createFakeIndexedDBFactory();
    const adapter = new MemoryStorageAdapter();
    const { kernel, store, indexedDB } = await createHybridStore({ factory, adapter, autoSnapshotEvery: 1 });
    const doc = createCanonicalDocument({
        records: [makeFact('fact_1', 'Stable fact')],
        metadata: { chatId: 'chat-summary' },
        extensions: { ingestion: { messages: { m1: { id: 'm1' } } } },
    }, { now: NOW });
    await store.save('chat-summary', doc, { now: NOW, snapshot: true });
    const summary = await indexedDB.getState('chat:chat-summary:summary');
    await indexedDB.putState('chat:chat-summary:summary', { ...summary, checksum: 'corrupt' });
    const reloaded = await createHybridStore({ factory, adapter, autoSnapshotEvery: 1 });
    const recovered = await reloaded.store.loadWithRecovery('chat-summary', { now: NOW + 1000, useCache: false });
    assert.equal(recovered.recovered, true);
    assert.equal(recovered.source, 'snapshot-state');
    assert.equal(recovered.doc.extensions.ingestion.messages.m1.id, 'm1');
    assert.equal((await reloaded.store.validateStored('chat-summary', { now: NOW + 2000 })).ok, true);
    await kernel.dispose();
    await reloaded.kernel.dispose();
});

test('hybrid persistence supports snapshots, pruning, assets and large incremental loads', async () => {
    const factory = createFakeIndexedDBFactory();
    const adapter = new MemoryStorageAdapter();
    let metadataReads = 0;
    const countingAdapter = {
        async read(key) { metadataReads++; return adapter.read(key); },
        async write(key, value) { return adapter.write(key, value); },
        async remove(key) { return adapter.remove(key); },
        async keys() { return adapter.keys(); },
    };
    const { kernel, store } = await createHybridStore({ factory, adapter: countingAdapter, maxSnapshots: 2, autoSnapshotEvery: 1 });
    const records = [];
    for (let i = 0; i < 300; i++) records.push(makeFact(`fact_${i}`, `Fact number ${i}`, i % 2 === 0 ? 'story-a' : 'story-b'));
    const doc = createCanonicalDocument({ records, metadata: { chatId: 'chat-large' } }, { now: NOW });
    await store.save('chat-large', doc, { now: NOW, snapshot: true });
    await store.save('chat-large', doc, { now: NOW + 1000, snapshot: true });
    await store.save('chat-large', doc, { now: NOW + 2000, snapshot: true });
    const snapshots = await store.listSnapshots('chat-large');
    assert.equal(snapshots.length, 2);
    const snapshotDoc = await store.loadSnapshot('chat-large', snapshots[0].id, { now: NOW + 3000 });
    assert.equal(snapshotDoc.records.length, 300);
    assert.equal(await store.deleteSnapshot('chat-large', snapshots[0].id), true);
    assert.equal((await store.listSnapshots('chat-large')).length, 1);

    store.clearCache('chat-large');
    metadataReads = 0;
    const summary = await store.getSummary('chat-large');
    assert.equal(summary.recordCount, 300);
    assert.equal(metadataReads, 0);
    const facts = await store.loadRecordsByType('chat-large', 'fact');
    assert.equal(facts.length, 300);
    assert.equal(metadataReads, 1);
    const storyA = await store.loadStory('chat-large', 'story-a');
    assert.equal(storyA.length, 150);
    assert.equal(metadataReads, 1);
    const index = await store.rebuildIndexes('chat-large', doc, { now: NOW + 4000 });
    assert.equal(index.recordCount, 300);
    assert.equal((await store.queryIndex('chat-large', 'byType', 'fact')).length, 300);

    const assetKey = await store.putAsset('chat-large', 'map-1', { bytes: [1, 2, 3] }, { kind: 'map' });
    assert.equal(assetKey, 'chat:chat-large:asset:map-1');
    assert.deepEqual((await store.getAsset('chat-large', 'map-1')).data, { bytes: [1, 2, 3] });
    assert.equal((await store.listAssets('chat-large')).length, 1);
    await store.deleteAsset('chat-large', 'map-1');
    assert.equal(await store.getAsset('chat-large', 'map-1'), null);

    await store.putCache('chat-large', 'wiki', { entries: 3 });
    assert.deepEqual(await store.getCache('chat-large', 'wiki'), { entries: 3 });
    assert.equal((await store.listCaches('chat-large')).some(entry => entry.cacheKey === 'wiki'), true);
    await store.deleteCache('chat-large', 'wiki');
    assert.equal(await store.getCache('chat-large', 'wiki'), null);
    await kernel.dispose();
});

test('hybrid persistence module registers with IndexedDB and reports hybrid mode', async () => {
    const factory = createFakeIndexedDBFactory();
    const { kernel, store } = await createHybridStore({ factory });
    assert.equal(store instanceof CanonicalDocumentStore, true);
    assert.equal(store.hybrid, true);
    assert.equal(typeof store.createSnapshot, 'function');
    assert.equal(typeof store.rebuildIndexes, 'function');
    assert.equal(typeof store.loadRecordsByCharacter, 'function');
    await kernel.dispose();
});
