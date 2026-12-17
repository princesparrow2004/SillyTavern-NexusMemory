import test from 'node:test';
import assert from 'node:assert/strict';
import {
    AUTOMATIC_EXTRACTION_DEFAULTS,
    AUTOMATIC_EXTRACTION_ENGINES,
    completeAutomaticExtractionBatch,
    createAutomaticExtractionState,
    enqueueAutomaticExtractionMessage,
    normalizeAutomaticExtractionSettings,
    takeAutomaticExtractionRun,
} from '../ingestion/automatic-extraction.js';

function addMessages(state, engine, count) {
    let next = state;
    for (let index = 0; index < count; index++) {
        next = enqueueAutomaticExtractionMessage(next, engine, {
            id: `m${index + 1}`,
            index,
            revision: 1,
            contentHash: `hash-${index + 1}`,
            queuedAt: 1000 + index,
        });
    }
    return next;
}

test('automatic extraction settings have bounded independent defaults', () => {
    const settings = normalizeAutomaticExtractionSettings();
    assert.deepEqual(settings, AUTOMATIC_EXTRACTION_DEFAULTS);
    assert.deepEqual(AUTOMATIC_EXTRACTION_ENGINES.dynamicWiki, ['fact', 'event', 'relationship', 'rule']);
    assert.deepEqual(AUTOMATIC_EXTRACTION_ENGINES.characterStates, ['knowledge_claim', 'state']);
    assert.throws(() => normalizeAutomaticExtractionSettings({ batchSize: 0 }));
    assert.throws(() => normalizeAutomaticExtractionSettings({ maxMessagesPerRun: 10001 }));
});

test('automatic extraction queues and intervals are independent per engine', () => {
    let state = createAutomaticExtractionState();
    state = addMessages(state, 'dynamicWiki', 3);
    state = addMessages(state, 'characterStates', 1);

    const settings = { enabled: true, messageInterval: 3, batchSize: 2, maxMessagesPerRun: 10, maxBatchesPerRun: 5 };
    const wikiRun = takeAutomaticExtractionRun(state, 'dynamicWiki', settings);
    const statesRun = takeAutomaticExtractionRun(state, 'characterStates', settings);

    assert.equal(wikiRun.eligible, true);
    assert.deepEqual(wikiRun.batches.map(batch => batch.map(item => item.id)), [['m1', 'm2'], ['m3']]);
    assert.equal(statesRun.eligible, false);
    assert.equal(state.engines.characterStates.pending.length, 1);
});

test('bounded runs leave unprocessed messages queued for the next run', () => {
    let state = addMessages(createAutomaticExtractionState(), 'dynamicWiki', 9);
    const settings = { enabled: true, messageInterval: 4, batchSize: 2, maxBatchesPerRun: 2, maxMessagesPerRun: 4 };
    let run = takeAutomaticExtractionRun(state, 'dynamicWiki', settings);
    assert.deepEqual(run.batches.map(batch => batch.length), [2, 2]);

    state = completeAutomaticExtractionBatch(run.state, 'dynamicWiki', ['m1', 'm2', 'm3', 'm4'], { completedAt: 2000 });
    assert.equal(state.engines.dynamicWiki.pending.length, 5);
    assert.equal(state.engines.dynamicWiki.messagesSinceRun, 5);

    run = takeAutomaticExtractionRun(state, 'dynamicWiki', settings);
    assert.equal(run.eligible, true);
    assert.deepEqual(run.batches.flat().map(item => item.id), ['m5', 'm6', 'm7', 'm8']);
});

test('re-enqueueing an edited message replaces its pending revision without duplication', () => {
    let state = addMessages(createAutomaticExtractionState(), 'characterStates', 2);
    state = enqueueAutomaticExtractionMessage(state, 'characterStates', {
        id: 'm1', index: 0, revision: 2, contentHash: 'edited-hash', queuedAt: 3000,
    });
    const pending = state.engines.characterStates.pending;
    assert.equal(pending.length, 2);
    assert.equal(pending[0].revision, 2);
    assert.equal(pending[0].contentHash, 'edited-hash');
    assert.equal(state.engines.characterStates.messagesSinceRun, 2);
});

test('failed or uncompleted messages remain pending after batch completion', () => {
    let state = addMessages(createAutomaticExtractionState(), 'dynamicWiki', 4);
    state = completeAutomaticExtractionBatch(state, 'dynamicWiki', ['m1', 'm2'], { completedAt: 4000 });
    assert.deepEqual(state.engines.dynamicWiki.pending.map(item => item.id), ['m3', 'm4']);
    assert.equal(state.engines.dynamicWiki.lastCompletedMessageId, 'm2');
});
