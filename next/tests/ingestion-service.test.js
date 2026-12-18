import test from 'node:test';
import assert from 'node:assert/strict';
import { IngestionPlanner, IngestionService } from '../src/application/ingestion/ingestion-service.js';

function snapshot(messages, structuralSignature = messages.map(message => message.id).join('|')) {
    return { scope: { kind: 'chat', id: 'story-a' }, messages, structuralSignature };
}
function message(id, revision, extra = {}) {
    return { id, revision, text: 'text-' + id, identityQuality: 'explicit', isUser: false, swipeId: '', ...extra };
}
function state(messages, structuralSignature = messages.map(message => message.id).join('|')) {
    return {
        version: 1,
        scopeId: 'story-a',
        structuralSignature,
        messages: Object.fromEntries(messages.map(item => [item.id, {
            revision: item.revision,
            swipeId: item.swipeId || '',
            identityQuality: item.identityQuality,
            status: 'processed',
        }])),
    };
}

test('planner separates new, edited, unchanged and deleted messages', () => {
    const previous = state([message('m1', 'r1'), message('m2', 'r1'), message('m3', 'r1')]);
    const plan = new IngestionPlanner().plan(snapshot([
        message('m1', 'r1'),
        message('m2', 'r2'),
        message('m4', 'r1'),
    ]), previous);
    assert.deepEqual(plan.unchanged.map(item => item.message.id), ['m1']);
    assert.deepEqual(plan.edited.map(item => item.message.id), ['m2']);
    assert.deepEqual(plan.added.map(item => item.message.id), ['m4']);
    assert.deepEqual(plan.deleted.map(item => item.id), ['m3']);
});

test('positional identity shifts trigger a full reconciliation instead of misattributing messages', () => {
    const previousMessages = [
        message('position:0', 'r1', { identityQuality: 'position' }),
        message('position:1', 'r2', { identityQuality: 'position' }),
    ];
    const previous = state(previousMessages, 'old-order');
    const plan = new IngestionPlanner().plan(snapshot([
        message('position:0', 'r1', { identityQuality: 'position' }),
        message('position:1', 'r3', { identityQuality: 'position' }),
    ], 'new-order'), previous);
    assert.equal(plan.structuralShift, true);
    assert.equal(plan.fullScan, true);
    assert.equal(plan.added.length, 2);
});

test('edit, swipe, deletion and user-message settings are independent', () => {
    const previous = state([
        message('edit', 'r1'),
        message('swipe', 'r1', { swipeId: '0' }),
        message('deleted', 'r1'),
        message('user', 'r1', { isUser: true }),
    ]);
    const plan = new IngestionPlanner().plan(snapshot([
        message('edit', 'r2'),
        message('swipe', 'r2', { swipeId: '1' }),
        message('user', 'r1', { isUser: true }),
    ]), previous, {
        processEdits: false,
        processSwipes: false,
        processDeletions: false,
        includeUserMessages: false,
    });
    assert.equal(plan.skippedEdits.length, 1);
    assert.equal(plan.skippedSwipes.length, 1);
    assert.equal(plan.skippedDeletions.length, 1);
    assert.equal(plan.skippedUserMessages.length, 1);
    const skippedState = state([message('user', 'r1', { isUser: true })]);
    skippedState.messages.user.status = 'skipped-user-message';
    const enabled = new IngestionPlanner().plan(snapshot([
        message('user', 'r1', { isUser: true }),
    ]), skippedState, { includeUserMessages: true });
    assert.equal(enabled.added.length, 1);
    assert.equal(enabled.added[0].reason, 'user-message-enabled');
});

test('service processes incrementally and does not repeat unchanged extraction', async () => {
    let current = snapshot([message('m1', 'r1'), message('m2', 'r1')]);
    let stored = null;
    const calls = [];
    const service = new IngestionService({
        platform: { getTranscriptSnapshot: () => current },
        store: {
            async loadIngestionState() { return stored; },
            async saveIngestionState(_scope, value) { stored = structuredClone(value); },
        },
        async extractMessage(item) { calls.push('extract:' + item.id); return { claims: [item.id] }; },
        async applyExtraction(result) { calls.push('apply:' + result.claims[0]); },
        getSettings: () => ({ ingestion: { batchSize: 1, maxPendingMessages: 10 } }),
        now: () => 100,
    });
    const first = await service.ingest();
    assert.equal(first.added, 2);
    const second = await service.ingest();
    assert.equal(second.unchanged, 2);
    assert.equal(calls.length, 4);
});

test('failed extraction is not marked processed and is retried next time', async () => {
    let stored = null;
    let attempts = 0;
    const current = snapshot([message('m1', 'r1')]);
    const service = new IngestionService({
        platform: { getTranscriptSnapshot: () => current },
        store: {
            async loadIngestionState() { return stored; },
            async saveIngestionState(_scope, value) { stored = structuredClone(value); },
        },
        async extractMessage() { attempts += 1; if (attempts === 1) throw new Error('temporary'); return { ok: true }; },
        async applyExtraction() {},
        getSettings: () => ({ ingestion: { batchSize: 5, maxPendingMessages: 10 } }),
    });
    assert.equal((await service.ingest()).failed.length, 1);
    assert.equal((await service.ingest()).added, 1);
    assert.equal(attempts, 2);
});

test('pending work is bounded and deferred messages remain eligible', async () => {
    const messages = Array.from({ length: 5 }, (_, index) => message('m' + index, 'r1'));
    let stored = null;
    const extracted = [];
    const service = new IngestionService({
        platform: { getTranscriptSnapshot: () => snapshot(messages) },
        store: {
            async loadIngestionState() { return stored; },
            async saveIngestionState(_scope, value) { stored = structuredClone(value); },
        },
        async extractMessage(item) { extracted.push(item.id); return {}; },
        async applyExtraction() {},
        getSettings: () => ({ ingestion: { batchSize: 2, maxPendingMessages: 2 } }),
    });
    const first = await service.ingest();
    assert.equal(first.deferred, 3, JSON.stringify(first));
    assert.equal(extracted.length, 2);
    const second = await service.ingest();
    assert.equal(second.added, 2);
    assert.equal(second.deferred, 1);
    const third = await service.ingest();
    assert.equal(third.added, 1);
    assert.equal(extracted.length, 5);
});

test('scope mismatch stops before persistence or extraction', async () => {
    let writes = 0;
    const service = new IngestionService({
        platform: { getTranscriptSnapshot: () => snapshot([message('m1', 'r1')]) },
        store: {
            async loadIngestionState() { return null; },
            async saveIngestionState() { writes += 1; },
        },
        async extractMessage() { throw new Error('must not run'); },
        async applyExtraction() {},
        getSettings: () => ({}),
    });
    await assert.rejects(service.ingest({ scopeId: 'other-story' }), error => error.code === 'INGESTION_SCOPE_MISMATCH');
    assert.equal(writes, 0);
});


test('reports accurate extraction progress for successful and failed messages', async () => {
    let stored = null;
    const events = [];
    const service = new IngestionService({
        platform: { getTranscriptSnapshot: () => snapshot([message('m1', 'r1'), message('m2', 'r1')]) },
        store: {
            async loadIngestionState() { return stored; },
            async saveIngestionState(_scope, value) { stored = structuredClone(value); },
        },
        async extractMessage(item) { if (item.id === 'm2') throw new Error('provider unavailable'); return { ok: true }; },
        async applyExtraction() {},
        getSettings: () => ({ ingestion: { batchSize: 2, maxPendingMessages: 10 } }),
        onProgress: event => events.push(event),
    });
    const result = await service.ingest();
    assert.equal(result.added, 1);
    assert.equal(result.failed.length, 1);
    assert.deepEqual(events.map(event => [event.completed, event.attempted, event.total, event.failed]), [
        [0, 0, 2, 0], [1, 1, 2, 0], [1, 2, 2, 1], [1, 2, 2, 1],
    ]);
    assert.equal(events.at(-1).state, 'completed-with-errors');
});


test('forced full scans queue behind an in-flight incremental ingestion instead of reusing it', async () => {
    const messages = [message('m1','r1'), message('m2','r1')];
    let stored = state([message('m1','r1')]);
    let releaseFirst;
    const gate = new Promise(resolve => { releaseFirst = resolve; });
    let signalStarted;
    const started = new Promise(resolve => { signalStarted = resolve; });
    let extractionCalls = 0;
    const service = new IngestionService({
        platform: { getTranscriptSnapshot: () => snapshot(messages) },
        store: {
            async loadIngestionState() { return stored; },
            async saveIngestionState(_scope, value) { stored = structuredClone(value); },
        },
        async extractMessage(item) {
            extractionCalls += 1;
            if (extractionCalls === 1) { signalStarted(); await gate; }
            return { messageId: item.id };
        },
        async applyExtraction() {},
        getSettings: () => ({ ingestion: { batchSize: 2, maxPendingMessages: 10 } }),
    });
    const incremental = service.ingest();
    await started;
    const fullScan = service.ingest({ forceFullScan: true });
    releaseFirst();
    const [incrementalResult, fullScanResult] = await Promise.all([incremental, fullScan]);
    assert.equal(incrementalResult.fullScan, false);
    assert.equal(fullScanResult.fullScan, true);
    assert.equal(extractionCalls, 3);
});


test('full-scan progress uses the complete transcript count and reports excluded user messages', async () => {
    const events = [];
    const messages = [message('user-message','r1',{isUser:true}), message('assistant-message','r1')];
    const service = new IngestionService({
        platform: { getTranscriptSnapshot: () => snapshot(messages) },
        store: {
            async loadIngestionState() { return null; },
            async saveIngestionState() {},
        },
        async extractMessage(item) { return { messageId:item.id }; },
        async applyExtraction() {},
        getSettings: () => ({ ingestion: { includeUserMessages:false, batchSize:4, maxPendingMessages:10 } }),
        onProgress: event => events.push(event),
    });
    const result = await service.ingest({ forceFullScan:true });
    const final = events.at(-1);
    assert.equal(result.added,1);
    assert.equal(final.total,2);
    assert.equal(final.completed,1);
    assert.equal(final.skipped,1);
    assert.equal(final.attempted,2);
    assert.equal(final.percentage,100);
});


test('automatic ingestion preserves the newest raw turns while manual selection bypasses the lag', async () => {
    const messages = [message('m1','r1'), message('m2','r1'), message('m3','r1'), message('m4','r1'), message('m5','r1')];
    const planner = new IngestionPlanner();
    const automatic = planner.plan(snapshot(messages), null, { automatic: true, autoExtractLagMessages: 2 });
    assert.deepEqual(automatic.added.map(item => item.message.id), ['m1','m2','m3']);
    assert.deepEqual(automatic.deferredLagMessages.map(item => item.id), ['m4','m5']);
    assert.equal(automatic.deleted.length, 0);
    const manual = planner.plan(snapshot(messages), null, {
        automatic: true, autoExtractLagMessages: 2, selectedMessageIds: ['m5'],
    });
    assert.deepEqual(manual.added.map(item => item.message.id), ['m5']);
    assert.equal(manual.deferredLagMessages.length, 0);
});

test('automatic ingestion reports safety-lag messages as deferred without marking them processed', async () => {
    const messages = [message('m1','r1'), message('m2','r1'), message('m3','r1')];
    let stored = null;
    const calls = [];
    const events = [];
    const service = new IngestionService({
        platform: { getTranscriptSnapshot: () => snapshot(messages) },
        store: {
            async loadIngestionState() { return stored; },
            async saveIngestionState(_scope, value) { stored = structuredClone(value); },
        },
        async extractMessage(item) { calls.push(item.id); return {}; },
        async applyExtraction() {},
        getSettings: () => ({ ingestion: { autoExtractLagMessages: 2, batchSize: 10, maxPendingMessages: 20 } }),
        onProgress: event => events.push(event),
    });
    const result = await service.ingest({ automatic: true });
    assert.deepEqual(calls, ['m1']);
    assert.equal(result.deferred, 2);
    assert.equal(stored.messages.m1.status, 'processed');
    assert.equal(stored.messages.m2, undefined);
    assert.equal(stored.messages.m3, undefined);
    assert.equal(events.at(-1).deferred, 2);
    const manual = await service.ingest({ selectedMessageIds: ['m3'] });
    assert.equal(manual.added, 1);
    assert.ok(stored.messages.m3);
});


test('empty model extraction is reported separately from successfully processed messages', async () => {
    let stored = null;
    const progress = [];
    const service = new IngestionService({
        platform: { getTranscriptSnapshot: () => snapshot([message('empty-1', 'r1')]) },
        store: {
            async loadIngestionState() { return stored; },
            async saveIngestionState(_scope, value) { stored = structuredClone(value); },
        },
        async extractMessage() { return { records: [], warnings: [] }; },
        async applyExtraction() { return { created: 0, merged: 0 }; },
        onProgress(value) { progress.push(value); },
        getSettings: () => ({ ingestion: { batchSize: 5, maxPendingMessages: 10 } }),
    });
    const result = await service.ingest();
    assert.equal(result.added, 1, 'the message was processed');
    assert.equal(result.recordsExtracted, 0);
    assert.equal(result.recordsCreated, 0);
    assert.equal(result.emptyExtractions, 1, 'zero-record output must not be mistaken for a successful memory write');
    assert.equal(progress.at(-1).emptyExtractions, 1);
});

test('ingestion progress aggregates extracted, created and merged record counts', async () => {
    let stored = null;
    const progress = [];
    const service = new IngestionService({
        platform: { getTranscriptSnapshot: () => snapshot([message('record-1', 'r1')]) },
        store: {
            async loadIngestionState() { return stored; },
            async saveIngestionState(_scope, value) { stored = structuredClone(value); },
        },
        async extractMessage() { return { records: [{ id: 'r1' }, { id: 'r2' }] }; },
        async applyExtraction() { return { created: 1, merged: 1 }; },
        onProgress(value) { progress.push(value); },
        getSettings: () => ({ ingestion: { batchSize: 5, maxPendingMessages: 10 } }),
    });
    const result = await service.ingest();
    assert.equal(result.recordsExtracted, 2);
    assert.equal(result.recordsCreated, 1);
    assert.equal(result.recordsMerged, 1);
    assert.equal(progress.at(-1).recordsExtracted, 2);
});
