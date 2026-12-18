import test from 'node:test';
import assert from 'node:assert/strict';
import { planWkwBatch, WkwIncrementalEngine } from '../src/application/extraction/wkw-incremental-engine.js';

function msg(id, index, revision = 'r1', extra = {}) {
    return { id, index, revision, identityQuality: 'timestamp', text: 'message ' + id, ...extra };
}
function snap(messages, signature = messages.map(item => item.id).join('|')) {
    return { scope: { kind: 'chat', id: 'story-a' }, messages, structuralSignature: signature };
}

test('WKW trigger threshold and batch size are configurable', () => {
    const snapshot = snap([msg('m1', 0), msg('m2', 1), msg('m3', 2)]);
    const waiting = planWkwBatch(snapshot, null, { triggerEveryMessages: 4, batchSize: 2, maxContextMessages: 8 });
    assert.equal(waiting.ready, false);
    const ready = planWkwBatch(snapshot, null, { triggerEveryMessages: 3, batchSize: 2, maxContextMessages: 8 });
    assert.equal(ready.ready, true);
    assert.equal(ready.selected.length, 2);
    assert.equal(ready.context.length, 2);
});

test('WKW context remains bounded and includes the selected messages', () => {
    const messages = Array.from({ length: 12 }, (_, index) => msg('m' + index, index));
    const plan = planWkwBatch(snap(messages), null, {
        triggerEveryMessages: 4,
        batchSize: 4,
        maxContextMessages: 6,
    });
    assert.equal(plan.selected.length, 4);
    assert.ok(plan.context.length <= 6);
    for (const selected of plan.selected) {
        assert.ok(plan.context.some(item => item.id === selected.id));
    }
});

test('WKW checkpoint prevents unchanged messages from being processed again', async () => {
    let current = snap([msg('m1', 0), msg('m2', 1), msg('m3', 2)]);
    let checkpoint = null;
    const calls = [];
    const engine = new WkwIncrementalEngine({
        platform: { getTranscriptSnapshot: () => current },
        store: {
            async loadEngineState() { return checkpoint; },
            async saveEngineState(_scope, _engine, state) { checkpoint = structuredClone(state); },
        },
        async extract(context, options) { calls.push(options.selectedMessageIds); return { facts: options.selectedMessageIds.map(id => ({ id })) }; },
        async apply() {},
        getSettings: () => ({ wkw: { enabled: true, triggerEveryMessages: 3, batchSize: 3, maxContextMessages: 5 } }),
    });
    const first = await engine.run();
    assert.equal(first.processed, 3);
    const second = await engine.run();
    assert.equal(second.waitingForThreshold, true);
    assert.equal(calls.length, 1);
});

test('WKW processes only new and revised messages incrementally', async () => {
    let current = snap([msg('m1', 0), msg('m2', 1), msg('m3', 2)]);
    let checkpoint = null;
    const selectedBatches = [];
    const engine = new WkwIncrementalEngine({
        platform: { getTranscriptSnapshot: () => current },
        store: {
            async loadEngineState() { return checkpoint; },
            async saveEngineState(_scope, _engine, state) { checkpoint = structuredClone(state); },
        },
        async extract(_context, options) { selectedBatches.push(options.selectedMessageIds); return { facts: [] }; },
        async apply() {},
        getSettings: () => ({ wkw: { enabled: true, triggerEveryMessages: 1, batchSize: 4, maxContextMessages: 8 } }),
    });
    await engine.run();
    current = snap([msg('m1', 0), msg('m2', 1, 'r2'), msg('m3', 2), msg('m4', 3)]);
    const result = await engine.run();
    assert.equal(result.processed, 2);
    assert.deepEqual(selectedBatches[1], ['m2', 'm4']);
});

test('WKW backlog continues in bounded batches even below the trigger threshold', async () => {
    const messages = Array.from({ length: 5 }, (_, index) => msg('m' + index, index));
    let current = snap(messages);
    let checkpoint = null;
    const batches = [];
    const engine = new WkwIncrementalEngine({
        platform: { getTranscriptSnapshot: () => current },
        store: {
            async loadEngineState() { return checkpoint; },
            async saveEngineState(_scope, _engine, state) { checkpoint = structuredClone(state); },
        },
        async extract(_context, options) { batches.push(options.selectedMessageIds); return []; },
        async apply() {},
        getSettings: () => ({ wkw: { enabled: true, triggerEveryMessages: 4, batchSize: 2, maxContextMessages: 4 } }),
    });
    const first = await engine.run();
    assert.equal(first.processed, 2);
    assert.equal(first.backlog, true);
    const second = await engine.run();
    assert.equal(second.processed, 2);
    const third = await engine.run();
    assert.equal(third.processed, 1);
    assert.equal(third.backlog, false);
    assert.equal(batches.flat().length, 5);
});

test('WKW caps extraction output and passes character-boundary policy', async () => {
    const messages = [msg('m1', 0), msg('m2', 1)];
    let applied;
    let boundarySetting;
    const engine = new WkwIncrementalEngine({
        platform: { getTranscriptSnapshot: () => snap(messages) },
        store: {
            async loadEngineState() { return null; },
            async saveEngineState() {},
        },
        async extract(_context, options) {
            boundarySetting = options.preserveCharacterBoundaries;
            return { facts: [1, 2, 3], claims: [4, 5, 6] };
        },
        async apply(result) { applied = result; },
        getSettings: () => ({ wkw: { enabled: true, triggerEveryMessages: 2, batchSize: 2, maxContextMessages: 4, maxFactsPerRun: 4, preserveCharacterBoundaries: true } }),
    });
    await engine.run();
    assert.equal(boundarySetting, true);
    assert.equal(applied.facts.length + applied.claims.length, 4);
});

test('disabled WKW can only run when explicitly forced', async () => {
    let calls = 0;
    const engine = new WkwIncrementalEngine({
        platform: { getTranscriptSnapshot: () => snap([msg('m1', 0)]) },
        store: {
            async loadEngineState() { return null; },
            async saveEngineState() {},
        },
        async extract() { calls += 1; return []; },
        async apply() {},
        getSettings: () => ({ wkw: { enabled: false, triggerEveryMessages: 10 } }),
    });
    assert.equal((await engine.run()).skipped, 'disabled');
    await engine.run({ force: true });
    assert.equal(calls, 1);
});


test('manual WKW selection reprocesses explicitly selected messages even when their checkpoint is current', async () => {
    const messages = [msg('m1', 0), msg('m2', 1)];
    const checkpoint = {
        version: 1, scopeId: 'story-a', structuralSignature: 'm1|m2',
        processedRevisions: {
            m1: { revision: 'r1', identityQuality: 'timestamp', processedAt: 10 },
            m2: { revision: 'r1', identityQuality: 'timestamp', processedAt: 10 },
        },
        backlog: false,
    };
    let calls = 0;
    const plan = planWkwBatch(snap(messages), checkpoint, {
        enabled: true, triggerEveryMessages: 4, batchSize: 2, maxContextMessages: 4,
    }, { force: true, selectedMessageIds: ['m1'] });
    assert.deepEqual(plan.selected.map(item => item.id), ['m1']);
    const engine = new WkwIncrementalEngine({
        platform: { getTranscriptSnapshot: () => snap(messages) },
        store: {
            async loadEngineState() { return structuredClone(checkpoint); },
            async saveEngineState() {},
        },
        async extract(_context, options) { calls += 1; assert.deepEqual(options.selectedMessageIds, ['m1']); return []; },
        async apply() {},
        getSettings: () => ({ wkw: { enabled: true, triggerEveryMessages: 4, batchSize: 2, maxContextMessages: 4 } }),
    });
    const result = await engine.run({ force: true, selectedMessageIds: ['m1'] });
    assert.equal(result.processed, 1);
    assert.equal(calls, 1);
});


test('automatic WKW preserves newest raw turns while explicit manual selection includes them', async () => {
    const messages = Array.from({ length: 5 }, (_, index) => msg('m' + (index + 1), index));
    const automatic = planWkwBatch(snap(messages), null, {
        enabled: true, triggerEveryMessages: 1, batchSize: 10, maxContextMessages: 20,
    }, { force: true, automatic: true, rawMessageLag: 2 });
    assert.deepEqual(automatic.selected.map(item => item.id), ['m1','m2','m3']);
    const manual = planWkwBatch(snap(messages), null, {
        enabled: true, triggerEveryMessages: 1, batchSize: 10, maxContextMessages: 20,
    }, { force: true, automatic: true, rawMessageLag: 2, selectedMessageIds: ['m5'] });
    assert.deepEqual(manual.selected.map(item => item.id), ['m5']);
});
