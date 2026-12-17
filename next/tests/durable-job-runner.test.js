import test from 'node:test';
import assert from 'node:assert/strict';
import { indexedDB } from 'fake-indexeddb';
import { IndexedDbMemoryStore } from '../src/persistence/indexeddb-memory-store.js';
import { DurableJobRunner } from '../src/application/jobs/durable-job-runner.js';

let sequence = 0;
function makeRunner(settings = {}) {
    sequence += 1;
    const store = new IndexedDbMemoryStore({ indexedDB, dbName: 'nexus-durable-runner-' + sequence });
    const runner = new DurableJobRunner({
        store,
        getSettings: () => ({ jobs: { concurrency: 2, maxRetries: 1, retryDelayMs: 100, maxBackoffMs: 1000, timeoutMs: 5000, maxCompletedJobs: 20, maxQueueLength: 20, ...settings } }),
        workerId: 'test-worker',
    });
    return { store, runner };
}

test('runs queued jobs and persists their completed result', async () => {
    const { store, runner } = makeRunner();
    runner.register('sample', async payload => ({ value: payload.value + 1 }));
    await runner.enqueue('story-a', 'sample', { value: 4 });
    const results = await runner.runAvailable('story-a');
    assert.equal(results.length, 1);
    assert.deepEqual(results[0].result, { value: 5 });
    const jobs = await store.listJobs('story-a');
    assert.equal(jobs[0].status, 'completed');
    assert.deepEqual(jobs[0].result.value, { value: 5 });
    await store.close();
});

test('retries a failed job according to configured policy', async () => {
    const { store, runner } = makeRunner({ maxRetries: 1 });
    let calls = 0;
    runner.register('flaky', async () => {
        calls += 1;
        if (calls === 1) throw new Error('temporary failure');
        return 'ok';
    });
    await runner.enqueue('story-a', 'flaky');
    const first = await runner.runNext('story-a');
    assert.equal(first.job.status, 'retrying');
    assert.equal(calls, 1);
    const second = await store.updateJob('story-a', first.job.id, { nextRunAt: 0, status: 'queued' });
    assert.equal(second.status, 'queued');
    const result = await runner.runNext('story-a');
    assert.equal(result.job.status, 'completed');
    assert.equal(calls, 2);
    await store.close();
});

test('does not run jobs from another story scope', async () => {
    const { store, runner } = makeRunner();
    runner.register('sample', async () => 'done');
    await runner.enqueue('story-a', 'sample');
    assert.equal(await runner.runNext('story-b'), null);
    const jobs = await store.listJobs('story-a');
    assert.equal(jobs[0].status, 'queued');
    await store.close();
});

test('cancelling a running job aborts its handler and keeps cancelled status', async () => {
    const { store, runner } = makeRunner();
    let startedResolve;
    const started = new Promise(resolve => { startedResolve = resolve; });
    runner.register('wait', async (_payload, context) => {
        startedResolve();
        return new Promise((resolve, reject) => {
            context.signal.addEventListener('abort', () => {
                const error = new Error('aborted');
                error.code = 'JOB_CANCELLED';
                reject(error);
            }, { once: true });
        });
    });
    const job = await runner.enqueue('story-a', 'wait');
    const running = runner.runNext('story-a');
    await started;
    await runner.cancel('story-a', job.id);
    const result = await running;
    assert.equal(result.cancelled, true);
    const saved = await store.listJobs('story-a');
    assert.equal(saved[0].status, 'cancelled');
    await store.close();
});
