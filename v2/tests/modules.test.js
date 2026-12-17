import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NexusKernel } from '../core/kernel.js';
import { createLogger } from '../core/logger.js';
import { createEventBus } from '../core/events.js';
import { AsyncOperationManager, sleep } from '../core/async.js';
import { ErrorCodes } from '../core/errors.js';
import { deepClone } from '../core/validation.js';
import { createMemoryDomainModule, createDefaultChatMemory, normalizeChatMemory, validateChatMemory, MEMORY_TIERS } from '../domain/memory.js';
import { createCanonicalModelModule } from '../domain/canonical/index.js';
import { createEntityIdentityModule } from '../domain/identity/index.js';
import { createIngestionModule } from '../ingestion/index.js';
import { createWkwModule } from '../wkw/index.js';
import { createEpistemicModule } from '../epistemic/index.js';
import { createTemporalModule } from '../temporal/index.js';
import { createSceneModule } from '../scene/index.js';
import { MemoryStorageAdapter } from '../persistence/storage.js';
import { createChatMemoryModule } from '../persistence/chat-memory.js';
import { createExtractionModule } from '../extraction/extraction-service.js';
import { createReconciliationModule } from '../reconciliation/reconciliation-service.js';
import { createRetrievalModule } from '../retrieval/retrieval-service.js';
import { createPromptModule } from '../prompt/prompt-service.js';
import { createUiModule } from '../ui/ui-service.js';
import { createV1CompatibilityModule } from '../compatibility/v1-bridge.js';
import {
    createSillyTavernPlatform,
    createSillyTavernSettingsStorage,
    createSillyTavernChatAdapter,
    bindSillyTavernEvents,
} from '../compatibility/sillytavern.js';
import { createNexusV2 } from '../bootstrap.js';

const silentLogger = () => createLogger({ name: 'modules-test', level: 'silent' });

test('domain memory normalizes v1 data and validates structure', () => {
    const defaults = createDefaultChatMemory();
    assert.deepEqual(Object.keys(defaults.tiers), [...MEMORY_TIERS]);
    const v1 = {
        version: 1,
        lastProcessedMsgIdx: 4,
        tiers: { recaps: [{ title: 'r' }], wiki: [{ name: 'w' }], unknownTier: [{ x: 1 }] },
        cacheLock: { hits: 2 },
        checkpoints: [{ id: 'cp' }],
        stats: { done: 3 },
        extraField: 'preserved',
    };
    const normalized = normalizeChatMemory(v1);
    assert.equal(normalized.version, 1);
    assert.equal(normalized.lastProcessedMsgIdx, 4);
    assert.deepEqual(normalized.tiers.recaps, [{ title: 'r' }]);
    assert.deepEqual(normalized.tiers.states, []);
    assert.deepEqual(normalized.tiers.unknownTier, [{ x: 1 }]);
    assert.equal(normalized.cacheLock.hits, 2);
    assert.equal(normalized.cacheLock.turnsRemaining, 0);
    assert.equal(normalized.extraField, 'preserved');
    assert.equal(validateChatMemory(normalized).ok, true);
    assert.equal(validateChatMemory({ tiers: { recaps: 'bad' } }).ok, false);
    assert.equal(validateChatMemory(null).ok, false);
});

test('chat memory persistence module stores, updates, lists and removes memories', async () => {
    const kernel = new NexusKernel({ logger: silentLogger() });
    const adapter = new MemoryStorageAdapter();
    kernel.register(createMemoryDomainModule());
    kernel.register(createChatMemoryModule({ adapter, namespace: 'testNs' }));
    await kernel.boot();
    const store = kernel.getService('persistence.chat-memory');
    const saved = await store.save('chat-1', { tiers: { recaps: [{ title: 'one' }] } });
    assert.equal(saved.tiers.recaps.length, 1);
    assert.equal(saved.tiers.wiki.length, 0);
    const loaded = await store.load('chat-1');
    assert.deepEqual(loaded.tiers.recaps, [{ title: 'one' }]);
    const updated = await store.update('chat-1', memory => {
        memory.tiers.pinned.push({ title: 'canon' });
        return memory;
    });
    assert.equal(updated.tiers.pinned.length, 1);
    assert.deepEqual(await store.listChatIds(), ['chat-1']);
    assert.equal(await store.has('chat-1'), true);
    await store.remove('chat-1');
    assert.equal(await store.has('chat-1'), false);
    assert.deepEqual(await store.listChatIds(), []);
    await kernel.dispose();
});

test('extraction pipeline selects extractors, validates results and isolates failures', async () => {
    const kernel = new NexusKernel({ logger: silentLogger() });
    kernel.register(createMemoryDomainModule());
    kernel.register(createExtractionModule());
    await kernel.boot();
    const service = kernel.getService('extraction.service');
    service.registerExtractor({
        id: 'good',
        supports: request => request.type === 'chat',
        extract: async request => ({ facts: [request.text] }),
        validate: result => Array.isArray(result.facts),
    });
    service.registerExtractor({
        id: 'bad',
        supports: () => true,
        extract: async () => { throw new Error('extractor failed'); },
    });
    service.registerExtractor({
        id: 'invalid',
        supports: () => true,
        extract: async () => ({ facts: 'not-array' }),
        validate: result => Array.isArray(result.facts),
    });
    const report = await service.extract({ type: 'chat', text: 'hello' });
    assert.equal(report.results.length, 1);
    assert.equal(report.results[0].extractorId, 'good');
    assert.equal(report.errors.length, 2);
    assert.equal(report.errors[0].error.code, ErrorCodes.EXTRACTION_FAILED);
    assert.equal(report.errors[1].error.code, ErrorCodes.VALIDATION_ERROR);
    await assert.rejects(() => service.extract({ type: 'chat', text: 'x' }, { failFast: true }), error => error.code === ErrorCodes.EXTRACTION_FAILED);

    const controller = new AbortController();
    service.registerExtractor({
        id: 'slow',
        supports: () => true,
        extract: async (_request, { signal }) => sleep(1000, signal),
    });
    const pending = service.extract({ type: 'chat', text: 'x' }, { signal: controller.signal, extractorId: 'slow' });
    controller.abort();
    await assert.rejects(() => pending, error => error.code === ErrorCodes.OPERATION_ABORTED);
    await kernel.dispose();
});

test('reconciliation pipeline runs strategies and reports decisions and errors', async () => {
    const kernel = new NexusKernel({ logger: silentLogger() });
    kernel.register(createMemoryDomainModule());
    kernel.register(createCanonicalModelModule());
    kernel.register(createEntityIdentityModule());
    kernel.register(createIngestionModule());
    kernel.register(createWkwModule());
    kernel.register(createEpistemicModule());
    kernel.register(createTemporalModule());
    kernel.register(createSceneModule());
    kernel.register(createReconciliationModule());
    await kernel.boot();
    const service = kernel.getService('reconciliation.service');
    service.registerStrategy({ id: 'merge', reconcile: async candidate => ({ operation: 'merge', candidate }) });
    service.registerStrategy({ id: 'broken', reconcile: async () => { throw new Error('broken'); } });
    const report = await service.reconcile({ id: 'c1' }, { memory: {} });
    assert.equal(report.decisions.length, 1);
    assert.equal(report.decisions[0].strategyId, 'merge');
    assert.equal(report.decisions[0].decision.operation, 'merge');
    assert.equal(report.errors.length, 1);
    assert.equal(report.errors[0].error.code, ErrorCodes.RECONCILIATION_FAILED);
    await kernel.dispose();
});

test('retrieval pipeline orders providers, enforces token budget and isolates failures', async () => {
    const kernel = new NexusKernel({ logger: silentLogger() });
    kernel.register(createMemoryDomainModule());
    kernel.register(createRetrievalModule());
    await kernel.boot();
    const service = kernel.getService('retrieval.service');
    service.registerProvider({ id: 'low', priority: 1, retrieve: () => 'low text' });
    service.registerProvider({ id: 'high', priority: 10, retrieve: () => 'high text' });
    service.registerProvider({ id: 'broken', priority: 5, retrieve: () => { throw new Error('provider failed'); } });
    const report = await service.retrieve('query', { maxTokens: 3 });
    assert.equal(report.sections.length, 2);
    assert.equal(report.sections[0].providerId, 'high');
    assert.equal(report.sections[0].included, true);
    assert.equal(report.sections[1].providerId, 'low');
    assert.equal(report.sections[1].included, false);
    assert.equal(report.text, 'high text');
    assert.equal(report.errors.length, 1);
    assert.equal(report.errors[0].error.code, ErrorCodes.RETRIEVAL_FAILED);
    await kernel.dispose();
});

test('prompt service manages slots and applies them through the platform', async () => {
    const calls = [];
    const platform = {
        async setExtensionPrompt(...args) { calls.push(args); },
    };
    const kernel = new NexusKernel({ logger: silentLogger(), platform });
    kernel.register(createMemoryDomainModule());
    kernel.register(createRetrievalModule());
    kernel.register(createPromptModule());
    await kernel.boot();
    const service = kernel.getService('prompt.service');
    service.setSlot('static', { text: 'canon', placement: 0, depth: 4, role: 1 });
    service.setSlot('dynamic', { text: 'recap', placement: 1, depth: 2, scan: true });
    assert.equal(service.listSlots().length, 2);
    assert.equal(await service.applyAll(), 2);
    assert.deepEqual(calls[0], ['static', 'canon', 0, 4, false, 1]);
    assert.deepEqual(calls[1], ['dynamic', 'recap', 1, 2, true, 0]);
    assert.equal(await service.clearSlot('static'), true);
    assert.deepEqual(calls[2], ['static', '', 0, 4, false, 1]);
    assert.equal(service.getSlot('static'), null);
    assert.equal(await service.clearAll(), 1);
    assert.equal(service.listSlots().length, 0);
    await kernel.dispose();

    const noPlatform = new NexusKernel({ logger: silentLogger() });
    noPlatform.register(createMemoryDomainModule());
    noPlatform.register(createRetrievalModule());
    noPlatform.register(createPromptModule());
    await noPlatform.boot();
    const serviceWithoutPlatform = noPlatform.getService('prompt.service');
    serviceWithoutPlatform.setSlot('x', { text: 'y' });
    await assert.rejects(() => serviceWithoutPlatform.applySlot('x'), error => error.code === ErrorCodes.PROMPT_FAILED);
    await noPlatform.dispose();
});

test('ui service mounts and unmounts through the platform', async () => {
    const calls = [];
    const platform = {
        async renderTemplate(name) { calls.push(['render', name]); return '<div id="nexus-memory-v2-settings"></div>'; },
        async appendSettingsHtml(html, selector) { calls.push(['append', html, selector]); },
        async removeElement(id) { calls.push(['remove', id]); },
    };
    const kernel = new NexusKernel({ logger: silentLogger(), platform });
    kernel.register(createMemoryDomainModule());
    kernel.register(createCanonicalModelModule());
    kernel.register(createEntityIdentityModule());
    kernel.register(createChatMemoryModule({ adapter: new MemoryStorageAdapter() }));
    kernel.register(createExtractionModule());
    kernel.register(createIngestionModule());
    kernel.register(createWkwModule());
    kernel.register(createEpistemicModule());
    kernel.register(createTemporalModule());
    kernel.register(createSceneModule());
    kernel.register(createReconciliationModule());
    kernel.register(createRetrievalModule());
    kernel.register(createPromptModule());
    kernel.register(createUiModule({ autoMount: false }));
    await kernel.boot();
    const service = kernel.getService('ui.service');
    assert.equal(service.isMounted(), false);
    assert.equal(await service.mount({ templateName: 'settings', targetSelector: '#extensions_settings2', rootId: 'nexus-memory-v2-settings' }), true);
    assert.equal(service.isMounted(), true);
    assert.equal(await service.mount(), false);
    assert.equal(await service.unmount(), true);
    assert.equal(service.isMounted(), false);
    assert.deepEqual(calls, [
        ['render', 'settings'],
        ['append', '<div id="nexus-memory-v2-settings"></div>', '#extensions_settings2'],
        ['remove', 'nexus-memory-v2-settings'],
    ]);
    await kernel.dispose();
});

test('v1 compatibility reads legacy data without mutating it', async () => {
    const extensionSettings = {
        nexusMemory: { enabled: true, budgets: { wiki: 500 } },
        nexusMemoryInlineAvatars: { enabled: true, characters: { c1: { name: 'A' } } },
    };
    const chatMetadata = {
        nexusMemory: { version: 1, tiers: { recaps: [{ title: 'legacy' }] } },
        whoKnowsWhat: { lastProcessedMsgIdx: 2, items: [{ fact: 'secret', knownBy: ['A'] }] },
    };
    const platform = {
        getExtensionSettings: () => extensionSettings,
        getChatMetadata: () => chatMetadata,
    };
    const kernel = new NexusKernel({ logger: silentLogger(), platform });
    kernel.register(createMemoryDomainModule());
    kernel.register(createV1CompatibilityModule());
    await kernel.boot();
    const compat = kernel.getService('compatibility.v1');
    assert.equal(compat.hasV1Data(), true);
    const settings = compat.readV1Settings();
    assert.equal(settings.enabled, true);
    settings.enabled = false;
    assert.equal(extensionSettings.nexusMemory.enabled, true);
    const memory = compat.readV1ChatMemory();
    assert.deepEqual(memory.tiers.recaps, [{ title: 'legacy' }]);
    assert.equal(memory.tiers.wiki.length, 0);
    const wkw = compat.readV1WkwData();
    assert.equal(wkw.lastProcessedMsgIdx, 2);
    assert.equal(wkw.items.length, 1);
    assert.equal(compat.readV1InlineAvatars().enabled, true);
    const snapshot = compat.getV1Snapshot();
    assert.equal(snapshot.settings.enabled, true);
    assert.equal(snapshot.chatMemory.tiers.recaps.length, 1);
    await kernel.dispose();
});

test('SillyTavern compatibility adapter bridges context, storage, chat metadata and events', async () => {
    const listeners = new Map();
    const eventSource = {
        on(name, handler) {
            if (!listeners.has(name)) listeners.set(name, new Set());
            listeners.get(name).add(handler);
        },
        removeListener(name, handler) { listeners.get(name)?.delete(handler); },
        emit(name, payload) { for (const handler of listeners.get(name) || []) handler(payload); },
    };
    const localStorageData = new Map();
    const localStorage = {
        getItem: key => (localStorageData.has(key) ? localStorageData.get(key) : null),
        setItem: (key, value) => localStorageData.set(key, String(value)),
    };
    const target = { inserted: [], insertAdjacentHTML(_position, html) { this.inserted.push(html); } };
    const document = {
        querySelector: selector => (selector === '#extensions_settings2' ? target : null),
        getElementById: () => null,
    };
    const ctx = {
        extensionSettings: {},
        chatMetadata: {},
        chat: [{ mes: 'hi' }],
        chatId: 'chat-42',
        eventSource,
        eventTypes: { MESSAGE_RECEIVED: 'message_received' },
        extensionPromptTypes: { IN_CHAT: 1 },
        saveMetadata: async () => { ctx.savedMetadata = true; return true; },
        saveSettingsDebounced: () => { ctx.savedSettings = true; },
        setExtensionPrompt: (...args) => { ctx.lastPrompt = args; },
    };
    const st = {
        getContext: () => ctx,
        renderExtensionTemplateAsync: async (folder, name) => `<div data-folder="${folder}" data-name="${name}"></div>`,
        document,
        localStorage,
        extFolder: 'third-party/SillyTavern-NexusMemory',
    };
    const platform = createSillyTavernPlatform(st);
    assert.equal(platform.getChatId(), 'chat-42');
    assert.equal(platform.getChat().length, 1);
    assert.equal(platform.getPromptTypes().IN_CHAT, 1);
    await platform.setExtensionPrompt('k', 'v', 1, 2, false, 0);
    assert.deepEqual(ctx.lastPrompt, ['k', 'v', 1, 2, false, 0]);
    assert.equal(await platform.renderTemplate('settings'), '<div data-folder="third-party/SillyTavern-NexusMemory" data-name="settings"></div>');
    await platform.appendSettingsHtml('<div></div>', '#extensions_settings2');
    assert.equal(target.inserted.length, 1);

    const settingsStorage = createSillyTavernSettingsStorage(platform, { namespace: 'nexusMemoryV2', backupKey: 'backup' });
    await settingsStorage.write({ version: 2, enabled: true });
    assert.deepEqual(ctx.extensionSettings.nexusMemoryV2, { version: 2, enabled: true });
    assert.equal(ctx.savedSettings, true);
    assert.deepEqual(await settingsStorage.read(), { version: 2, enabled: true });

    const chatAdapter = createSillyTavernChatAdapter(platform, { namespace: 'nexusMemoryV2' });
    await chatAdapter.write('ignored', { tiers: { recaps: [] } });
    assert.equal(ctx.savedMetadata, true);
    assert.deepEqual(await chatAdapter.read(), { tiers: { recaps: [] } });
    assert.deepEqual(await chatAdapter.keys(), ['nexusMemoryV2:chat:chat-42']);
    await chatAdapter.remove();
    assert.equal(await chatAdapter.read(), null);

    const events = createEventBus({ logger: silentLogger() });
    const received = [];
    events.on('st:message', payload => received.push(payload));
    const unbind = bindSillyTavernEvents(platform, events, [{ eventName: 'message_received', nexusEvent: 'st:message' }]);
    eventSource.emit('message_received', { id: 1 });
    await sleep(0);
    assert.deepEqual(received, [{ id: 1 }]);
    unbind();
    eventSource.emit('message_received', { id: 2 });
    await sleep(0);
    assert.deepEqual(received, [{ id: 1 }]);
});

test('bootstrap composes the full modular monolith and shuts down cleanly', async () => {
    const settingsData = { value: null };
    const settingsStorage = {
        async read() { return deepClone(this.value); },
        async write(value) { this.value = deepClone(value); },
    };
    const calls = [];
    const platform = {
        async renderTemplate(name) { calls.push(['render', name]); return '<div id="nexus-memory-v2-settings"></div>'; },
        async appendSettingsHtml(html, selector) { calls.push(['append', html, selector]); },
        async removeElement(id) { calls.push(['remove', id]); },
        async setExtensionPrompt(...args) { calls.push(['prompt', ...args]); },
    };
    const app = createNexusV2({
        platform,
        storage: settingsStorage,
        chatAdapter: new MemoryStorageAdapter(),
        logger: silentLogger(),
        autoMount: true,
    });
    await app.boot();
    assert.equal(app.healthCheck().healthy, true);
    assert.deepEqual(app.kernel.getOrder(), [
        'domain.memory',
        'domain.canonical',
        'domain.identity',
        'persistence.chat-memory',
        'persistence.canonical',
        'interchange.nif',
        'jobs.service',
        'extraction.service',
        'extraction.ai',
        'ingestion.service',
        'wkw.service',
        'epistemic.service',
        'temporal.service',
        'scene.service',
        'reconciliation.service',
        'views.service',
        'jobs.handlers',
        'retrieval.service',
        'prompt.service',
        'ui.service',
        'compatibility.v1',
        'integration.sillytavern',
        'migration.v1',
        'compatibility.slash-commands',
    ]);
    assert.equal(app.config.isLoaded(), true);
    assert.equal(app.getService('ui.service').isMounted(), true);
    assert.equal(calls[0][0], 'render');
    assert.equal(calls[0][1], 'settings');
    assert.equal(calls[1][0], 'append');
    const store = app.getService('persistence.chat-memory');
    await store.save('c1', { tiers: { pinned: [{ title: 'p' }] } });
    assert.equal((await store.load('c1')).tiers.pinned.length, 1);
    const report = await app.shutdown();
    assert.equal(report.ok, true);
    assert.equal(app.kernel.state, 'disposed');
    assert.equal(app.healthCheck().healthy, false);
    assert.equal(calls.at(-1)[0], 'remove');
});

test('v2 modules contain no Scenario Importer/Exporter or external platform dependencies', () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), '..');
    const files = readdirSync(root, { recursive: true }).filter(file => file.endsWith('.js') && !file.startsWith('tests'));
    const forbidden = ['Scenario-Importer', 'Scenario-Exporter', 'scenarioImporter', 'scenarioExporter', 'six-platform', 'platforms/'];
    for (const file of files) {
        const content = readFileSync(join(root, file), 'utf8');
        for (const token of forbidden) {
            assert.equal(content.includes(token), false, `${file} must not reference ${token}`);
        }
    }
});
