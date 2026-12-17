import test from 'node:test';
import assert from 'node:assert/strict';
import { NexusKernel } from '../core/kernel.js';
import { createLogger } from '../core/logger.js';
import { createEventBus } from '../core/events.js';
import { sleep } from '../core/async.js';
import { ErrorCodes } from '../core/errors.js';
import { createMemoryDomainModule } from '../domain/memory.js';
import { createCanonicalModelModule, getRecordById, listRecordsByType } from '../domain/canonical/index.js';
import { createEntityIdentityModule } from '../domain/identity/index.js';
import { createIngestionModule } from '../ingestion/index.js';
import { buildEvidence } from '../ingestion/evidence.js';
import { createWkwModule } from '../wkw/index.js';
import { createEpistemicModule } from '../epistemic/index.js';
import { createTemporalModule } from '../temporal/index.js';
import { createSceneModule } from '../scene/index.js';
import { createReconciliationModule } from '../reconciliation/reconciliation-service.js';
import { createViewsModule } from '../views/index.js';
import { MemoryStorageAdapter } from '../persistence/storage.js';
import { createCanonicalPersistenceModule } from '../persistence/canonical-store.js';
import { JobStore } from '../jobs/job-store.js';
import { JobScheduler, createJobsModule } from '../jobs/job-scheduler.js';
import { createJobHandlersModule } from '../jobs/job-handlers.js';

const NOW = Date.UTC(2026, 0, 1, 0, 0, 0);
const silentLogger = () => createLogger({ name: 'jobs-test', level: 'silent' });

function makeScheduler(options = {}) {
    const events = createEventBus({ logger: silentLogger() });
    const scheduler = new JobScheduler({
        adapter: options.adapter || new MemoryStorageAdapter(),
        namespace: options.namespace || 'jobsTest',
        logger: silentLogger(),
        events,
        clock: options.clock || Date.now,
        concurrency: options.concurrency ?? 1,
        maxRetries: options.maxRetries ?? 0,
        retryDelayMs: options.retryDelayMs ?? 0,
        maxBackoffMs: options.maxBackoffMs ?? 5,
        jobTimeoutMs: options.jobTimeoutMs ?? 0,
    });
    return { scheduler, events };
}

test('job scheduler runs jobs by priority and respects concurrency', async () => {
    const { scheduler } = makeScheduler({ concurrency: 1 });
    const order = [];
    scheduler.registerHandler('echo', async ({ payload }) => {
        order.push(payload.id);
        return payload;
    });
    await scheduler.enqueue('echo', { id: 'low' }, { priority: 1 });
    await scheduler.enqueue('echo', { id: 'high' }, { priority: 10 });
    await scheduler.start();
    await scheduler.waitForIdle({ timeoutMs: 1000 });
    assert.deepEqual(order, ['high', 'low']);
    assert.equal(scheduler.getStats().completed, 2);
    assert.equal(scheduler.getStats().failed, 0);
    await scheduler.dispose();

    const concurrent = makeScheduler({ concurrency: 2 }).scheduler;
    let active = 0;
    let maxActive = 0;
    concurrent.registerHandler('work', async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        await sleep(10);
        active--;
        return 'done';
    });
    for (let i = 0; i < 4; i++) await concurrent.enqueue('work', { i });
    await concurrent.start();
    await concurrent.waitForIdle({ timeoutMs: 2000 });
    assert.equal(maxActive, 2);
    assert.equal(concurrent.getStats().completed, 4);
    await concurrent.dispose();
});

test('job scheduler deduplicates active jobs and allows new jobs after completion', async () => {
    const { scheduler } = makeScheduler({ concurrency: 1 });
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    scheduler.registerHandler('gated', async () => {
        await gate;
        return 'ok';
    });
    await scheduler.start();
    const first = await scheduler.enqueue('gated', {}, { dedupeKey: 'same' });
    const second = await scheduler.enqueue('gated', {}, { dedupeKey: 'same' });
    assert.equal(second.id, first.id);
    assert.equal(scheduler.listJobs().length, 1);
    release();
    const completed = await scheduler.waitForJob(first.id, { timeoutMs: 1000 });
    assert.equal(completed.status, 'completed');
    const third = await scheduler.enqueue('gated', {}, { dedupeKey: 'same' });
    assert.notEqual(third.id, first.id);
    await scheduler.waitForJob(third.id, { timeoutMs: 1000 });
    assert.equal(scheduler.getStats().total, 2);
    await scheduler.dispose();
});

test('job scheduler retries transient failures with backoff and supports manual retry', async () => {
    const { scheduler, events } = makeScheduler({ maxRetries: 2, retryDelayMs: 1, maxBackoffMs: 5 });
    const retrying = [];
    events.on('jobs:retrying', payload => retrying.push(payload));
    let attempts = 0;
    scheduler.registerHandler('flaky', async () => {
        attempts++;
        if (attempts <= 2) throw new Error('transient');
        return 'recovered';
    });
    await scheduler.start();
    const job = await scheduler.enqueue('flaky', {});
    const completed = await scheduler.waitForJob(job.id, { timeoutMs: 2000 });
    assert.equal(completed.status, 'completed');
    assert.equal(completed.attempts, 3);
    assert.equal(completed.result, 'recovered');
    assert.equal(retrying.length, 2);
    await scheduler.dispose();

    const manual = makeScheduler({ maxRetries: 1, retryDelayMs: 0 }).scheduler;
    let shouldFail = true;
    manual.registerHandler('manual', async () => {
        if (shouldFail) throw new Error('permanent');
        return 'fixed';
    });
    await manual.start();
    const failedJob = await manual.enqueue('manual', {});
    const failed = await manual.waitForJob(failedJob.id, { timeoutMs: 1000 });
    assert.equal(failed.status, 'failed');
    assert.equal(failed.attempts, 2);
    assert.equal(failed.lastError, 'permanent');
    shouldFail = false;
    await manual.retry(failedJob.id);
    const retried = await manual.waitForJob(failedJob.id, { timeoutMs: 1000 });
    assert.equal(retried.status, 'completed');
    assert.equal(retried.attempts, 1);
    assert.equal(retried.result, 'fixed');
    await manual.dispose();
});

test('job scheduler enforces timeouts and supports cancellation', async () => {
    const { scheduler } = makeScheduler({ jobTimeoutMs: 10, maxRetries: 0 });
    scheduler.registerHandler('slow', async ({ signal }) => {
        await sleep(1000, signal);
        return 'late';
    });
    await scheduler.start();
    const timed = await scheduler.enqueue('slow', {});
    const timedResult = await scheduler.waitForJob(timed.id, { timeoutMs: 1000 });
    assert.equal(timedResult.status, 'failed');
    assert.match(timedResult.lastError, /timed out/);
    await scheduler.dispose();

    const cancellable = makeScheduler({ maxRetries: 0 }).scheduler;
    cancellable.registerHandler('wait', async ({ signal }) => {
        await sleep(1000, signal);
        return 'done';
    });
    await cancellable.start();
    const job = await cancellable.enqueue('wait', {});
    for (let i = 0; i < 50; i++) {
        if (cancellable.getJob(job.id)?.status === 'running') break;
        await sleep(1);
    }
    await cancellable.cancel(job.id, 'user cancelled');
    const cancelled = await cancellable.waitForJob(job.id, { timeoutMs: 1000 });
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.lastError, 'user cancelled');
    await cancellable.dispose();
});

test('job scheduler persists queued jobs and recovers interrupted running jobs', async () => {
    const adapter = new MemoryStorageAdapter();
    const store = new JobStore({ adapter, namespace: 'recoverTest', logger: silentLogger(), clock: () => NOW });
    await store.save({
        version: 1,
        jobs: {
            job_recover: {
                id: 'job_recover',
                type: 'work',
                payload: { value: 7 },
                status: 'running',
                priority: 0,
                attempts: 1,
                maxRetries: 0,
                createdAt: new Date(NOW).toISOString(),
                updatedAt: new Date(NOW).toISOString(),
                startedAt: new Date(NOW).toISOString(),
                completedAt: null,
                nextRunAt: NOW,
                lastError: null,
                result: null,
                dedupeKey: null,
                progress: 0,
                cancelRequested: false,
                metadata: {},
            },
        },
        order: ['job_recover'],
        updatedAt: new Date(NOW).toISOString(),
    }, { now: NOW });
    const scheduler = new JobScheduler({ adapter, namespace: 'recoverTest', logger: silentLogger(), clock: () => NOW, maxRetries: 0 });
    scheduler.registerHandler('work', async ({ payload }) => payload.value * 2);
    await scheduler.start();
    const recovered = await scheduler.waitForJob('job_recover', { timeoutMs: 1000 });
    assert.equal(recovered.status, 'completed');
    assert.equal(recovered.result, 14);
    assert.equal(recovered.attempts, 2);
    assert.equal(recovered.lastError, null);
    await scheduler.dispose();

    const queuedAdapter = new MemoryStorageAdapter();
    const first = new JobScheduler({ adapter: queuedAdapter, namespace: 'queuedTest', logger: silentLogger(), clock: () => NOW });
    const queued = await first.enqueue('later', { value: 3 });
    assert.equal(queued.status, 'queued');
    const second = new JobScheduler({ adapter: queuedAdapter, namespace: 'queuedTest', logger: silentLogger(), clock: () => NOW });
    second.registerHandler('later', async ({ payload }) => payload.value + 1);
    await second.start();
    const completed = await second.waitForJob(queued.id, { timeoutMs: 1000 });
    assert.equal(completed.status, 'completed');
    assert.equal(completed.result, 4);
    await second.dispose();
});

test('job scheduler reports missing handlers without blocking idle', async () => {
    const { scheduler, events } = makeScheduler();
    const missing = [];
    events.on('jobs:handler-missing', payload => missing.push(payload));
    await scheduler.start();
    const job = await scheduler.enqueue('missing.type', {});
    await sleep(10);
    await scheduler.waitForIdle({ timeoutMs: 1000 });
    assert.equal(scheduler.getJob(job.id).status, 'queued');
    assert.equal(missing.length, 1);
    assert.equal(missing[0].type, 'missing.type');
    await scheduler.dispose();
});

test('built-in job handlers integrate persistence, ingestion, WKW, reconciliation and views', async () => {
    const canonicalAdapter = new MemoryStorageAdapter();
    const jobAdapter = new MemoryStorageAdapter();
    const kernel = new NexusKernel({ logger: silentLogger() });
    kernel.register(createMemoryDomainModule());
    kernel.register(createCanonicalModelModule());
    kernel.register(createEntityIdentityModule());
    kernel.register(createCanonicalPersistenceModule({ adapter: canonicalAdapter, namespace: 'integration' }));
    kernel.register(createJobsModule({ adapter: jobAdapter, namespace: 'integration', concurrency: 1, maxRetries: 0, retryDelayMs: 0 }));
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
    const store = kernel.getService('persistence.canonical');
    const views = kernel.getService('views.service');

    const ingestJob = await jobs.enqueue('ingestion.ingestChat', {
        chatId: 'story-a',
        storyId: 'story-a',
        snapshot: { chatId: 'story-a', messages: [{ id: 'm1', name: 'Alice', is_user: false, mes: 'Alice is brave.' }] },
        now: NOW,
    });
    const ingestResult = await jobs.waitForJob(ingestJob.id, { timeoutMs: 2000 });
    assert.equal(ingestResult.status, 'completed');
    let doc = await store.load('story-a', { now: NOW });
    const facts = listRecordsByType(doc, 'fact');
    assert.equal(facts.some(record => record.statement === 'Alice is brave.'), true);
    assert.equal(views.getView(doc, 'dynamic_wiki', { storyId: 'story-a' }).sections.facts.some(entry => entry.recordId === facts[0].id), true);

    const wkwJob = await jobs.enqueue('wkw.extract', {
        chatId: 'story-a',
        storyId: 'story-a',
        messages: [{ id: 'm2', name: 'Alice', is_user: false, mes: 'Alice knows the gate is open.' }],
        now: NOW + 1000,
    });
    const wkwResult = await jobs.waitForJob(wkwJob.id, { timeoutMs: 2000 });
    assert.equal(wkwResult.status, 'completed');
    doc = await store.load('story-a', { now: NOW + 1000 });
    const knowledge = listRecordsByType(doc, 'knowledge_claim');
    assert.equal(knowledge.some(record => record.extensions?.wkw?.fact === 'the gate is open'), true);
    assert.equal(views.getView(doc, 'secrets', { storyId: 'story-a' }).secrets.length >= 1, true);

    const fact = listRecordsByType(doc, 'fact')[0];
    const reconcileJob = await jobs.enqueue('reconciliation.reconcile', {
        chatId: 'story-a',
        storyId: 'story-a',
        params: {
            recordId: fact.id,
            operation: 'correction',
            proposed: { statement: 'Alice is very brave' },
            evidence: buildEvidence({
                kind: 'direct_statement',
                messageId: 'm3',
                messageIndex: 0,
                chatId: 'story-a',
                speaker: 'Narrator',
                timestamp: null,
                excerpt: 'Alice is very brave',
                confidence: 0.9,
                messageRevision: 1,
                contentHash: '',
                swipeId: null,
                isUser: false,
                isSystem: false,
            }),
            actor: 'system',
        },
        now: NOW + 2000,
    });
    const reconcileResult = await jobs.waitForJob(reconcileJob.id, { timeoutMs: 2000 });
    assert.equal(reconcileResult.status, 'completed');
    doc = await store.load('story-a', { now: NOW + 2000 });
    assert.equal(getRecordById(doc, fact.id).statement, 'Alice is very brave');
    assert.equal(views.getView(doc, 'dynamic_wiki', { storyId: 'story-a' }).sections.facts.find(entry => entry.recordId === fact.id).statement, 'Alice is very brave');

    const viewJob = await jobs.enqueue('views.update', {
        chatId: 'story-a',
        storyId: 'story-a',
        changedRecordIds: [fact.id],
        now: NOW + 3000,
    });
    const viewResult = await jobs.waitForJob(viewJob.id, { timeoutMs: 2000 });
    assert.equal(viewResult.status, 'completed');
    assert.equal(viewResult.result.ok, true);
    assert.equal(jobs.getStats().failed, 0);
    assert.equal(jobs.getStats().completed >= 4, true);
    await kernel.dispose();
});

test('jobs module registers scheduler and handlers in the kernel', async () => {
    const kernel = new NexusKernel({ logger: silentLogger() });
    kernel.register(createMemoryDomainModule());
    kernel.register(createCanonicalModelModule());
    kernel.register(createEntityIdentityModule());
    kernel.register(createCanonicalPersistenceModule({ adapter: new MemoryStorageAdapter(), namespace: 'moduleTest' }));
    kernel.register(createJobsModule({ adapter: new MemoryStorageAdapter(), namespace: 'moduleTest' }));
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
    assert.equal(jobs instanceof JobScheduler, true);
    assert.equal(jobs.listHandlers().includes('ingestion.ingestChat'), true);
    assert.equal(jobs.listHandlers().includes('wkw.extract'), true);
    assert.equal(jobs.listHandlers().includes('reconciliation.reconcile'), true);
    assert.equal(jobs.listHandlers().includes('views.update'), true);
    assert.equal(kernel.hasService('jobs.handlers'), true);
    await kernel.dispose();
});
