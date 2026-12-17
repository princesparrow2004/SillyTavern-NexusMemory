import test from 'node:test';
import assert from 'node:assert/strict';
import { NexusKernel } from '../core/kernel.js';
import { createLogger } from '../core/logger.js';
import { ErrorCodes } from '../core/errors.js';
import {
    createCanonicalDocument,
    createCanonicalModelModule,
    listRecordsByType,
    validateCanonicalDocument,
} from '../domain/canonical/index.js';
import { createEntityIdentityModule } from '../domain/identity/index.js';
import { createIngestionModule } from '../ingestion/index.js';
import {
    WKW_DEFAULTS,
    normalizeWkwSettings,
    createWkwModule,
    WkwExtractionEngine,
    defaultWkwExtractor,
    estimateTokens,
    buildWkwExtractionPrompt,
    buildKnowledgeIndex,
    findRelevantKnowledge,
    getWkwFact,
} from '../wkw/index.js';

const NOW = Date.UTC(2026, 0, 1, 0, 0, 0);
const silentLogger = () => createLogger({ name: 'wkw-test', level: 'silent' });

async function createEngine() {
    const kernel = new NexusKernel({ logger: silentLogger() });
    kernel.register(createCanonicalModelModule());
    kernel.register(createEntityIdentityModule());
    kernel.register(createIngestionModule());
    kernel.register(createWkwModule());
    await kernel.boot();
    return { kernel, engine: kernel.getService('wkw.service') };
}

function makeMessages(count, prefix = 'Item') {
    return Array.from({ length: count }, (_, i) => ({
        id: `m${i}`,
        name: 'Alice',
        is_user: false,
        mes: `${prefix}${i} is unique${i}.`,
    }));
}

test('WKW settings default to an 8-message context window and are configurable', () => {
    assert.equal(WKW_DEFAULTS.contextWindow, 8);
    assert.equal(WKW_DEFAULTS.messageInterval, 1);
    assert.equal(WKW_DEFAULTS.batchSize, 4);
    assert.equal(WKW_DEFAULTS.maxTokenBudget, 2000);
    assert.equal(WKW_DEFAULTS.maxRetries, 2);
    const defaults = normalizeWkwSettings({});
    assert.equal(defaults.contextWindow, 8);
    assert.equal(defaults.messageInterval, 1);
    const custom = normalizeWkwSettings({ contextWindow: 12, messageInterval: 3, batchSize: 2, maxTokenBudget: 500 });
    assert.equal(custom.contextWindow, 12);
    assert.equal(custom.messageInterval, 3);
    assert.equal(custom.batchSize, 2);
    assert.equal(custom.maxTokenBudget, 500);
    assert.throws(() => normalizeWkwSettings({ contextWindow: 0 }), error => error.code === ErrorCodes.CONFIG_ERROR);
    assert.throws(() => normalizeWkwSettings({ messageInterval: 0 }), error => error.code === ErrorCodes.CONFIG_ERROR);
});

test('WKW fallback message identities remain stable when messages are inserted or deleted', async () => {
    const { kernel, engine } = await createEngine();
    try {
        const state = { processedHashes: {}, processedRevisions: {}, messageSignatures: {} };
        const original = [
            { name: 'Alice', is_user: false, send_date: '2026-01-01T00:00:00Z', mes: 'Alice found the key.' },
            { name: 'Bob', is_user: false, send_date: '2026-01-01T00:01:00Z', mes: 'Bob opened the gate.' },
        ];
        const first = engine._buildDescriptors(original, 'stable-chat', state);
        const firstIds = first.map(item => item.id);
        const changed = [
            { name: 'Narrator', is_user: false, send_date: '2026-01-01T00:00:30Z', mes: 'A storm began.' },
            ...original,
        ];
        const second = engine._buildDescriptors(changed, 'stable-chat', state);
        assert.equal(second[1].id, firstIds[0]);
        assert.equal(second[2].id, firstIds[1]);
        assert.notEqual(second[0].id, firstIds[0]);
        const afterDeletion = engine._buildDescriptors([changed[0], changed[2]], 'stable-chat', state);
        assert.equal(afterDeletion[1].id, firstIds[1]);
    } finally {
        await kernel.dispose();
    }
});

test('WKW extraction updates canonical knowledge records and preserves character boundaries', async () => {
    const { kernel, engine } = await createEngine();
    const doc = createCanonicalDocument({ metadata: { chatId: 'wkw-1' } }, { now: NOW });
    const messages = [
        { id: 'm1', name: 'Alice', is_user: false, mes: 'Alice knows the gate is open.' },
        { id: 'm2', name: 'Bob', is_user: false, mes: 'Bob knows the gate is open.' },
        { id: 'm3', name: 'Narrator', is_user: false, mes: 'Alice does not know the gate is open.' },
    ];
    const { doc: result, report } = await engine.runExtraction(doc, {
        chatId: 'wkw-1',
        messages,
        manual: true,
        now: NOW,
        settings: { batchSize: 1, maxCyclesPerRun: 10, maxMessagesPerRun: 10, maxRetries: 0 },
    });
    assert.equal(report.skipped, false);
    assert.equal(report.cycles, 3);
    assert.equal(report.createdRecords, 1);
    assert.equal(report.updatedRecords, 2);
    assert.equal(report.extractedItems, 3);
    assert.equal(report.errors.length, 0);
    assert.equal(validateCanonicalDocument(result).ok, true);
    const records = engine.getWkwRecords(result);
    assert.equal(records.length, 1);
    const record = records[0];
    assert.equal(record.type, 'knowledge_claim');
    assert.equal(getWkwFact(record), 'the gate is open');
    assert.deepEqual(record.extensions.wkw.knownBy, ['Bob']);
    assert.deepEqual(record.extensions.wkw.unknownTo, ['Alice']);
    assert.equal(record.extensions.wkw.updateCount, 2);
    assert.deepEqual(record.extensions.wkw.sourceMessageIds, ['m1', 'm2', 'm3']);
    assert.equal(record.sourceEvidence.length, 3);
    assert.deepEqual(record.sourceEvidence.map(item => item.messageId), ['m1', 'm2', 'm3']);
    assert.equal(record.sourceEvidence.every(item => item.kind === 'direct_statement'), true);
    assert.equal(record.knowledgeState, 'known');
    assert.equal(record.truthStatus, 'unknown');
    assert.equal(record.extensions.epistemic.establishedTruth, true);
    assert.equal(engine.isKnownBy(record, 'Bob'), true);
    assert.equal(engine.isKnownBy(record, 'Alice'), false);
    assert.equal(engine.isUnknownTo(record, 'Alice'), true);
    assert.equal(engine.filterKnowledgeForCharacter([record], 'Alice').length, 0);
    assert.equal(engine.filterKnowledgeForCharacter([record], 'Bob').length, 1);
    const state = engine.getWkwState(result);
    assert.equal(state.cycles, 3);
    assert.equal(state.lastProcessedIndex, 2);
    assert.equal(state.lastProcessedMessageId, 'm3');
    assert.equal(Object.keys(state.processedHashes).length, 3);
    assert.equal(result.extensions.whoKnowsWhat, undefined);
    await kernel.dispose();
});

test('WKW respects message intervals, manual extraction, batch size and processing limits', async () => {
    const { kernel, engine } = await createEngine();
    const doc = createCanonicalDocument({ metadata: { chatId: 'wkw-limits' } }, { now: NOW });
    const messages = makeMessages(10);
    const settings = {
        messageInterval: 3,
        batchSize: 2,
        maxCyclesPerRun: 2,
        maxMessagesPerRun: 10,
        contextWindow: 8,
        maxRetries: 0,
    };
    const one = await engine.maybeExtract(doc, { chatId: 'wkw-limits', messages: messages.slice(0, 1), now: NOW, settings });
    assert.equal(one.report.skipped, true);
    assert.equal(one.report.reason, 'interval');
    assert.equal(one.report.pendingCount, 1);
    const two = await engine.maybeExtract(one.doc, { chatId: 'wkw-limits', messages: messages.slice(0, 2), now: NOW + 1000, settings });
    assert.equal(two.report.skipped, true);
    assert.equal(two.report.reason, 'interval');
    assert.equal(two.report.pendingCount, 2);
    const three = await engine.maybeExtract(two.doc, { chatId: 'wkw-limits', messages: messages.slice(0, 3), now: NOW + 2000, settings });
    assert.equal(three.report.skipped, false);
    assert.equal(three.report.cycles, 2);
    assert.equal(three.report.processedMessageIds.length, 3);
    assert.equal(three.report.createdRecords, 3);
    const five = await engine.maybeExtract(three.doc, { chatId: 'wkw-limits', messages: messages.slice(0, 5), now: NOW + 3000, settings });
    assert.equal(five.report.skipped, true);
    assert.equal(five.report.reason, 'interval');
    assert.equal(five.report.pendingCount, 2);
    const manual = await engine.extractManual(five.doc, { chatId: 'wkw-limits', messages: messages.slice(0, 5), now: NOW + 4000, settings });
    assert.equal(manual.report.skipped, false);
    assert.equal(manual.report.cycles, 1);
    assert.equal(manual.report.processedMessageIds.length, 2);
    assert.equal(manual.report.createdRecords, 2);

    const limited = await engine.extractManual(manual.doc, {
        chatId: 'wkw-limits',
        messages,
        now: NOW + 5000,
        settings: { ...settings, batchSize: 3, maxCyclesPerRun: 1, maxMessagesPerRun: 10 },
    });
    assert.equal(limited.report.cycles, 1);
    assert.equal(limited.report.processedMessageIds.length, 3);
    assert.equal(limited.report.deferred, 2);

    const capped = await engine.extractManual(limited.doc, {
        chatId: 'wkw-limits',
        messages,
        now: NOW + 6000,
        settings: { ...settings, batchSize: 2, maxCyclesPerRun: 10, maxMessagesPerRun: 2 },
    });
    assert.equal(capped.report.processedMessageIds.length, 2);
    assert.equal(capped.report.deferred, 0);
    await kernel.dispose();
});

test('WKW uses a bounded raw context window and token budget', async () => {
    const { kernel, engine } = await createEngine();
    const doc = createCanonicalDocument({ metadata: { chatId: 'wkw-context' } }, { now: NOW });
    const messages = makeMessages(20);
    const contextLengths = [];
    const prompts = [];
    const extractor = args => {
        contextLengths.push(args.rawContext.length);
        prompts.push(args.prompt);
        return defaultWkwExtractor(args);
    };
    const result = await engine.extractManual(doc, {
        chatId: 'wkw-context',
        messages,
        now: NOW,
        extractor,
        settings: { batchSize: 1, maxCyclesPerRun: 10, maxMessagesPerRun: 10, contextWindow: 8, maxTokenBudget: 2000, maxRetries: 0 },
    });
    assert.equal(result.report.cycles, 10);
    assert.equal(contextLengths[0], 1);
    assert.equal(contextLengths[7], 8);
    assert.equal(contextLengths[9], 8);
    assert.equal(Math.max(...contextLengths), 8);
    assert.equal(prompts.every(prompt => estimateTokens(prompt) <= 2000), true);

    const shortContext = [];
    await engine.extractManual(result.doc, {
        chatId: 'wkw-context',
        messages: makeMessages(20).map((message, index) => ({ ...message, id: `n${index}`, mes: `Other${index} is value${index}.` })),
        now: NOW + 1000,
        extractor: args => {
            shortContext.push(args.rawContext.length);
            return [];
        },
        settings: { batchSize: 1, maxCyclesPerRun: 10, maxMessagesPerRun: 10, contextWindow: 3, maxTokenBudget: 2000, maxRetries: 0 },
    });
    assert.equal(Math.max(...shortContext), 3);

    const longMessages = Array.from({ length: 5 }, (_, i) => ({
        id: `long${i}`,
        name: 'Alice',
        is_user: false,
        mes: `Long${i} ${'word '.repeat(400)} is long${i}.`,
    }));
    const budgetPrompts = [];
    await engine.extractManual(createCanonicalDocument({ metadata: { chatId: 'wkw-budget' } }, { now: NOW }), {
        chatId: 'wkw-budget',
        messages: longMessages,
        now: NOW + 2000,
        extractor: args => {
            budgetPrompts.push(args.prompt);
            return [];
        },
        settings: { batchSize: 1, maxCyclesPerRun: 5, maxMessagesPerRun: 5, contextWindow: 8, maxTokenBudget: 300, maxRetries: 0 },
    });
    assert.equal(budgetPrompts.length, 5);
    assert.equal(budgetPrompts.every(prompt => estimateTokens(prompt) <= 300), true);
    await kernel.dispose();
});

test('WKW retrieves only relevant canonical records and updates existing records instead of duplicating', async () => {
    const { kernel, engine } = await createEngine();
    const doc = createCanonicalDocument({ metadata: { chatId: 'wkw-relevant' } }, { now: NOW });
    const initial = makeMessages(50);
    const first = await engine.extractManual(doc, {
        chatId: 'wkw-relevant',
        messages: initial,
        now: NOW,
        settings: { batchSize: 1, maxCyclesPerRun: 50, maxMessagesPerRun: 50, contextWindow: 8, maxTokenBudget: 2000, maxRelevantRecords: 5, maxRetries: 0 },
    });
    assert.equal(first.report.createdRecords, 50);
    assert.equal(engine.getWkwRecords(first.doc).length, 50);

    const relevant = engine.getRelevantKnowledge(first.doc, 'Item49 unique49', { limit: 5 });
    assert.equal(relevant.records.length <= 5, true);
    assert.equal(relevant.records.some(record => getWkwFact(record).includes('Item49')), true);

    let captured = null;
    const nextMessages = [...initial, { id: 'm50', name: 'Alice', is_user: false, mes: 'Alice knows Item49 is unique49.' }];
    const second = await engine.extractManual(first.doc, {
        chatId: 'wkw-relevant',
        messages: nextMessages,
        now: NOW + 1000,
        extractor: args => {
            captured = args;
            return defaultWkwExtractor(args);
        },
        settings: { batchSize: 1, maxCyclesPerRun: 1, maxMessagesPerRun: 1, contextWindow: 8, maxTokenBudget: 2000, maxRelevantRecords: 5, maxRetries: 0 },
    });
    assert.ok(captured);
    assert.equal(captured.relevantRecords.length <= 5, true);
    assert.equal(captured.relevantRecords.some(record => getWkwFact(record).includes('Item49')), true);
    assert.equal(captured.prompt.includes('Item0 is unique0'), false);
    assert.equal(estimateTokens(captured.prompt) <= 2000, true);
    assert.equal(second.report.createdRecords, 0);
    assert.equal(second.report.updatedRecords, 1);
    assert.equal(engine.getWkwRecords(second.doc).length, 50);
    const updated = engine.getWkwRecords(second.doc).find(record => getWkwFact(record).includes('Item49'));
    assert.equal(updated.extensions.wkw.knownBy.includes('Alice'), true);
    assert.equal(updated.sourceEvidence.length >= 2, true);
    await kernel.dispose();
});

test('WKW retries transient failures and does not advance state on permanent failure', async () => {
    const { kernel, engine } = await createEngine();
    const doc = createCanonicalDocument({ metadata: { chatId: 'wkw-retry' } }, { now: NOW });
    const messages = [{ id: 'm1', name: 'Alice', is_user: false, mes: 'Alice knows the gate is open.' }];
    let attempts = 0;
    const flaky = args => {
        attempts++;
        if (attempts <= 2) throw new Error('transient failure');
        return defaultWkwExtractor(args);
    };
    const recovered = await engine.extractManual(doc, {
        chatId: 'wkw-retry',
        messages,
        now: NOW,
        extractor: flaky,
        settings: { maxRetries: 2, retryDelayMs: 0, batchSize: 1, maxCyclesPerRun: 1, maxMessagesPerRun: 1 },
    });
    assert.equal(attempts, 3);
    assert.equal(recovered.report.retries, 2);
    assert.equal(recovered.report.errors.length, 0);
    assert.equal(recovered.report.createdRecords, 1);
    assert.equal(recovered.report.state.lastError, null);

    const failing = () => { throw new Error('permanent failure'); };
    const failed = await engine.extractManual(doc, {
        chatId: 'wkw-retry',
        messages,
        now: NOW + 1000,
        extractor: failing,
        settings: { maxRetries: 1, retryDelayMs: 0, batchSize: 1, maxCyclesPerRun: 1, maxMessagesPerRun: 1 },
    });
    assert.equal(failed.report.errors.length, 1);
    assert.equal(failed.report.retries, 1);
    assert.equal(failed.report.cycles, 0);
    assert.equal(failed.report.createdRecords, 0);
    assert.equal(failed.report.state.lastError, 'permanent failure');
    assert.equal(Object.keys(failed.report.state.processedHashes).length, 0);

    const retried = await engine.extractManual(failed.doc, {
        chatId: 'wkw-retry',
        messages,
        now: NOW + 2000,
        settings: { maxRetries: 0, batchSize: 1, maxCyclesPerRun: 1, maxMessagesPerRun: 1 },
    });
    assert.equal(retried.report.errors.length, 0);
    assert.equal(retried.report.createdRecords, 1);
    await kernel.dispose();
});

test('WKW retracts stale evidence when a source message is edited', async () => {
    const { kernel, engine } = await createEngine();
    const doc = createCanonicalDocument({ metadata: { chatId: 'wkw-edit' } }, { now: NOW });
    const first = await engine.extractManual(doc, {
        chatId: 'wkw-edit',
        messages: [{ id: 'm1', name: 'Alice', is_user: false, mes: 'Alice knows the gate is open.' }],
        now: NOW,
        settings: { batchSize: 1, maxCyclesPerRun: 1, maxMessagesPerRun: 1, maxRetries: 0 },
    });
    const oldRecord = engine.getWkwRecords(first.doc)[0];
    assert.equal(oldRecord.lifecycle.status, 'active');
    const second = await engine.extractManual(first.doc, {
        chatId: 'wkw-edit',
        messages: [{ id: 'm1', name: 'Alice', is_user: false, mes: 'Alice knows the bridge is safe.' }],
        now: NOW + 1000,
        settings: { batchSize: 1, maxCyclesPerRun: 1, maxMessagesPerRun: 1, maxRetries: 0 },
    });
    const records = engine.getWkwRecords(second.doc);
    assert.equal(records.length, 2);
    const stale = records.find(record => getWkwFact(record) === 'the gate is open');
    const fresh = records.find(record => getWkwFact(record) === 'the bridge is safe');
    assert.equal(stale.lifecycle.status, 'superseded');
    assert.equal(stale.sourceEvidence[0].retracted, true);
    assert.equal(fresh.lifecycle.status, 'active');
    assert.equal(fresh.sourceEvidence[0].retracted, undefined);
    assert.equal(validateCanonicalDocument(second.doc).ok, true);
    await kernel.dispose();
});

test('WKW preserves uncertainty and user-confirmed canon through canonical records', async () => {
    const { kernel, engine } = await createEngine();
    const doc = createCanonicalDocument({ metadata: { chatId: 'wkw-uncertainty' } }, { now: NOW });
    const messages = [
        { id: 'm1', name: 'Narrator', is_user: false, mes: 'I heard the gate is open.' },
        { id: 'm2', name: 'User', is_user: true, mes: '[CANON] The bridge is safe.' },
    ];
    const result = await engine.extractManual(doc, {
        chatId: 'wkw-uncertainty',
        messages,
        now: NOW,
        settings: { batchSize: 1, maxCyclesPerRun: 2, maxMessagesPerRun: 2, maxRetries: 0 },
    });
    const records = engine.getWkwRecords(result.doc);
    const rumour = records.find(record => getWkwFact(record).includes('gate is open'));
    assert.ok(rumour);
    assert.equal(rumour.sourceEvidence[0].kind, 'rumour');
    assert.equal(rumour.confidence <= 0.5, true);
    assert.equal(rumour.extensions.epistemic.establishedTruth, false);
    assert.equal(rumour.extensions.epistemic.requiresConfirmation, true);
    const canon = records.find(record => getWkwFact(record).includes('bridge is safe'));
    assert.ok(canon);
    assert.equal(canon.sourceEvidence[0].kind, 'user_confirmed_canon');
    assert.equal(canon.confidence, 1);
    assert.equal(canon.extensions.epistemic.establishedTruth, true);
    assert.equal(canon.truthStatus, 'true');
    await kernel.dispose();
});

test('WKW handles 100, 500 and 1,000 extraction cycles efficiently with bounded prompts', async () => {
    const { kernel, engine } = await createEngine();
    for (const cycleCount of [100, 500, 1000]) {
        const chatId = `wkw-perf-${cycleCount}`;
        const doc = createCanonicalDocument({ metadata: { chatId } }, { now: NOW });
        const messages = makeMessages(cycleCount);
        let maxPromptTokens = 0;
        let sawOldFact = false;
        const extractor = args => {
            const tokens = estimateTokens(args.prompt);
            if (tokens > maxPromptTokens) maxPromptTokens = tokens;
            if (args.cycle > 20 && args.prompt.includes('Item0 is unique0')) sawOldFact = true;
            return defaultWkwExtractor(args);
        };
        const started = Date.now();
        const result = await engine.extractManual(doc, {
            chatId,
            messages,
            now: NOW,
            extractor,
            settings: {
                batchSize: 1,
                maxCyclesPerRun: cycleCount,
                maxMessagesPerRun: cycleCount,
                contextWindow: 8,
                maxTokenBudget: 2000,
                maxRelevantRecords: 20,
                maxRetries: 0,
            },
        });
        const elapsed = Date.now() - started;
        assert.equal(result.report.cycles, cycleCount);
        assert.equal(result.report.createdRecords, cycleCount);
        assert.equal(result.report.processedMessageIds.length, cycleCount);
        assert.equal(result.report.deferred, 0);
        assert.equal(result.report.errors.length, 0);
        assert.equal(engine.getWkwRecords(result.doc).length, cycleCount);
        assert.equal(validateCanonicalDocument(result.doc).ok, true);
        assert.equal(maxPromptTokens <= 2000, true);
        assert.equal(sawOldFact, false);
        assert.equal(elapsed < 10000, true, `${cycleCount} cycles took ${elapsed}ms`);
    }
    await kernel.dispose();
});

test('WKW module registers its service and exposes defaults', async () => {
    const { kernel, engine } = await createEngine();
    assert.equal(engine instanceof WkwExtractionEngine, true);
    assert.equal(engine.getSettings().contextWindow, 8);
    assert.equal(engine.getSettings({ contextWindow: 12 }).contextWindow, 12);
    assert.equal(typeof engine.runExtraction, 'function');
    assert.equal(typeof engine.maybeExtract, 'function');
    assert.equal(typeof engine.extractManual, 'function');
    assert.equal(typeof engine.getWkwRecords, 'function');
    assert.equal(typeof engine.isKnownBy, 'function');
    await kernel.dispose();
});
