import test from 'node:test';
import assert from 'node:assert/strict';
import { NexusKernel } from '../core/kernel.js';
import { createLogger } from '../core/logger.js';
import { createEventBus } from '../core/events.js';
import { sleep } from '../core/async.js';
import { createMemoryDomainModule } from '../domain/memory.js';
import { createCanonicalModelModule, listRecordsByType } from '../domain/canonical/index.js';
import { createEntityIdentityModule } from '../domain/identity/index.js';
import { createIngestionModule } from '../ingestion/index.js';
import { createWkwModule } from '../wkw/index.js';
import { createEpistemicModule } from '../epistemic/index.js';
import { createTemporalModule } from '../temporal/index.js';
import { createSceneModule } from '../scene/index.js';
import { createReconciliationModule } from '../reconciliation/reconciliation-service.js';
import { createViewsModule } from '../views/index.js';
import { MemoryStorageAdapter } from '../persistence/storage.js';
import { IndexedDBAdapter } from '../persistence/indexeddb.js';
import { createCanonicalPersistenceModule } from '../persistence/canonical-store.js';
import { JobScheduler, createJobsModule } from '../jobs/job-scheduler.js';
import { createJobHandlersModule } from '../jobs/job-handlers.js';
import { createFakeIndexedDBFactory } from './helpers/fake-indexeddb.js';

const NOW = Date.UTC(2026, 0, 1, 0, 0, 0);
const silentLogger = () => createLogger({ name: 'jobs-phase2-test', level: 'silent' });

function makeScheduler(options = {}) {
    const events = createEventBus({ logger: silentLogger() });
    const scheduler = new JobScheduler({
        adapter: options.adapter || new MemoryStorageAdapter(),
        namespace: options.namespace || 'jobsPhase2',
        logger: silentLogger(),
        events,
        clock: options.clock || Date.now,
        concurrency: options.concurrency ?? 1,
        maxRetries: options.maxRetries ?? 0,
        retryDelayMs: options.retryDelayMs ?? 0,
        maxBackoffMs: options.maxBackoffMs ?? 5,
        jobTimeoutMs: options.jobTimeoutMs ?? 0,
        maxCompletedJobs: options.maxCompletedJobs ?? 200,
        defaultDebounceMs: options.defaultDebounceMs ?? 15000,
    });
    return { scheduler, events };
}

test('job scheduler enforces dependencies and ordering keys', async () => {
    const { scheduler } = makeScheduler({ concurrency: 2 });
    const order = [];
    scheduler.registerHandler('step', async ({ payload }) => {
        order.push(payload.id);
        return payload.id;
    });
    const first = await scheduler.enqueue('step', { id: 'first' });
    const second = await scheduler.enqueue('step', { id: 'second' }, { dependsOn: [first.id] });
    await scheduler.start();
    await scheduler.waitForIdle({ timeoutMs: 1000 });
    assert.deepEqual(order, ['first', 'second']);
    assert.equal(scheduler.getJob(second.id).status, 'completed');

    let active = 0;
    let maxActive = 0;
    scheduler.registerHandler('serial', async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        await sleep(10);
        active--;
        return 'ok';
    });
    await scheduler.enqueue('serial', { id: 'a' }, { orderingKey: 'same-key' });
    await scheduler.enqueue('serial', { id: 'b' }, { orderingKey: 'same-key' });
    await scheduler.waitForIdle({ timeoutMs: 2000 });
    assert.equal(maxActive, 1);

    scheduler.registerHandler('fail', async () => { throw new Error('boom'); });
    const failed = await scheduler.enqueue('fail', {});
    const dependent = await scheduler.enqueue('step', { id: 'blocked' }, { dependsOn: [failed.id] });
    await scheduler.waitForIdle({ timeoutMs: 1000 });
    assert.equal(scheduler.getJob(failed.id).status, 'failed');
    assert.equal(scheduler.getJob(dependent.id).status, 'failed');
    assert.match(scheduler.getJob(dependent.id).lastError, /dependency/);
    await scheduler.dispose();
});

test('job scheduler persists checkpoints and resumes retried jobs', async () => {
    const { scheduler } = makeScheduler({ maxRetries: 1, retryDelayMs: 0 });
    let attempts = 0;
    scheduler.registerHandler('resumable', async ({ job, updateCheckpoint }) => {
        attempts++;
        if (attempts === 1) {
            await updateCheckpoint({ step: 1 });
            throw new Error('interrupted');
        }
        assert.equal(job.checkpoint.step, 1);
        await updateCheckpoint({ step: 2 });
        return 'resumed';
    });
    await scheduler.start();
    const job = await scheduler.enqueue('resumable', {}, { resumable: true });
    const completed = await scheduler.waitForJob(job.id, { timeoutMs: 1000 });
    assert.equal(completed.status, 'completed');
    assert.equal(completed.result, 'resumed');
    assert.equal(completed.attempts, 2);
    assert.equal(completed.checkpoint.step, 2);
    await scheduler.dispose();
});

test('job scheduler discards stale asynchronous results after chat changes', async () => {
    const { scheduler } = makeScheduler({ concurrency: 1, maxRetries: 0 });
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    scheduler.registerHandler('stale-work', async () => {
        await gate;
        return 'stale-result';
    });
    await scheduler.start();
    const running = await scheduler.enqueue('stale-work', { chatId: 'chat-1' }, { scopeKey: 'chat-1' });
    const queued = await scheduler.enqueue('stale-work', { chatId: 'chat-1' }, { scopeKey: 'chat-1' });
    for (let i = 0; i < 50; i++) {
        if (scheduler.getJob(running.id)?.status === 'running') break;
        await sleep(1);
    }
    const change = await scheduler.handleChatChange('chat-1');
    assert.equal(change.cancelled, 2);
    release();
    const cancelled = await scheduler.waitForJob(running.id, { timeoutMs: 1000 });
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.result, null);
    assert.equal(scheduler.getJob(queued.id).status, 'cancelled');
    await scheduler.dispose();
});

test('job scheduler prevents overlapping WKW extraction and supports configurable debounce', async () => {
    const { scheduler } = makeScheduler({ concurrency: 2, defaultDebounceMs: 15000 });
    let active = 0;
    let maxActive = 0;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    scheduler.registerHandler('wkw.extract', async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        await gate;
        active--;
        return 'done';
    });
    await scheduler.start();
    const first = await scheduler.enqueue('wkw.extract', { chatId: 'chat-1' }, { dedupeKey: 'wkw:chat-1', orderingKey: 'wkw:chat-1', scopeKey: 'chat-1' });
    const duplicate = await scheduler.enqueue('wkw.extract', { chatId: 'chat-1' }, { dedupeKey: 'wkw:chat-1', orderingKey: 'wkw:chat-1', scopeKey: 'chat-1' });
    assert.equal(duplicate.id, first.id);
    const second = await scheduler.enqueue('wkw.extract', { chatId: 'chat-1', second: true }, { dedupeKey: 'wkw:chat-1:second', orderingKey: 'wkw:chat-1', scopeKey: 'chat-1' });
    for (let i = 0; i < 50; i++) {
        if (scheduler.getJob(first.id)?.status === 'running') break;
        await sleep(1);
    }
    assert.equal(scheduler.getJob(second.id).status, 'queued');
    release();
    await scheduler.waitForIdle({ timeoutMs: 1000 });
    assert.equal(maxActive, 1);
    assert.equal(scheduler.getJob(first.id).status, 'completed');
    assert.equal(scheduler.getJob(second.id).status, 'completed');

    const scheduled = scheduler.debounceJob('wkw.extract', { chatId: 'chat-2' }, { scopeKey: 'chat-2', dedupeKey: 'wkw:chat-2' });
    assert.equal(scheduled.delayMs, 15000);
    assert.equal(scheduler.listDebounced().length, 1);
    assert.equal(scheduler.listDebounced()[0].key, 'wkw:chat-2');
    assert.equal(scheduler.cancelDebounced('wkw:chat-2'), true);
    assert.equal(scheduler.listDebounced().length, 0);

    const quick = scheduler.debounceJob('wkw.extract', { chatId: 'chat-3' }, { scopeKey: 'chat-3', dedupeKey: 'wkw:chat-3', delayMs: 20 });
    assert.equal(quick.delayMs, 20);
    await sleep(10);
    scheduler.debounceJob('wkw.extract', { chatId: 'chat-3' }, { scopeKey: 'chat-3', dedupeKey: 'wkw:chat-3', delayMs: 20 });
    await sleep(10);
    assert.equal(scheduler.listDebounced().length, 1);
    await sleep(30);
    await scheduler.waitForIdle({ timeoutMs: 1000 });
    assert.equal(scheduler.listDebounced().length, 0);
    assert.equal(scheduler.listJobs({ type: 'wkw.extract' }).some(job => job.dedupeKey === 'wkw:chat-3' && job.status === 'completed'), true);
    await scheduler.dispose();
});

test('job scheduler reports progress and cleans up on chat change, cleanup and reset', async () => {
    const { scheduler } = makeScheduler({ concurrency: 1, maxRetries: 0 });
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    scheduler.registerHandler('progress', async ({ updateProgress }) => {
        await updateProgress(25);
        await gate;
        await updateProgress(100);
        return 'done';
    });
    await scheduler.start();
    const job = await scheduler.enqueue('progress', { chatId: 'chat-p' }, { scopeKey: 'chat-p' });
    for (let i = 0; i < 50; i++) {
        if (scheduler.getJob(job.id)?.progress === 25) break;
        await sleep(1);
    }
    assert.equal(scheduler.getJob(job.id).progress, 25);
    release();
    const completed = await scheduler.waitForJob(job.id, { timeoutMs: 1000 });
    assert.equal(completed.progress, 100);
    assert.equal(completed.status, 'completed');

    scheduler.registerHandler('hold', async ({ signal }) => {
        await sleep(1000, signal);
        return 'late';
    });
    const chat1 = await scheduler.enqueue('hold', { chatId: 'chat-1' }, { scopeKey: 'chat-1' });
    const chat2 = await scheduler.enqueue('hold', { chatId: 'chat-2' }, { scopeKey: 'chat-2' });
    scheduler.debounceJob('wkw.extract', { chatId: 'chat-1' }, { scopeKey: 'chat-1', dedupeKey: 'wkw:chat-1' });
    scheduler.debounceJob('wkw.extract', { chatId: 'chat-2' }, { scopeKey: 'chat-2', dedupeKey: 'wkw:chat-2' });
    for (let i = 0; i < 50; i++) {
        if (scheduler.getJob(chat1.id)?.status === 'running') break;
        await sleep(1);
    }
    const change = await scheduler.handleChatChange('chat-1');
    assert.equal(change.cancelled, 1);
    assert.equal(change.clearedDebounced, 1);
    assert.equal(scheduler.listDebounced().some(entry => entry.key === 'wkw:chat-2'), true);
    scheduler.cancelDebounced('wkw:chat-2');
    await scheduler.cancel(chat2.id, 'test cleanup');
    await scheduler.waitForIdle({ timeoutMs: 1000 });
    assert.equal(scheduler.getJob(chat1.id).status, 'cancelled');
    assert.equal(scheduler.getJob(chat2.id).status, 'cancelled');

    const cleanup = await scheduler.cleanup({ cancelAll: true, reason: 'disable' });
    assert.equal(cleanup.cancelled, 0);
    assert.equal(scheduler.listDebounced().length, 0);
    await scheduler.reset();
    assert.equal(scheduler.getStats().total, 0);
    await scheduler.dispose();
});

test('job scheduler bounds completed job history for mobile resource efficiency', async () => {
    const { scheduler } = makeScheduler({ concurrency: 1, maxCompletedJobs: 2 });
    scheduler.registerHandler('quick', async ({ payload }) => payload.i);
    await scheduler.start();
    for (let i = 0; i < 5; i++) await scheduler.enqueue('quick', { i });
    await scheduler.waitForIdle({ timeoutMs: 2000 });
    assert.equal(scheduler.listJobs().length, 2);
    assert.equal(scheduler.getStats().completed, 2);
    await scheduler.dispose();
});

test('built-in handlers support recap generation, indexing, maintenance and WKW debounce scheduling', async () => {
    const factory = createFakeIndexedDBFactory();
    const indexedDB = new IndexedDBAdapter({ dbName: 'nexusMemoryV2Phase2', version: 1, indexedDB: factory, logger: silentLogger(), clock: () => NOW });
    const kernel = new NexusKernel({ logger: silentLogger() });
    kernel.register(createMemoryDomainModule());
    kernel.register(createCanonicalModelModule());
    kernel.register(createEntityIdentityModule());
    kernel.register(createCanonicalPersistenceModule({ adapter: new MemoryStorageAdapter(), indexedDB, namespace: 'phase2', maxSnapshots: 2, autoSnapshotEvery: 1 }));
    kernel.register(createJobsModule({ adapter: indexedDB, namespace: 'phase2', concurrency: 1, maxRetries: 0, retryDelayMs: 0 }));
    kernel.register(createIngestionModule());
    kernel.register(createWkwModule());
    kernel.register(createEpistemicModule());
    kernel.register(createTemporalModule());
    kernel.register(createSceneModule());
    kernel.register(createReconciliationModule());
    kernel.register(createViewsModule());
    kernel.register(createJobHandlersModule());
    await kernel.boot();
    const jobs = kernel.getService('jobs.service');
    const handlers = kernel.getService('jobs.handlers');
    const store = kernel.getService('persistence.canonical');
    const views = kernel.getService('views.service');
    assert.equal(store.hybrid, true);
    assert.equal(handlers.handlers.includes('recap.generate'), true);
    assert.equal(handlers.handlers.includes('indexing.rebuild'), true);
    assert.equal(handlers.handlers.includes('maintenance.run'), true);

    const ingest = await jobs.enqueue('ingestion.ingestChat', {
        chatId: 'story-a',
        storyId: 'story-a',
        snapshot: { chatId: 'story-a', messages: [{ id: 'm1', name: 'Alice', is_user: false, mes: 'Alice opened the gate.' }] },
        now: NOW,
    });
    assert.equal((await jobs.waitForJob(ingest.id, { timeoutMs: 2000 })).status, 'completed');

    const recap = await jobs.enqueue('recap.generate', { chatId: 'story-a', storyId: 'story-a', sequence: 1, now: NOW + 1000 });
    const recapResult = await jobs.waitForJob(recap.id, { timeoutMs: 2000 });
    assert.equal(recapResult.status, 'completed');
    assert.equal(typeof recapResult.result.recapId, 'string');
    const doc = await store.load('story-a', { now: NOW + 1000 });
    assert.equal(listRecordsByType(doc, 'recap').some(record => record.id === recapResult.result.recapId), true);
    assert.equal(views.getView(doc, 'rolling_recaps', { storyId: 'story-a' }).sections.recaps.some(entry => entry.recordId === recapResult.result.recapId), true);

    const indexing = await jobs.enqueue('indexing.rebuild', { chatId: 'story-a', now: NOW + 2000 });
    const indexingResult = await jobs.waitForJob(indexing.id, { timeoutMs: 2000 });
    assert.equal(indexingResult.status, 'completed');
    assert.equal(indexingResult.result.ok, true);
    assert.equal(indexingResult.result.recordCount >= 2, true);

    const maintenance = await jobs.enqueue('maintenance.run', { chatId: 'story-a', maxSnapshots: 1, olderThanMs: 0 });
    const maintenanceResult = await jobs.waitForJob(maintenance.id, { timeoutMs: 2000 });
    assert.equal(maintenanceResult.status, 'completed');
    assert.equal(typeof maintenanceResult.result.prunedSnapshots, 'number');
    assert.equal(typeof maintenanceResult.result.clearedJobs, 'number');

    const scheduled = handlers.scheduleWkwExtraction({ chatId: 'story-a', messages: [] });
    assert.equal(scheduled.delayMs, 15000);
    assert.equal(scheduled.key, 'wkw:story-a');
    assert.equal(jobs.listDebounced().length, 1);
    jobs.cancelDebounced('wkw:story-a');
    assert.equal(jobs.listDebounced().length, 0);

    const persistedJobState = await indexedDB.getState('phase2:jobs:state');
    assert.ok(persistedJobState);
    assert.equal(jobs.getStats().failed, 0);
    await kernel.dispose();
});

test('kernel dispose cleans up active jobs and debounced timers', async () => {
    const kernel = new NexusKernel({ logger: silentLogger() });
    kernel.register(createMemoryDomainModule());
    kernel.register(createCanonicalModelModule());
    kernel.register(createEntityIdentityModule());
    kernel.register(createCanonicalPersistenceModule({ adapter: new MemoryStorageAdapter(), namespace: 'disposeTest' }));
    kernel.register(createJobsModule({ adapter: new MemoryStorageAdapter(), namespace: 'disposeTest', concurrency: 1, maxRetries: 0 }));
    kernel.register(createIngestionModule());
    kernel.register(createWkwModule());
    kernel.register(createEpistemicModule());
    kernel.register(createTemporalModule());
    kernel.register(createSceneModule());
    kernel.register(createReconciliationModule());
    kernel.register(createViewsModule());
    kernel.register(createJobHandlersModule());
    await kernel.boot();
    const jobs = kernel.getService('jobs.service');
    jobs.registerHandler('hold', async ({ signal }) => {
        await sleep(1000, signal);
        return 'late';
    });
    const job = await jobs.enqueue('hold', { chatId: 'chat-dispose' }, { scopeKey: 'chat-dispose' });
    jobs.debounceJob('wkw.extract', { chatId: 'chat-dispose' }, { scopeKey: 'chat-dispose', dedupeKey: 'wkw:chat-dispose' });
    for (let i = 0; i < 50; i++) {
        if (jobs.getJob(job.id)?.status === 'running') break;
        await sleep(1);
    }
    await kernel.dispose();
    assert.equal(jobs.getJob(job.id).status, 'cancelled');
    assert.equal(jobs.listDebounced().length, 0);
});


test('kernel can reinitialize jobs after dispose and reset', async () => {
    const kernel = new NexusKernel({ logger: silentLogger() });
    kernel.register(createMemoryDomainModule());
    kernel.register(createCanonicalModelModule());
    kernel.register(createEntityIdentityModule());
    kernel.register(createCanonicalPersistenceModule({ adapter: new MemoryStorageAdapter(), namespace: 'reinitTest' }));
    kernel.register(createJobsModule({ adapter: new MemoryStorageAdapter(), namespace: 'reinitTest', concurrency: 1, maxRetries: 0 }));
    kernel.register(createIngestionModule());
    kernel.register(createWkwModule());
    kernel.register(createEpistemicModule());
    kernel.register(createTemporalModule());
    kernel.register(createSceneModule());
    kernel.register(createReconciliationModule());
    kernel.register(createViewsModule());
    kernel.register(createJobHandlersModule());
    await kernel.boot();
    const firstJobs = kernel.getService('jobs.service');
    assert.equal(firstJobs.getStats().started, true);
    await kernel.dispose();
    await kernel.reset();
    await kernel.boot();
    const secondJobs = kernel.getService('jobs.service');
    assert.notEqual(secondJobs, firstJobs);
    assert.equal(secondJobs.getStats().started, true);
    assert.equal(secondJobs.listHandlers().includes('recap.generate'), true);
    assert.equal(secondJobs.listHandlers().includes('maintenance.run'), true);
    await kernel.dispose();
});
