import test from 'node:test';
import assert from 'node:assert/strict';
import { NexusKernel } from '../core/kernel.js';
import { createLogger } from '../core/logger.js';
import { ErrorCodes } from '../core/errors.js';
import {
    createCanonicalDocument,
    createCanonicalModelModule,
    createRecord,
} from '../domain/canonical/index.js';
import { MemoryStorageAdapter } from '../persistence/storage.js';
import { IndexedDBAdapter } from '../persistence/indexeddb.js';
import { createFakeIndexedDBFactory } from './helpers/fake-indexeddb.js';
import { CanonicalDocumentStore, createCanonicalPersistenceModule } from '../persistence/canonical-store.js';

const NOW = Date.UTC(2026, 0, 1, 0, 0, 0);
const silentLogger = () => createLogger({ name: 'persistence-test', level: 'silent' });

function storyScope(storyId = 'story-a') {
    return { kind: 'story', id: storyId, label: storyId, metadata: { owner: storyId, shared: false } };
}

function makeFact(id, statement) {
    return createRecord('fact', {
        id,
        statement,
        scope: storyScope(),
        sourceEvidence: [{ kind: 'direct_statement', ref: `message:${id}`, messageId: id, excerpt: statement, confidence: 0.8 }],
        confidence: 0.8,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
    }, { now: NOW });
}

async function createStore(adapter = new MemoryStorageAdapter(), indexedDB = null) {
    const kernel = new NexusKernel({ logger: silentLogger() });
    kernel.register(createCanonicalModelModule());
    kernel.register(createCanonicalPersistenceModule({ adapter, indexedDB, namespace: 'testNs' }));
    await kernel.boot();
    return { kernel, store: kernel.getService('persistence.canonical'), adapter };
}

test('canonical document store saves, loads, updates, lists and removes documents', async () => {
    const { kernel, store } = await createStore();
    const doc = createCanonicalDocument({ records: [makeFact('fact_1', 'The gate is open')] }, { now: NOW });
    const saved = await store.save('chat-1', doc, { now: NOW });
    assert.equal(saved.records.length, 1);
    assert.equal(await store.has('chat-1'), true);
    assert.deepEqual(await store.listChatIds(), ['chat-1']);
    const loaded = await store.load('chat-1', { now: NOW });
    assert.equal(loaded.records[0].statement, 'The gate is open');
    const metadata = await store.getMetadata('chat-1', { now: NOW });
    assert.equal(metadata.valid, true);
    assert.equal(metadata.recordCount, 1);
    assert.equal(metadata.schemaVersion, 1);
    assert.equal((await store.validateStored('chat-1', { now: NOW })).ok, true);

    const updated = await store.update('chat-1', current => {
        current.records.push(makeFact('fact_2', 'The gate is closed'));
        return current;
    }, { now: NOW + 1000 });
    assert.equal(updated.records.length, 2);
    assert.equal((await store.load('chat-1', { now: NOW + 1000 })).records.length, 2);

    await store.remove('chat-1');
    assert.equal(await store.has('chat-1'), false);
    assert.deepEqual(await store.listChatIds(), []);
    await kernel.dispose();
});

test('canonical document store recovers from corrupt primary using backup', async () => {
    const adapter = new MemoryStorageAdapter();
    const { kernel, store } = await createStore(adapter);
    const doc1 = createCanonicalDocument({ records: [makeFact('fact_1', 'First version')] }, { now: NOW });
    const doc2 = createCanonicalDocument({ records: [makeFact('fact_1', 'Second version')] }, { now: NOW });
    await store.save('chat-backup', doc1, { now: NOW });
    await store.save('chat-backup', doc2, { now: NOW + 1000 });
    await adapter.write('testNs:canonical:chat-backup', {
        format: 'nexus-canonical',
        version: 1,
        checksum: 'corrupt',
        document: { schemaVersion: 1, records: [] },
    });
    const recovered = await store.loadWithRecovery('chat-backup', { now: NOW + 2000 });
    assert.equal(recovered.recovered, true);
    assert.equal(recovered.source, 'backup');
    assert.equal(recovered.doc.records[0].statement, 'First version');
    assert.equal(recovered.warnings.length >= 1, true);
    assert.equal((await store.validateStored('chat-backup', { now: NOW + 2000 })).ok, true);
    await kernel.dispose();
});

test('canonical document store restores previous document when a write fails', async () => {
    const base = new MemoryStorageAdapter();
    let failNext = false;
    const adapter = {
        async read(key) { return base.read(key); },
        async write(key, value) {
            if (failNext && key === 'testNs:canonical:chat-fail') {
                failNext = false;
                throw new Error('simulated write failure');
            }
            return base.write(key, value);
        },
        async remove(key) { return base.remove(key); },
        async keys() { return base.keys(); },
    };
    const { kernel, store } = await createStore(adapter);
    const doc1 = createCanonicalDocument({ records: [makeFact('fact_1', 'Stable version')] }, { now: NOW });
    const doc2 = createCanonicalDocument({ records: [makeFact('fact_1', 'Failed version')] }, { now: NOW });
    await store.save('chat-fail', doc1, { now: NOW });
    failNext = true;
    await assert.rejects(() => store.save('chat-fail', doc2, { now: NOW + 1000 }), error => error.code === ErrorCodes.STORAGE_ERROR);
    const loaded = await store.load('chat-fail', { now: NOW + 2000 });
    assert.equal(loaded.records[0].statement, 'Stable version');
    await kernel.dispose();
});

test('canonical document store loads legacy raw documents and rejects invalid saves', async () => {
    const adapter = new MemoryStorageAdapter();
    const { kernel, store } = await createStore(adapter);
    const raw = createCanonicalDocument({ records: [makeFact('fact_legacy', 'Legacy raw document')] }, { now: NOW });
    await adapter.write('testNs:canonical:chat-legacy', raw);
    const loaded = await store.load('chat-legacy', { now: NOW });
    assert.equal(loaded.records[0].statement, 'Legacy raw document');
    await assert.rejects(() => store.save('chat-invalid', { schemaVersion: 1, records: [{ type: 'fact' }] }, { now: NOW }), error => error.code === ErrorCodes.VALIDATION_ERROR);
    await kernel.dispose();
});

test('canonical persistence module registers its service', async () => {
    const { kernel, store } = await createStore();
    assert.equal(store instanceof CanonicalDocumentStore, true);
    assert.equal(typeof store.save, 'function');
    assert.equal(typeof store.loadWithRecovery, 'function');
    assert.equal(typeof store.restoreBackup, 'function');
    await kernel.dispose();
});


test('canonical records recover from the durable IndexedDB mirror when chat metadata is missing', async () => {
    const adapter = new MemoryStorageAdapter();
    const factory = createFakeIndexedDBFactory();
    const indexedDB = new IndexedDBAdapter({ dbName: 'canonical-mirror-test', version: 1, indexedDB: factory, clock: () => NOW, logger: silentLogger() });
    const { kernel, store } = await createStore(adapter, indexedDB);
    const doc = createCanonicalDocument({ records: [makeFact('fact_mirror', 'A mirrored fact survives restart')] }, { now: NOW });
    await store.save('chat-mirror', doc, { now: NOW });
    await adapter.remove('testNs:canonical:chat-mirror');
    store._cache.clear();
    const recovered = await store.loadWithRecovery('chat-mirror', { now: NOW + 1000, useCache: false });
    assert.equal(recovered.source, 'mirror');
    assert.equal(recovered.recovered, true);
    assert.equal(recovered.doc.records[0].statement, 'A mirrored fact survives restart');
    assert.ok(await adapter.read('testNs:canonical:chat-mirror'));
    await kernel.dispose();
});
