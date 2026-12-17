import test from 'node:test';
import assert from 'node:assert/strict';
import { indexedDB } from 'fake-indexeddb';
import { IndexedDbMemoryStore } from '../src/persistence/indexeddb-memory-store.js';

let sequence = 0;
function makeStore() {
    sequence += 1;
    let time = 1000;
    const store = new IndexedDbMemoryStore({
        indexedDB,
        dbName: 'nexus-job-queue-test-' + sequence,
        now: () => time,
    });
    return { store, advance: ms => { time += ms; } };
}

test('jobs are queued, claimed atomically and completed within their chat scope', async () => {
    const { store } = makeStore();
    const queued = await store.enqueueJob('story-a', { id: 'job-1', type: 'extract', payload: { messageId: 'm1' } });
    assert.equal(queued.status, 'queued');
    const claimed = await store.claimNextJob('story-a', 'worker-a');
    assert.equal(claimed.status, 'running');
    assert.equal(claimed.leaseOwner, 'worker-a');
    assert.equal(await store.claimNextJob('story-a', 'worker-b'), null);
    await store.completeJob('story-a', 'job-1', { records: 2 });
    assert.equal((await store.listJobs('story-a'))[0].status, 'completed');
    assert.deepEqual((await store.listJobs('story-a'))[0].result, { records: 2 });
    assert.deepEqual(await store.listJobs('story-b'), []);
    await store.close();
});

test('expired worker leases allow a crashed job to be reclaimed', async () => {
    const { store, advance } = makeStore();
    await store.enqueueJob('story-a', { id: 'job-1', type: 'extract' });
    const first = await store.claimNextJob('story-a', 'worker-a', { leaseMs: 1000 });
    assert.equal(first.leaseOwner, 'worker-a');
    advance(1001);
    const second = await store.claimNextJob('story-a', 'worker-b', { leaseMs: 1000 });
    assert.equal(second.leaseOwner, 'worker-b');
    assert.equal(second.status, 'running');
    await store.close();
});

test('failed jobs use bounded exponential retry and eventually become failed', async () => {
    const { store, advance } = makeStore();
    await store.enqueueJob('story-a', { id: 'job-1', type: 'extract', maxRetries: 1 });
    await store.claimNextJob('story-a', 'worker-a');
    const retry = await store.failJob('story-a', 'job-1', new Error('temporary'), {
        baseDelayMs: 100,
        maxBackoffMs: 1000,
    });
    assert.equal(retry.status, 'retrying');
    assert.equal(await store.claimNextJob('story-a', 'worker-b'), null);
    advance(101);
    await store.claimNextJob('story-a', 'worker-b');
    const failed = await store.failJob('story-a', 'job-1', 'still broken');
    assert.equal(failed.status, 'failed');
    assert.equal(failed.attempts, 2);
    await store.close();
});

test('queue capacity and duplicate IDs are enforced', async () => {
    const { store } = makeStore();
    await store.enqueueJob('story-a', { id: 'job-1', type: 'extract' }, { maxQueueLength: 1 });
    await assert.rejects(
        store.enqueueJob('story-a', { id: 'job-2', type: 'extract' }, { maxQueueLength: 1 }),
        error => error.code === 'JOB_QUEUE_LIMIT',
    );
    await assert.rejects(
        store.enqueueJob('story-a', { id: 'job-1', type: 'extract' }, { maxQueueLength: 10 }),
        error => error.code === 'JOB_ID_COLLISION',
    );
    await store.close();
});

test('jobs can be cancelled and completed history is pruned to a configured bound', async () => {
    const { store } = makeStore();
    await store.enqueueJob('story-a', { id: 'job-1', type: 'a' });
    await store.enqueueJob('story-a', { id: 'job-2', type: 'b' });
    await store.enqueueJob('story-a', { id: 'job-3', type: 'c' });
    await store.cancelJob('story-a', 'job-1');
    await store.completeJob('story-a', 'job-2');
    await store.failJob('story-a', 'job-3', 'failed');
    const removed = await store.pruneCompletedJobs('story-a', 1);
    assert.equal(removed, 2);
    assert.equal((await store.listJobs('story-a')).length, 1);
    await store.close();
});
