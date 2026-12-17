import test from 'node:test';
import assert from 'node:assert/strict';
import { createLogger } from '../core/logger.js';
import { sleep } from '../core/async.js';
import { deepClone } from '../core/validation.js';
import { createNexusV2 } from '../bootstrap.js';
import { createCanonicalDocument, createRecord } from '../domain/canonical/index.js';
import { MemoryStorageAdapter } from '../persistence/storage.js';
import {
    createSillyTavernPlatform,
    createSillyTavernSettingsStorage,
    createSillyTavernChatAdapter,
} from '../compatibility/sillytavern.js';

const NOW = Date.UTC(2026, 0, 1, 0, 0, 0);
const silentLogger = () => createLogger({ name: 'sillytavern-integration-test', level: 'silent' });

function createEventSource() {
    const listeners = new Map();
    return {
        listeners,
        on(name, handler) {
            if (!listeners.has(name)) listeners.set(name, new Set());
            listeners.get(name).add(handler);
        },
        removeListener(name, handler) {
            listeners.get(name)?.delete(handler);
        },
        off(name, handler) {
            listeners.get(name)?.delete(handler);
        },
        emit(name, payload) {
            for (const handler of [...(listeners.get(name) || [])]) handler(payload);
        },
        count(name) {
            return listeners.get(name)?.size || 0;
        },
        total() {
            let total = 0;
            for (const set of listeners.values()) total += set.size;
            return total;
        },
    };
}

function createWorldInfo() {
    const books = new Map();
    const world_names = [];
    return {
        books,
        world_names,
        async createNewWorldInfo(name) {
            if (!books.has(name)) books.set(name, { entries: {} });
            if (!world_names.includes(name)) world_names.push(name);
        },
        async loadWorldInfo(name) {
            return books.has(name) ? deepClone(books.get(name)) : null;
        },
        async saveWorldInfo(name, data) {
            books.set(name, deepClone(data));
        },
    };
}

function makeEventTypes() {
    return {
        MESSAGE_RECEIVED: 'message_received',
        MESSAGE_SENT: 'message_sent',
        MESSAGE_EDITED: 'message_edited',
        MESSAGE_UPDATED: 'message_updated',
        MESSAGE_DELETED: 'message_deleted',
        MESSAGE_SWIPED: 'message_swiped',
        MESSAGE_REGENERATED: 'message_regenerated',
        CHAT_CHANGED: 'chat_changed',
        CHAT_LOADED: 'chat_loaded',
        GENERATION_STARTED: 'generation_started',
        GENERATION_ENDED: 'generation_ended',
        GENERATION_STOPPED: 'generation_stopped',
        SETTINGS_UPDATED: 'settings_updated',
        EXTENSION_SETTINGS_LOADED: 'extension_settings_loaded',
        APP_READY: 'app_ready',
        CHARACTER_MESSAGE_RENDERED: 'character_message_rendered',
        USER_MESSAGE_RENDERED: 'user_message_rendered',
    };
}

function makeGenerationConfig() {
    return {
        connectionManager: {
            profiles: [
                { id: 'profile-1', name: 'Gemini Profile', api: 'gemini', model: 'gemini-2.5-pro', secretId: 'secret-1' },
                { id: 'profile-2', name: 'OpenAI Profile', api: 'openai', model: 'gpt-4.1', secretId: 'secret-2' },
            ],
            selectedProfile: 'profile-1',
        },
        connectionProfiles: [{ id: 'profile-1', model: 'gemini-2.5-pro' }],
        selectedProfile: 'profile-1',
        provider: 'gemini',
        api: 'gemini',
        model: 'gemini-2.5-pro',
        chatCompletionSettings: { model: 'gemini-2.5-pro', temperature: 0.7, max_tokens: 2048, top_p: 0.9 },
        generation_settings: { temperature: 0.7, max_tokens: 2048, top_p: 0.9, top_k: 40 },
        generationSettings: { temperature: 0.7, max_tokens: 2048 },
        textgen_settings: { temp: 0.7, max_length: 2048 },
        preset: 'my-preset',
        presetName: 'my-preset',
        presets: { 'my-preset': { temperature: 0.7, max_tokens: 2048 } },
        customHeaders: { 'X-Custom-Header': 'keep-me' },
        headers: { Authorization: 'Bearer keep-me' },
        gemini: { thinking: false, noThink: true, thinkingBudget: 0 },
        thinking: false,
        noThink: true,
        disableThinking: true,
        geminiBlockNone: true,
        providerOptions: { gemini: { thinkingConfig: { thinkingBudget: 0, includeThoughts: false } } },
        providerSpecificOptions: { safetySettings: [{ category: 'HARM', threshold: 'BLOCK_NONE' }] },
        generationParameters: { temperature: 0.7, maxTokens: 2048, topP: 0.9, topK: 40, seed: 42 },
        params: { temperature: 0.7, maxTokens: 2048 },
        temperature: 0.7,
        maxTokens: 2048,
        topP: 0.9,
        topK: 40,
        frequencyPenalty: 0.1,
        presencePenalty: 0.2,
        stop: ['END'],
        seed: 42,
        stream: true,
        apiUrl: 'https://generation.example/v1',
        custom_url: 'https://generation.example/v1',
        secretId: 'secret-1',
        reasoningEffort: 'high',
        thinkingBudget: 0,
        includeThoughts: false,
        safetySettings: [{ category: 'HARM', threshold: 'BLOCK_NONE' }],
    };
}

async function createHarness({
    chat = [],
    chatId = 'chat-1',
    extensionSettings = {},
    chatMetadata = {},
    worldInfo = createWorldInfo(),
    integrationDefaults = {},
    icaDecorator = null,
    generationConfig = makeGenerationConfig(),
} = {}) {
    const eventSource = createEventSource();
    const eventTypes = makeEventTypes();
    const ctx = {
        eventSource,
        eventTypes,
        chat,
        chatId,
        chatMetadata,
        extensionSettings,
        extensionPromptTypes: { NONE: -1, IN_PROMPT: 0, IN_CHAT: 1, BEFORE_PROMPT: 2 },
        name2: 'Alice',
        characters: [{ name: 'Alice', avatar: 'Alice.png' }],
        ...generationConfig,
        promptCalls: [],
        savedMetadata: 0,
        savedSettings: 0,
        saveMetadata: async () => { ctx.savedMetadata++; return true; },
        saveSettingsDebounced: () => { ctx.savedSettings++; },
        setExtensionPrompt: (...args) => { ctx.promptCalls.push(args); },
    };
    const st = {
        getContext: () => ctx,
        worldInfo,
        renderExtensionTemplateAsync: async () => '<div id="nexus-memory-v2-settings"></div>',
        document: { querySelector: () => null, getElementById: () => null },
        localStorage: { getItem: () => null, setItem: () => {} },
        extFolder: 'third-party/SillyTavern-NexusMemory',
    };
    const platform = createSillyTavernPlatform(st);
    const storage = createSillyTavernSettingsStorage(platform, { namespace: 'nexusMemoryV2' });
    const chatAdapter = createSillyTavernChatAdapter(platform, { namespace: 'nexusMemoryV2' });
    const canonicalAdapter = createSillyTavernChatAdapter(platform, { namespace: 'nexusMemoryV2Canonical' });
    const jobAdapter = new MemoryStorageAdapter();
    const app = createNexusV2({
        platform,
        storage,
        chatAdapter,
        canonicalAdapter,
        jobAdapter,
        logger: silentLogger(),
        defaults: {
            jobs: { wkwDebounceMs: 0 },
            integration: { contextRefreshDebounceMs: 0, autoWkw: false, ...integrationDefaults },
        },
    });
    await app.boot();
    const integration = app.getService('integration.sillytavern');
    if (icaDecorator) integration._ica.decorator = icaDecorator;
    const jobs = app.getService('jobs.service');
    const store = app.getService('persistence.canonical');
    return { app, platform, ctx, eventSource, eventTypes, worldInfo, integration, jobs, store, generationConfig, extensionSettings, chatMetadata };
}

function storyScope(storyId = 'chat-1') {
    return { kind: 'story', id: storyId, label: storyId, metadata: { owner: storyId, shared: false } };
}

function makeFact(id, statement, storyId = 'chat-1') {
    return createRecord('fact', {
        id,
        statement,
        scope: storyScope(storyId),
        sourceEvidence: [{ kind: 'direct_statement', ref: `message:${id}`, messageId: id, excerpt: statement, confidence: 0.9 }],
        confidence: 0.9,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
    }, { now: NOW });
}

function makeRule(id, name, description, storyId = 'chat-1') {
    return createRecord('rule', {
        id,
        name,
        description,
        ruleType: 'world_rule',
        scope: storyScope(storyId),
        sourceEvidence: [{ kind: 'direct_statement', ref: `message:${id}`, messageId: id, excerpt: description, confidence: 0.9 }],
        confidence: 0.9,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
    }, { now: NOW });
}

test('integration registers all required lifecycle events and cleans up listeners on stop and reinit', async () => {
    const harness = await createHarness();
    const { integration, eventSource, app } = harness;
    const registered = integration.getRegisteredEvents();
    for (const eventName of Object.values(makeEventTypes())) {
        assert.equal(registered.includes(eventName), true, `missing event ${eventName}`);
        assert.equal(eventSource.count(eventName), 1, `expected one listener for ${eventName}`);
    }
    await integration.stop();
    assert.equal(eventSource.total(), 0);
    assert.equal(integration.getRegisteredEvents().length, 0);
    await integration.start();
    for (const eventName of Object.values(makeEventTypes())) {
        assert.equal(eventSource.count(eventName), 1, `expected one listener after reinit for ${eventName}`);
    }
    await integration.stop();
    assert.equal(eventSource.total(), 0);
    await app.shutdown();
});

test('integration processes received and sent messages incrementally and deduplicates repeated events', async () => {
    const chat = [
        { name: 'User', is_user: true, mes: 'Hello Alice.' },
        { name: 'Alice', is_user: false, mes: 'Alice guards the North Gate.' },
    ];
    const harness = await createHarness({ chat });
    const { integration, jobs, store, eventSource, eventTypes, ctx } = harness;
    eventSource.emit(eventTypes.MESSAGE_RECEIVED, 1);
    await integration.waitForIdle({ timeoutMs: 2000 });
    const doc = await store.load('chat-1', { now: NOW });
    assert.ok(doc);
    const state = doc.extensions.ingestion;
    assert.equal(Object.keys(state.messages).length, 1);
    const ingestJobs = jobs.listJobs({ type: 'ingestion.ingestMessage' });
    assert.equal(ingestJobs.length, 1);
    assert.equal(ingestJobs[0].status, 'completed');
    assert.equal(jobs.listJobs({ type: 'ingestion.ingestChat' }).length, 0);

    eventSource.emit(eventTypes.MESSAGE_RECEIVED, 1);
    await integration.waitForIdle({ timeoutMs: 2000 });
    assert.equal(jobs.listJobs({ type: 'ingestion.ingestMessage' }).length, 1);

    eventSource.emit(eventTypes.MESSAGE_SENT, 0);
    await integration.waitForIdle({ timeoutMs: 2000 });
    const updated = await store.load('chat-1', { now: NOW });
    assert.equal(Object.keys(updated.extensions.ingestion.messages).length, 2);
    assert.equal(jobs.listJobs({ type: 'ingestion.ingestMessage' }).length, 2);
    assert.equal(ctx.savedMetadata > 0, true);
    await harness.app.shutdown();
});

test('integration independently controls automatic Dynamic Wiki and Character States extraction', async () => {
    const chat = [{ name: 'Alice', is_user: false, mes: 'Alice is brave and currently at the North Gate.' }];
    const harness = await createHarness({
        chat,
        integrationDefaults: { autoDynamicWiki: false, autoCharacterStates: true },
    });
    const { integration, jobs, eventSource, eventTypes } = harness;
    eventSource.emit(eventTypes.MESSAGE_RECEIVED, 0);
    await integration.waitForIdle({ timeoutMs: 2000 });
    const job = jobs.listJobs({ type: 'ingestion.ingestMessage' })[0];
    assert.ok(job);
    assert.deepEqual(job.payload.options.recordTypes, ['knowledge_claim', 'state']);

    integration.config.set('integration.autoDynamicWiki', true);
    integration.config.set('integration.autoCharacterStates', false);
    eventSource.emit(eventTypes.MESSAGE_UPDATED, 0);
    await integration.waitForIdle({ timeoutMs: 2000 });
    const updatedJobs = jobs.listJobs({ type: 'ingestion.ingestMessage' });
    assert.deepEqual(updatedJobs.at(-1).payload.options.recordTypes, ['fact', 'event', 'relationship', 'rule']);
    await harness.app.shutdown();
});

test('integration handles edits, swipes, regeneration and deletions with duplicate-safe incremental updates', async () => {
    const chat = [
        { name: 'User', is_user: true, mes: 'Hello Alice.' },
        { name: 'Alice', is_user: false, mes: 'Alice guards the North Gate.', swipe_id: 0, swipes: ['Alice guards the North Gate.'] },
    ];
    const harness = await createHarness({ chat });
    const { integration, store, eventSource, eventTypes } = harness;
    eventSource.emit(eventTypes.MESSAGE_RECEIVED, 1);
    await integration.waitForIdle({ timeoutMs: 2000 });
    let doc = await store.load('chat-1', { now: NOW });
    let entry = Object.values(doc.extensions.ingestion.messages)[0];
    const initialRevision = entry.revision;
    const initialHash = entry.contentHash;

    chat[1].mes = 'Alice guards the South Gate.';
    eventSource.emit(eventTypes.MESSAGE_EDITED, 1);
    await integration.waitForIdle({ timeoutMs: 2000 });
    doc = await store.load('chat-1', { now: NOW });
    entry = doc.extensions.ingestion.messages[entry.id];
    assert.equal(entry.revision, initialRevision + 1);
    assert.notEqual(entry.contentHash, initialHash);
    assert.equal(entry.edits.length, 1);

    chat[1].mes = 'Alice guards the East Gate.';
    chat[1].swipe_id = 1;
    chat[1].swipes.push('Alice guards the East Gate.');
    eventSource.emit(eventTypes.MESSAGE_SWIPED, 1);
    await integration.waitForIdle({ timeoutMs: 2000 });
    doc = await store.load('chat-1', { now: NOW });
    entry = doc.extensions.ingestion.messages[entry.id];
    assert.equal(entry.swipes.length >= 1, true);
    assert.equal(entry.contentHash.includes('_'), true);

    chat[1].mes = 'Alice guards the West Gate.';
    chat[1].swipe_id = 2;
    chat[1].swipes.push('Alice guards the West Gate.');
    eventSource.emit(eventTypes.MESSAGE_REGENERATED, 1);
    await integration.waitForIdle({ timeoutMs: 2000 });
    doc = await store.load('chat-1', { now: NOW });
    entry = doc.extensions.ingestion.messages[entry.id];
    assert.equal(entry.edits.length >= 2, true);

    eventSource.emit(eventTypes.MESSAGE_DELETED, 1);
    await integration.waitForIdle({ timeoutMs: 2000 });
    doc = await store.load('chat-1', { now: NOW });
    entry = doc.extensions.ingestion.messages[entry.id];
    assert.equal(entry.status, 'deleted');
    const deletedRevision = entry.revision;
    eventSource.emit(eventTypes.MESSAGE_DELETED, 1);
    await integration.waitForIdle({ timeoutMs: 2000 });
    doc = await store.load('chat-1', { now: NOW });
    assert.equal(doc.extensions.ingestion.messages[entry.id].revision, deletedRevision);
    await harness.app.shutdown();
});

test('integration preserves event ordering for rapid message updates', async () => {
    const chat = [{ name: 'Alice', is_user: false, mes: 'First version.' }];
    const harness = await createHarness({ chat });
    const { integration, store, eventSource, eventTypes } = harness;
    eventSource.emit(eventTypes.MESSAGE_RECEIVED, 0);
    chat[0].mes = 'Second version.';
    eventSource.emit(eventTypes.MESSAGE_EDITED, 0);
    chat[0].mes = 'Third version.';
    eventSource.emit(eventTypes.MESSAGE_UPDATED, 0);
    await integration.waitForIdle({ timeoutMs: 3000 });
    const doc = await store.load('chat-1', { now: NOW });
    const entries = Object.values(doc.extensions.ingestion.messages);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].status, 'active');
    assert.equal(entries[0].edits.length >= 1, true);
    const jobs = harness.jobs.listJobs({ type: 'ingestion.ingestMessage' });
    assert.equal(jobs.every(job => job.status === 'completed'), true);
    await harness.app.shutdown();
});

test('integration handles chat changes, chat loading and discards stale queued work', async () => {
    const chatA = [{ name: 'Alice', is_user: false, mes: 'Alice is at the North Gate.' }];
    const harness = await createHarness({ chat: chatA, chatId: 'chat-a' });
    const { integration, store, eventSource, eventTypes, ctx, jobs } = harness;
    eventSource.emit(eventTypes.CHAT_LOADED, { chatId: 'chat-a' });
    await integration.waitForIdle({ timeoutMs: 3000 });
    const docA = await store.load('chat-a', { now: NOW });
    assert.ok(docA);
    assert.equal(Object.keys(docA.extensions.ingestion.messages).length, 1);
    assert.equal(jobs.listJobs({ type: 'ingestion.ingestChat' }).length, 1);

    eventSource.emit(eventTypes.CHAT_LOADED, { chatId: 'chat-a' });
    await integration.waitForIdle({ timeoutMs: 3000 });
    assert.equal(jobs.listJobs({ type: 'ingestion.ingestChat' }).length, 1);

    const chatB = [{ name: 'Bob', is_user: false, mes: 'Bob is at the South Gate.' }];
    ctx.chatId = 'chat-b';
    ctx.chat = chatB;
    eventSource.emit(eventTypes.CHAT_CHANGED, { chatId: 'chat-b' });
    eventSource.emit(eventTypes.CHAT_LOADED, { chatId: 'chat-b' });
    await integration.waitForIdle({ timeoutMs: 3000 });
    const docB = await store.load('chat-b', { now: NOW });
    assert.ok(docB);
    assert.equal(Object.keys(docB.extensions.ingestion.messages).length, 1);
    assert.equal(ctx.promptCalls.some(call => call[0] === 'nexus_memory_v2_static' && call[1] === ''), true);

    const beforeJobs = jobs.listJobs({ type: 'ingestion.ingestMessage' }).length;
    ctx.chatId = 'chat-c';
    ctx.chat = [{ name: 'Carol', is_user: false, mes: 'Carol guards the East Gate.' }];
    eventSource.emit(eventTypes.MESSAGE_RECEIVED, 0);
    eventSource.emit(eventTypes.CHAT_CHANGED, { chatId: 'chat-c' });
    await integration.waitForIdle({ timeoutMs: 3000 });
    assert.equal(jobs.listJobs({ type: 'ingestion.ingestMessage' }).length, beforeJobs);
    await harness.app.shutdown();
});

test('integration integrates context construction into generation lifecycle and clears prompt slots on chat change', async () => {
    const harness = await createHarness({ chat: [{ name: 'Alice', is_user: false, mes: 'Alice guards the North Gate.' }] });
    const { integration, store, eventSource, eventTypes, ctx } = harness;
    const alice = createRecord('entity', {
        id: 'ent_alice',
        name: 'Alice',
        entityType: 'character',
        scope: storyScope('chat-1'),
        sourceEvidence: [{ kind: 'direct_statement', ref: 'message:1', messageId: '1', excerpt: 'Alice', confidence: 0.9 }],
        confidence: 0.9,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: {},
    }, { now: NOW });
    const state = createRecord('state', {
        id: 'state_1',
        subjectId: alice.id,
        stateType: 'mood',
        value: 'alert',
        description: 'Alice is alert.',
        scope: storyScope('chat-1'),
        sourceEvidence: [{ kind: 'direct_statement', ref: 'message:2', messageId: '2', excerpt: 'Alice is alert.', confidence: 0.9 }],
        confidence: 0.9,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
    }, { now: NOW });
    const doc = createCanonicalDocument({
        records: [
            alice,
            makeRule('rule_1', 'Gate Rule', 'Only guards may open the North Gate.'),
            makeFact('fact_1', 'Alice guards the North Gate.'),
            state,
        ],
        metadata: { chatId: 'chat-1' },
    }, { now: NOW });
    await store.save('chat-1', doc, { now: NOW });
    eventSource.emit(eventTypes.GENERATION_STARTED, { chatId: 'chat-1' });
    await integration.waitForIdle({ timeoutMs: 3000 });
    const staticCall = ctx.promptCalls.find(call => call[0] === 'nexus_memory_v2_static' && call[1]);
    const dynamicCall = ctx.promptCalls.find(call => call[0] === 'nexus_memory_v2_dynamic' && call[1]);
    assert.ok(staticCall);
    assert.equal(staticCall[1].includes('Only guards may open the North Gate.'), true);
    assert.ok(dynamicCall);
    const last = integration.getLastContext('chat-1');
    assert.ok(last);
    assert.equal(last.tokens <= last.metadata.budgets.maxTokens, true);
    assert.equal(last.metadata.explanations.length > 0, true);

    eventSource.emit(eventTypes.GENERATION_ENDED, { chatId: 'chat-1' });
    eventSource.emit(eventTypes.GENERATION_STOPPED, { chatId: 'chat-1' });
    eventSource.emit(eventTypes.SETTINGS_UPDATED, { chatId: 'chat-1' });
    eventSource.emit(eventTypes.EXTENSION_SETTINGS_LOADED, { chatId: 'chat-1' });
    eventSource.emit(eventTypes.APP_READY, { chatId: 'chat-1' });
    await integration.waitForIdle({ timeoutMs: 3000 });
    assert.ok(integration.getLastContext('chat-1'));

    ctx.chatId = 'chat-2';
    ctx.chat = [];
    eventSource.emit(eventTypes.CHAT_CHANGED, { chatId: 'chat-2' });
    await sleep(10);
    await integration.waitForIdle({ timeoutMs: 3000 });
    assert.equal(ctx.promptCalls.some(call => call[0] === 'nexus_memory_v2_static' && call[1] === ''), true);
    assert.equal(ctx.promptCalls.some(call => call[0] === 'nexus_memory_v2_dynamic' && call[1] === ''), true);
    await harness.app.shutdown();
});

test('integration preserves ICA settings and provides canonical scene context without replacing v1 ICA', async () => {
    const icaSettings = {
        enabled: true,
        displayFrequency: 'every',
        messageScope: 'both',
        variantMode: 'default',
        avatarSize: 22,
        characters: { c1: { id: 'c1', name: 'Alice', aliases: 'Ali', defaultAvatar: { url: '/a.png' } } },
        uploadedAssets: {},
    };
    const extensionSettings = { nexusMemoryInlineAvatars: deepClone(icaSettings) };
    const calls = [];
    const harness = await createHarness({
        chat: [{ name: 'Alice', is_user: false, mes: 'Alice smiles.' }],
        extensionSettings,
        icaDecorator: async args => { calls.push(args); return true; },
        integrationDefaults: { enableIca: true },
    });
    const { integration, store, eventSource, eventTypes, ctx } = harness;
    const alice = createRecord('entity', {
        id: 'ent_alice',
        name: 'Alice',
        entityType: 'character',
        scope: storyScope('chat-1'),
        sourceEvidence: [{ kind: 'direct_statement', ref: 'message:1', messageId: '1', excerpt: 'Alice', confidence: 0.9 }],
        confidence: 0.9,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: {},
    }, { now: NOW });
    const scene = createRecord('event', {
        id: 'evt_scene',
        title: 'Scene: Hall',
        description: 'Scene at Hall',
        participants: [alice.id],
        scope: storyScope('chat-1'),
        sourceEvidence: [{ kind: 'observed_event', ref: 'message:2', messageId: '2', excerpt: 'Scene', confidence: 0.9 }],
        confidence: 0.9,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: {
            scene: {
                sceneId: 'evt_scene',
                chatId: 'chat-1',
                locationName: 'Hall',
                status: 'active',
                participants: {
                    [alice.id]: { characterId: alice.id, characterName: 'Alice', presence: 'physically_present', present: true },
                    bob: { characterId: 'ent_bob', characterName: 'Bob', presence: 'mentioned', present: false },
                },
            },
        },
    }, { now: NOW });
    await store.save('chat-1', createCanonicalDocument({ records: [alice, scene], metadata: { chatId: 'chat-1' }, extensions: { sceneState: { chatId: 'chat-1', currentSceneId: scene.id } } }, { now: NOW }), { now: NOW });
    const sceneContext = integration.getIcaSceneContext(await store.load('chat-1', { now: NOW }), {
        chatId: 'chat-1',
        activeCharacters: ['Alice'],
        recentMessages: [{ name: 'Alice', is_user: false, mes: 'Alice smiles.' }],
    });
    assert.equal(sceneContext.activeCharNames.has('Alice'), true);
    assert.equal(sceneContext.sceneCharNames.has('Alice'), true);
    assert.equal(sceneContext.sceneCharNames.has('Bob'), true);
    assert.equal(sceneContext.combinedRecent.includes('alice smiles'), true);

    eventSource.emit(eventTypes.CHARACTER_MESSAGE_RENDERED, 0);
    await integration.waitForIdle({ timeoutMs: 3000 });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].sceneContext.sceneCharNames.has('Alice'), true);
    assert.equal(calls[0].settings.enabled, true);
    assert.equal(calls[0].settings.displayFrequency, 'every');
    assert.equal(calls[0].settings.messageScope, 'both');
    assert.deepEqual(calls[0].settings.characters.c1.aliases, ['Ali']);
    assert.equal(calls[0].settings.characters.c1.defaultAvatar.url, '/a.png');
    assert.deepEqual(ctx.extensionSettings.nexusMemoryInlineAvatars, icaSettings);
    assert.equal(integration.getIcaSettings().characters.c1.name, 'Alice');
    await harness.app.shutdown();
});

test('integration preserves lorebook compatibility, ownership, deduplication, updates and removals', async () => {
    const worldInfo = createWorldInfo();
    worldInfo.books.set('Alice - Nexus Memory', {
        entries: {
            '0': { uid: 0, comment: 'Unrelated entry', content: 'Keep me', key: ['keep'] },
        },
    });
    worldInfo.world_names.push('Alice - Nexus Memory');
    const extensionSettings = {
        nexusMemory: {
            lorebookPerTierMapping: true,
            lorebook: {
                enabled: true,
                syncWiki: true,
                syncStates: true,
                syncChapters: true,
                syncSecrets: true,
                syncIndexTimeline: true,
                overwriteExisting: true,
                scanDepth: 4,
                targetName: '<Char> - Nexus Memory',
                perTier: {
                    wiki: { constant: false, order: 50, depth: 4, position: 1 },
                    states: { constant: true, order: 80, depth: 2, position: 0 },
                    chapters: { constant: false, order: 40, depth: 6, position: 0 },
                    pinned: { constant: true, order: 95, depth: 4, position: 0 },
                    secrets: { constant: false, order: 75, depth: 3, position: 4 },
                    timeline: { constant: false, order: 35, depth: 6, position: 1 },
                },
            },
        },
    };
    const chatMetadata = {
        nexusMemory: {
            version: 1,
            tiers: {
                wiki: [{ id: 'w1', name: 'North Gate', aliases: ['Gate'], keywords: ['gate'], content: 'A gate.' }],
                states: [{ id: 's1', character: 'Alice', content: 'Alice is calm.' }],
                chapters: [{ id: 'ch1', title: 'Chapter 1', chapterNum: 1, tags: ['start'], content: 'Beginning.' }],
                pinned: [{ id: 'p1', title: 'Rule', category: 'Canon', content: 'No magic.' }],
                secrets: [{ id: 'sec1', title: 'Secret', keywords: ['secret'], knownBy: ['Alice'], unknownTo: ['Bob'] }],
                recaps: [{ id: 'r1', title: 'Recap 1', content: 'Stuff happened.' }],
            },
        },
    };
    const harness = await createHarness({ extensionSettings, chatMetadata, worldInfo });
    const { integration, ctx } = harness;
    ctx.name2 = 'Alice';
    const first = await integration.syncLorebook();
    assert.equal(first.bookName, 'Alice - Nexus Memory');
    assert.equal(first.createdBook, false);
    assert.equal(first.synced, 6);
    assert.equal(first.created, 6);
    const book = worldInfo.books.get('Alice - Nexus Memory');
    assert.equal(book.entries['0'].content, 'Keep me');
    const wikiEntry = Object.values(book.entries).find(entry => entry.extensions?.nexusMemoryId === 'w1');
    assert.ok(wikiEntry);
    assert.equal(wikiEntry.comment, '[WIKI] North Gate');
    assert.equal(wikiEntry.extensions.tier, 'wiki');
    const secretEntry = Object.values(book.entries).find(entry => entry.extensions?.nexusMemoryId === 'sec1');
    assert.ok(secretEntry);
    assert.equal(secretEntry.content.includes('[Secret metadata]'), true);
    assert.equal(secretEntry.content.includes('KnownBy: Alice'), true);
    assert.equal(secretEntry.content.includes('UnknownTo: Bob'), true);

    const second = await integration.syncLorebook();
    assert.equal(second.synced, 0);
    assert.equal(second.skipped, 6);
    assert.equal(Object.values(worldInfo.books.get('Alice - Nexus Memory').entries).filter(entry => entry.extensions?.nexusMemoryId === 'w1').length, 1);

    chatMetadata.nexusMemory.tiers.wiki[0].content = 'An updated gate.';
    const third = await integration.syncLorebook();
    assert.equal(third.updated, 1);
    const updatedWiki = Object.values(worldInfo.books.get('Alice - Nexus Memory').entries).find(entry => entry.extensions?.nexusMemoryId === 'w1');
    assert.equal(updatedWiki.content, 'An updated gate.');
    assert.equal(updatedWiki.uid, wikiEntry.uid);

    chatMetadata.nexusMemory.tiers.wiki = [];
    const fourth = await integration.syncLorebook({ removeStale: true });
    assert.equal(fourth.removed, 1);
    const afterRemoval = worldInfo.books.get('Alice - Nexus Memory');
    assert.equal(Object.values(afterRemoval.entries).some(entry => entry.extensions?.nexusMemoryId === 'w1'), false);
    assert.equal(afterRemoval.entries['0'].content, 'Keep me');

    chatMetadata.nexusMemory.tiers.wiki = [{ id: 'w1', name: 'North Gate', aliases: [], keywords: [], content: 'Original gate.' }];
    await integration.syncLorebook();
    const existingWiki = Object.values(worldInfo.books.get('Alice - Nexus Memory').entries).find(entry => entry.extensions?.nexusMemoryId === 'w1');
    assert.ok(existingWiki);
    extensionSettings.nexusMemory.lorebook.overwriteExisting = false;
    chatMetadata.nexusMemory.tiers.wiki = [{ id: 'w1', name: 'North Gate', aliases: [], keywords: [], content: 'Should not overwrite.' }];
    const fifth = await integration.syncLorebook();
    assert.equal(fifth.skipped >= 1, true);
    const preservedWiki = Object.values(worldInfo.books.get('Alice - Nexus Memory').entries).find(entry => entry.extensions?.nexusMemoryId === 'w1');
    assert.equal(preservedWiki.content, 'Original gate.');
    await harness.app.shutdown();
});

test('integration never modifies SillyTavern generation configuration', async () => {
    const chat = [{ name: 'Alice', is_user: false, mes: 'Alice guards the North Gate.' }];
    const generationConfig = makeGenerationConfig();
    const extensionSettings = {
        connectionManager: deepClone(generationConfig.connectionManager),
        chatCompletionSettings: deepClone(generationConfig.chatCompletionSettings),
        presets: deepClone(generationConfig.presets),
        customHeaders: deepClone(generationConfig.customHeaders),
        providerOptions: deepClone(generationConfig.providerOptions),
    };
    const harness = await createHarness({ chat, extensionSettings, generationConfig });
    const { integration, ctx, eventSource, eventTypes, store } = harness;
    const before = integration.getGenerationConfigSnapshot();
    const beforeCtx = {
        connectionManager: deepClone(ctx.connectionManager),
        connectionProfiles: deepClone(ctx.connectionProfiles),
        selectedProfile: ctx.selectedProfile,
        provider: ctx.provider,
        api: ctx.api,
        model: ctx.model,
        chatCompletionSettings: deepClone(ctx.chatCompletionSettings),
        generation_settings: deepClone(ctx.generation_settings),
        generationSettings: deepClone(ctx.generationSettings),
        textgen_settings: deepClone(ctx.textgen_settings),
        preset: ctx.preset,
        presetName: ctx.presetName,
        presets: deepClone(ctx.presets),
        customHeaders: deepClone(ctx.customHeaders),
        headers: deepClone(ctx.headers),
        gemini: deepClone(ctx.gemini),
        thinking: ctx.thinking,
        noThink: ctx.noThink,
        disableThinking: ctx.disableThinking,
        geminiBlockNone: ctx.geminiBlockNone,
        providerOptions: deepClone(ctx.providerOptions),
        providerSpecificOptions: deepClone(ctx.providerSpecificOptions),
        generationParameters: deepClone(ctx.generationParameters),
        params: deepClone(ctx.params),
        temperature: ctx.temperature,
        maxTokens: ctx.maxTokens,
        topP: ctx.topP,
        topK: ctx.topK,
        frequencyPenalty: ctx.frequencyPenalty,
        presencePenalty: ctx.presencePenalty,
        stop: deepClone(ctx.stop),
        seed: ctx.seed,
        stream: ctx.stream,
        apiUrl: ctx.apiUrl,
        custom_url: ctx.custom_url,
        secretId: ctx.secretId,
        reasoningEffort: ctx.reasoningEffort,
        thinkingBudget: ctx.thinkingBudget,
        includeThoughts: ctx.includeThoughts,
        safetySettings: deepClone(ctx.safetySettings),
    };
    const beforeExt = {
        connectionManager: deepClone(extensionSettings.connectionManager),
        chatCompletionSettings: deepClone(extensionSettings.chatCompletionSettings),
        presets: deepClone(extensionSettings.presets),
        customHeaders: deepClone(extensionSettings.customHeaders),
        providerOptions: deepClone(extensionSettings.providerOptions),
    };
    await store.save('chat-1', createCanonicalDocument({ records: [makeFact('fact_1', 'Alice guards the North Gate.')], metadata: { chatId: 'chat-1' } }, { now: NOW }), { now: NOW });
    eventSource.emit(eventTypes.MESSAGE_RECEIVED, 0);
    eventSource.emit(eventTypes.GENERATION_STARTED, { chatId: 'chat-1' });
    eventSource.emit(eventTypes.CHAT_LOADED, { chatId: 'chat-1' });
    await integration.waitForIdle({ timeoutMs: 3000 });
    await integration.syncLorebook();
    const after = integration.getGenerationConfigSnapshot();
    assert.deepEqual(after, before);
    assert.equal(integration.verifyGenerationConfigUnchanged().unchanged, true);
    assert.deepEqual(ctx.connectionManager, beforeCtx.connectionManager);
    assert.deepEqual(ctx.connectionProfiles, beforeCtx.connectionProfiles);
    assert.equal(ctx.selectedProfile, beforeCtx.selectedProfile);
    assert.equal(ctx.provider, beforeCtx.provider);
    assert.equal(ctx.api, beforeCtx.api);
    assert.equal(ctx.model, beforeCtx.model);
    assert.deepEqual(ctx.chatCompletionSettings, beforeCtx.chatCompletionSettings);
    assert.deepEqual(ctx.generation_settings, beforeCtx.generation_settings);
    assert.deepEqual(ctx.generationSettings, beforeCtx.generationSettings);
    assert.deepEqual(ctx.textgen_settings, beforeCtx.textgen_settings);
    assert.equal(ctx.preset, beforeCtx.preset);
    assert.equal(ctx.presetName, beforeCtx.presetName);
    assert.deepEqual(ctx.presets, beforeCtx.presets);
    assert.deepEqual(ctx.customHeaders, beforeCtx.customHeaders);
    assert.deepEqual(ctx.headers, beforeCtx.headers);
    assert.deepEqual(ctx.gemini, beforeCtx.gemini);
    assert.equal(ctx.thinking, beforeCtx.thinking);
    assert.equal(ctx.noThink, beforeCtx.noThink);
    assert.equal(ctx.disableThinking, beforeCtx.disableThinking);
    assert.equal(ctx.geminiBlockNone, beforeCtx.geminiBlockNone);
    assert.deepEqual(ctx.providerOptions, beforeCtx.providerOptions);
    assert.deepEqual(ctx.providerSpecificOptions, beforeCtx.providerSpecificOptions);
    assert.deepEqual(ctx.generationParameters, beforeCtx.generationParameters);
    assert.deepEqual(ctx.params, beforeCtx.params);
    assert.equal(ctx.temperature, beforeCtx.temperature);
    assert.equal(ctx.maxTokens, beforeCtx.maxTokens);
    assert.equal(ctx.topP, beforeCtx.topP);
    assert.equal(ctx.topK, beforeCtx.topK);
    assert.equal(ctx.frequencyPenalty, beforeCtx.frequencyPenalty);
    assert.equal(ctx.presencePenalty, beforeCtx.presencePenalty);
    assert.deepEqual(ctx.stop, beforeCtx.stop);
    assert.equal(ctx.seed, beforeCtx.seed);
    assert.equal(ctx.stream, beforeCtx.stream);
    assert.equal(ctx.apiUrl, beforeCtx.apiUrl);
    assert.equal(ctx.custom_url, beforeCtx.custom_url);
    assert.equal(ctx.secretId, beforeCtx.secretId);
    assert.equal(ctx.reasoningEffort, beforeCtx.reasoningEffort);
    assert.equal(ctx.thinkingBudget, beforeCtx.thinkingBudget);
    assert.equal(ctx.includeThoughts, beforeCtx.includeThoughts);
    assert.deepEqual(ctx.safetySettings, beforeCtx.safetySettings);
    assert.deepEqual(extensionSettings.connectionManager, beforeExt.connectionManager);
    assert.deepEqual(extensionSettings.chatCompletionSettings, beforeExt.chatCompletionSettings);
    assert.deepEqual(extensionSettings.presets, beforeExt.presets);
    assert.deepEqual(extensionSettings.customHeaders, beforeExt.customHeaders);
    assert.deepEqual(extensionSettings.providerOptions, beforeExt.providerOptions);
    await harness.app.shutdown();
});

test('integration schedules WKW extraction after incremental ingestion and cleans up on disable', async () => {
    const chat = [{ name: 'Alice', is_user: false, mes: 'Alice guards the North Gate.' }];
    const harness = await createHarness({ chat, integrationDefaults: { autoWkw: true } });
    const { integration, jobs, eventSource, eventTypes, app } = harness;
    eventSource.emit(eventTypes.MESSAGE_RECEIVED, 0);
    await integration.waitForIdle({ timeoutMs: 3000 });
    await sleep(20);
    await integration.waitForIdle({ timeoutMs: 3000 });
    const wkwJobs = jobs.listJobs({ type: 'wkw.extract' });
    assert.equal(wkwJobs.length >= 1, true);
    assert.equal(wkwJobs.every(job => job.status === 'completed'), true);
    await integration.cleanup();
    assert.equal(integration.getRegisteredEvents().length, 0);
    assert.equal(eventSource.total(), 0);
    await app.shutdown();
});

test('integration discards stale asynchronous ingestion results after chat change', async () => {
    const chat = [{ name: 'Alice', is_user: false, mes: 'Alice is at the North Gate.' }];
    const harness = await createHarness({ chat, chatId: 'chat-stale' });
    const { integration, jobs, store, eventSource, eventTypes, ctx, app } = harness;
    const ingestion = app.getService('ingestion.service');
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const original = ingestion.ingestMessageEvent.bind(ingestion);
    ingestion.ingestMessageEvent = async (...args) => {
        await gate;
        return original(...args);
    };
    eventSource.emit(eventTypes.MESSAGE_RECEIVED, 0);
    for (let i = 0; i < 100; i++) {
        if (jobs.listJobs({ type: 'ingestion.ingestMessage' }).some(job => job.status === 'running')) break;
        await sleep(2);
    }
    const running = jobs.listJobs({ type: 'ingestion.ingestMessage' }).find(job => job.status === 'running');
    assert.ok(running);
    ctx.chatId = 'chat-other';
    ctx.chat = [];
    eventSource.emit(eventTypes.CHAT_CHANGED, { chatId: 'chat-other' });
    release();
    await integration.waitForIdle({ timeoutMs: 3000 });
    const cancelled = jobs.getJob(running.id);
    assert.equal(cancelled.status, 'cancelled');
    // The active metadata object now belongs to chat-other. The adapter must
    // reject the stale write instead of allowing it to contaminate this chat.
    assert.equal(ctx.chatMetadata.nexusMemoryV2Canonical, undefined);
    await app.shutdown();
});


test('integration schedules ICA re-render after APP_READY and CHAT_CHANGED', async () => {
    const harness = await createHarness();
    const { integration, eventSource, eventTypes, ctx, app } = harness;
    const calls = [];
    app.config.set('ica.enabled', true);
    await app.config.save();
    integration._reprocessIcaMessages = async chatId => { calls.push(String(chatId)); return 1; };
    eventSource.emit(eventTypes.APP_READY, { chatId: 'chat-1' });
    await sleep(120);
    assert.equal(calls.includes('chat-1'), true);
    ctx.chatId = 'chat-2';
    ctx.chat = [];
    eventSource.emit(eventTypes.CHAT_CHANGED, { chatId: 'chat-2' });
    await sleep(120);
    assert.equal(calls.includes('chat-2'), true);
    await app.shutdown();
});


test('chat metadata persists canonical memories across a full extension restart', async () => {
    const durableChatMetadata = {};
    const first = await createHarness({ chatId: 'restart-chat', chatMetadata: durableChatMetadata });
    const doc = createCanonicalDocument({
        metadata: { chatId: 'restart-chat' },
        records: [makeFact('restart_fact', 'The archive key is kept in the eastern library.', 'restart-chat')],
    }, { now: NOW });

    await first.store.save('restart-chat', doc, { now: NOW });
    assert.ok(durableChatMetadata.nexusMemoryV2Canonical);
    await first.app.shutdown();

    // A fresh extension instance receives the chat metadata restored by SillyTavern.
    const second = await createHarness({ chatId: 'restart-chat', chatMetadata: durableChatMetadata });
    const restored = await second.store.load('restart-chat', { now: NOW, useCache: false });
    assert.equal(restored.records.length, 1);
    assert.equal(restored.records[0].id, 'restart_fact');
    assert.equal(restored.records[0].statement, 'The archive key is kept in the eastern library.');
    await second.app.shutdown();
});

test('chat metadata adapter refuses cross-chat access and never invents a default chat ID', async () => {
    const ctx = { chatId: 'active-chat', chatMetadata: {} };
    const platform = createSillyTavernPlatform({ getContext: () => ctx });
    const adapter = createSillyTavernChatAdapter(platform, { namespace: 'nexusMemoryV2Canonical' });

    await assert.rejects(
        adapter.write('nexusMemoryV2:canonical:other-chat', { records: [] }),
        /Refusing to access chat metadata for "other-chat" while "active-chat" is active/,
    );
    assert.equal(ctx.chatMetadata.nexusMemoryV2Canonical, undefined);

    delete ctx.chatId;
    assert.equal(platform.getChatId(), '');
    await assert.rejects(
        adapter.read('nexusMemoryV2:canonical:active-chat'),
        /without an active SillyTavern chat ID/,
    );
});

test('integration ignores placeholder and stale event chat IDs when no matching active chat exists', async () => {
    const harness = await createHarness({ chatId: '' });
    const { integration, jobs, ctx, app } = harness;

    assert.equal(integration._getChatId({ chatId: 'default' }), '');
    integration._onChatLoaded({ chatId: 'default' });
    await integration.waitForIdle({ timeoutMs: 1000 });
    assert.equal(jobs.listJobs().length, 0);

    ctx.chatId = 'active-chat';
    assert.equal(integration._getChatId({ chatId: 'default' }), '');
    assert.equal(integration._getChatId({ chatId: 'stale-chat' }), '');
    assert.equal(integration._getChatId({ chatId: 'active-chat' }), 'active-chat');

    await app.shutdown();
});
