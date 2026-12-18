import test from 'node:test';
import assert from 'node:assert/strict';
import { indexedDB } from 'fake-indexeddb';
import { IndexedDbMemoryStore } from '../src/persistence/indexeddb-memory-store.js';

let sequence = 0;
function makeStore(options = {}) {
    sequence += 1;
    return new IndexedDbMemoryStore({
        indexedDB,
        dbName: 'nexus-memory-next-test-' + sequence,
        now: (() => { let value = 1000; return () => value++; })(),
        ...options,
    });
}

test('documents are isolated by chat scope', async () => {
    const store = makeStore();
    await store.saveDocument('story-a', { records: [{ id: 'a1' }] });
    await store.saveDocument('story-b', { records: [{ id: 'b1' }] });
    assert.deepEqual(await store.loadDocument('story-a'), { records: [{ id: 'a1' }] });
    assert.deepEqual(await store.loadDocument('story-b'), { records: [{ id: 'b1' }] });
    assert.equal(await store.loadDocument('story-c'), null);
    await store.close();
});

test('snapshots are bounded and the newest valid snapshot can recover a document', async () => {
    const store = makeStore({ maxSnapshots: 2 });
    await store.saveDocument('story-a', { revisionText: 'one' }, { revision: 1 });
    await store.saveDocument('story-a', { revisionText: 'two' }, { revision: 2 });
    await store.saveDocument('story-a', { revisionText: 'three' }, { revision: 3 });
    assert.equal((await store.listSnapshots('story-a')).length, 2);

    const database = await store.open();
    const transaction = database.transaction(['documents'], 'readwrite');
    transaction.objectStore('documents').put({
        format: 'nexus-memory-next-document',
        version: 1,
        scopeId: 'story-a',
        revision: 99,
        savedAt: 9999,
        checksum: 'bad-checksum',
        payload: { revisionText: 'corrupted' },
    }, 'story-a');
    await new Promise((resolve, reject) => {
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
    });
    await assert.rejects(store.loadDocument('story-a'), error => error.code === 'MEMORY_INTEGRITY_FAILURE');
    assert.equal(await store.restoreLatestSnapshot('story-a'), true);
    assert.deepEqual(await store.loadDocument('story-a'), { revisionText: 'three' });
    await store.close();
});

test('asset reads are scoped and deletion does not affect another story', async () => {
    const store = makeStore();
    await store.putAsset('story-a', 'avatar-1', { mimeType: 'image/png', data: new Uint8Array([1, 2, 3]) });
    await store.putAsset('story-b', 'avatar-1', { mimeType: 'image/png', data: new Uint8Array([4, 5, 6]) });
    assert.equal((await store.listAssets('story-a'))[0].data[0], 1);
    assert.equal((await store.listAssets('story-b'))[0].data[0], 4);
    await store.deleteAsset('story-a', 'avatar-1');
    assert.deepEqual(await store.listAssets('story-a'), []);
    assert.equal((await store.listAssets('story-b')).length, 1);
    await store.close();
});

test('empty scope IDs are rejected instead of falling back to a shared bucket', async () => {
    const store = makeStore();
    await assert.rejects(store.saveDocument('', { records: [] }), /non-empty chat scope ID/);
    await store.close();
});

test('asset storage enforces per-asset and per-chat quotas, including replacement accounting', async () => {
    const store = makeStore({ maxAssetBytes: 4, maxTotalAssetBytes: 5 });
    await store.putAsset('story-a', 'one', { mimeType: 'image/png', data: new Uint8Array([1, 2, 3, 4]) });
    await assert.rejects(store.putAsset('story-a', 'two', { mimeType: 'image/png', data: new Uint8Array([5, 6]) }), /per-chat storage quota/);
    await assert.rejects(store.putAsset('story-a', 'large', { mimeType: 'image/png', data: new Uint8Array([1, 2, 3, 4, 5]) }), /per-asset storage limit/);
    await store.putAsset('story-a', 'one', { mimeType: 'image/png', data: new Uint8Array([9, 8]) });
    await store.putAsset('story-a', 'two', { mimeType: 'image/png', data: new Uint8Array([5, 6, 7]) });
    assert.equal((await store.listAssets('story-a')).length, 2);
    await store.close();
});


test('current-chat workspace reset removes only that scope across every data store', async () => {
    const store = makeStore();
    await store.saveDocument('story-a', { records: [{ id: 'a' }] }, { revision: 1, snapshot: true });
    await store.saveDocument('story-b', { records: [{ id: 'b' }] }, { revision: 1, snapshot: true });
    await store.putAsset('story-a', 'portrait-a', { kind: 'avatar', data: new Uint8Array([1, 2]) });
    await store.putAsset('story-b', 'portrait-b', { kind: 'avatar', data: new Uint8Array([3, 4]) });
    const database = await store.open();
    const tx = database.transaction(['jobs', 'metadata'], 'readwrite');
    tx.objectStore('jobs').put({ id: 'job-a', scopeId: 'story-a', status: 'queued' }, 'story-a:job-a');
    tx.objectStore('jobs').put({ id: 'job-b', scopeId: 'story-b', status: 'queued' }, 'story-b:job-b');
    tx.objectStore('metadata').put({ scopeId: 'story-a', kind: 'engine-state' }, 'story-a:engine:scene');
    tx.objectStore('metadata').put({ scopeId: 'story-b', kind: 'engine-state' }, 'story-b:engine:scene');
    await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
    });
    const result = await store.clearWorkspaceData({ scopeId: 'story-a' });
    assert.equal(result.counts.documents, 1);
    assert.equal(result.counts.snapshots, 1);
    assert.equal(result.counts.assets, 1);
    assert.equal(result.counts.jobs, 1);
    assert.equal(result.counts.metadata, 1);
    assert.equal(await store.loadDocument('story-a'), null);
    assert.deepEqual(await store.listAssets('story-a'), []);
    assert.deepEqual(await store.loadDocument('story-b'), { records: [{ id: 'b' }] });
    assert.equal((await store.listAssets('story-b')).length, 1);
    assert.equal((await store.listSnapshots('story-b')).length, 1);
    assert.equal((await store.listJobs('story-b')).length, 1);
    await store.close();
});

test('all-stories workspace reset removes all chat data but leaves the database usable', async () => {
    const store = makeStore();
    await store.saveDocument('story-a', { records: [{ id: 'a' }] }, { revision: 1, snapshot: true });
    await store.saveDocument('story-b', { records: [{ id: 'b' }] }, { revision: 1, snapshot: true });
    await store.putAsset('story-a', 'portrait-a', { kind: 'avatar', data: new Uint8Array([1]) });
    const result = await store.clearWorkspaceData();
    assert.equal(result.scopeCount, 2);
    assert.equal(result.counts.documents, 2);
    assert.equal(result.counts.snapshots, 2);
    assert.equal(result.counts.assets, 1);
    assert.equal(result.total, 5);
    assert.equal(await store.loadDocument('story-a'), null);
    assert.equal(await store.loadDocument('story-b'), null);
    assert.deepEqual(await store.listAssets('story-a'), []);
    await store.saveDocument('story-c', { records: [] });
    assert.deepEqual(await store.loadDocument('story-c'), { records: [] });
    await store.close();
});
