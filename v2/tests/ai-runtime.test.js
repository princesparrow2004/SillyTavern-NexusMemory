import test from 'node:test';
import assert from 'node:assert/strict';
import { createLogger } from '../core/logger.js';
import { deepClone } from '../core/validation.js';
import { createNexusV2 } from '../bootstrap.js';
import { createCanonicalDocument, createRecord } from '../domain/canonical/index.js';
import { MemoryStorageAdapter } from '../persistence/storage.js';
import {
    createSillyTavernPlatform,
    createSillyTavernSettingsStorage,
    createSillyTavernChatAdapter,
} from '../compatibility/sillytavern.js';
import { AiBackend, parseJsonResponse } from '../extraction/ai-backend.js';

const NOW = Date.UTC(2026, 0, 1, 0, 0, 0);
const silentLogger = () => createLogger({ name: 'ai-runtime-test', level: 'silent' });

function createEventSource() {
    const listeners = new Map();
    return {
        listeners,
        on(name, handler) {
            if (!listeners.has(name)) listeners.set(name, new Set());
            listeners.get(name).add(handler);
        },
        removeListener(name, handler) { listeners.get(name)?.delete(handler); },
        off(name, handler) { listeners.get(name)?.delete(handler); },
        emit(name, payload) { for (const handler of [...(listeners.get(name) || [])]) handler(payload); },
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
        async loadWorldInfo(name) { return books.has(name) ? deepClone(books.get(name)) : null; },
        async saveWorldInfo(name, data) { books.set(name, deepClone(data)); },
    };
}

function createLocalStorage() {
    const data = new Map();
    return {
        getItem: key => (data.has(key) ? data.get(key) : null),
        setItem: (key, value) => data.set(key, String(value)),
        removeItem: key => data.delete(key),
    };
}

function makeSlashContext(ctx) {
    const commands = new Map();
    ctx.SlashCommand = { fromProps: props => props };
    ctx.SlashCommandArgument = { fromProps: props => props };
    ctx.ARGUMENT_TYPE = { STRING: 'string' };
    ctx.SlashCommandParser = {
        commands,
        addCommandObject(command) { commands.set(command.name, command); },
        removeCommandObject(name) { commands.delete(name); },
    };
    return commands;
}

async function createHarness({
    chat = [],
    chatId = 'chat-1',
    extensionSettings = {},
    chatMetadata = {},
    generateRaw = null,
    connectionManager = null,
    withSlash = false,
    integrationDefaults = {},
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
        saveMetadata: async () => true,
        saveSettingsDebounced: () => {},
        setExtensionPrompt: () => {},
    };
    if (generateRaw) ctx.generateRaw = generateRaw;
    if (connectionManager) ctx.ConnectionManagerRequestService = connectionManager;
    const commands = withSlash ? makeSlashContext(ctx) : null;
    const worldInfo = createWorldInfo();
    const st = {
        getContext: () => ctx,
        renderExtensionTemplateAsync: async () => '<div id="nexus-memory-v2-settings"></div>',
        document: { querySelector: () => null, getElementById: () => null },
        localStorage: createLocalStorage(),
        extFolder: 'third-party/SillyTavern-NexusMemory',
        worldInfo,
    };
    const platform = createSillyTavernPlatform(st);
    platform.settingsStorage = createSillyTavernSettingsStorage(platform, { namespace: 'nexusMemoryV2' });
    platform.chatStorage = createSillyTavernChatAdapter(platform, { namespace: 'nexusMemoryV2' });
    platform.canonicalStorage = createSillyTavernChatAdapter(platform, { namespace: 'nexusMemoryV2Canonical' });
    const app = createNexusV2({
        platform,
        storage: platform.settingsStorage,
        chatAdapter: platform.chatStorage,
        canonicalAdapter: platform.canonicalStorage,
        jobAdapter: new MemoryStorageAdapter(),
        logger: silentLogger(),
        clock: () => NOW,
        defaults: {
            jobs: { wkwDebounceMs: 0 },
            integration: { contextRefreshDebounceMs: 0, autoWkw: false, ...integrationDefaults },
        },
    });
    await app.boot();
    return {
        app,
        ctx,
        platform,
        worldInfo,
        eventSource,
        eventTypes,
        extensionSettings,
        chatMetadata,
        commands,
        integration: app.getService('integration.sillytavern'),
        jobs: app.getService('jobs.service'),
        store: app.getService('persistence.canonical'),
        canonical: app.getService('domain.canonical'),
        ingestion: app.getService('ingestion.service'),
        wkw: app.getService('wkw.service'),
        migration: app.getService('migration.v1'),
        slash: app.getService('compatibility.slash-commands'),
    };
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

test('AI backend uses Connection Profile API, generateRaw fallback and robust JSON parsing', async () => {
    assert.deepEqual(parseJsonResponse('<think>hidden</think>```json\n{"ok":true,}\n```'), { ok: true });
    const calls = [];
    const ctx = {
        extensionSettings: {
            connectionManager: {
                profiles: [{ id: 'profile-1', name: 'Gemini Profile', api: 'gemini', model: 'gemini-2.5-pro' }],
                selectedProfile: 'profile-1',
            },
        },
        ConnectionManagerRequestService: {
            async sendRequest(profileId, messages, maxTokens, custom, overridePayload) {
                calls.push({ profileId, messages, maxTokens, custom, overridePayload });
                return { choices: [{ message: { content: '```json\n{"source":"profile"}\n```' } }] };
            },
        },
    };
    const platform = {
        getContext: () => ctx,
        getExtensionSettings: () => ctx.extensionSettings,
    };
    const config = {
        get: path => ({
            'ai.enabled': true,
            'ai.connectionProfileId': '',
            'ai.model': '',
            'ai.temperature': 0.2,
            'ai.maxTokens': 1200,
            'ai.ingestion': true,
            'ai.wkw': true,
            'ai.recaps': true,
            'ai.reconciliation': true,
            'ai.fallbackToRules': true,
        }[path]),
    };
    const backend = new AiBackend({ platform, config, logger: silentLogger() });
    const result = await backend.generateJson({ messages: [{ role: 'user', content: 'hello' }] });
    assert.deepEqual(result, { source: 'profile' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].profileId, 'profile-1');
    assert.equal(calls[0].overridePayload.model, 'gemini-2.5-pro');
    assert.equal(calls[0].overridePayload.max_tokens, 1200);

    delete ctx.ConnectionManagerRequestService;
    const rawCalls = [];
    ctx.generateRaw = async function generateRaw(prompt, _unused, _quiet, _noCache, systemPrompt, responseLength) {
        rawCalls.push({ prompt, systemPrompt, responseLength });
        return '{"source":"generateRaw"}';
    };
    const fallback = await backend.generateJson({ messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'user' }] });
    assert.deepEqual(fallback, { source: 'generateRaw' });
    assert.equal(rawCalls.length, 1);
    assert.equal(rawCalls[0].systemPrompt, 'sys');
    assert.equal(rawCalls[0].prompt, 'user');
    assert.equal(rawCalls[0].responseLength, 1200);
});

test('AI ingestion extraction applies structured claims from SillyTavern generation', async () => {
    const calls = [];
    const harness = await createHarness({
        generateRaw: async (...args) => {
            calls.push(args);
            return JSON.stringify({
                claims: [{
                    recordType: 'fact',
                    data: { statement: 'Zorblax is a spirit.', subjectName: 'Zorblax', predicate: 'is', value: 'a spirit' },
                    evidenceKind: 'direct_statement',
                    confidence: 0.9,
                }],
            });
        },
    });
    try {
        const doc = createCanonicalDocument({ metadata: { chatId: 'chat-1' } }, { now: NOW });
        const result = await harness.ingestion.ingestChat(doc, {
            chatId: 'chat-1',
            messages: [{ id: 'm1', name: 'Narrator', is_user: false, mes: 'Zorblax manifests.' }],
        }, { now: NOW });
        assert.equal(calls.length, 1);
        const fact = result.doc.records.find(record => record.type === 'fact' && record.statement === 'Zorblax is a spirit.');
        assert.ok(fact);
        assert.equal(fact.extensions.epistemic.establishedTruth, true);
    } finally {
        await harness.app.shutdown();
    }
});

test('AI WKW extraction applies structured knowledge items from SillyTavern generation', async () => {
    const calls = [];
    const harness = await createHarness({
        generateRaw: async (...args) => {
            calls.push(args);
            return JSON.stringify({
                items: [{
                    fact: 'The vault code is 4411',
                    knownBy: ['Alice'],
                    unknownTo: ['Bob'],
                    suspectedBy: [],
                    hidingFrom: [],
                    falseBeliefs: [],
                    knowledgeCategory: 'secret',
                    acquisitionMethod: 'ai',
                    confidence: 0.9,
                    evidenceKind: 'direct_statement',
                }],
            });
        },
    });
    try {
        const doc = createCanonicalDocument({ metadata: { chatId: 'chat-1' } }, { now: NOW });
        const result = await harness.wkw.runExtraction(doc, {
            chatId: 'chat-1',
            messages: [{ id: 'm1', name: 'Alice', is_user: false, mes: 'Alice whispers something to the narrator.' }],
            manual: true,
            now: NOW,
            settings: { batchSize: 1, maxCyclesPerRun: 1, maxMessagesPerRun: 1, maxRetries: 0 },
        });
        assert.equal(calls.length, 1);
        const record = harness.wkw.getWkwRecords(result.doc).find(item => item.extensions.wkw.fact === 'The vault code is 4411');
        assert.ok(record);
        assert.deepEqual(record.extensions.wkw.knownBy, ['Alice']);
        assert.deepEqual(record.extensions.wkw.unknownTo, ['Bob']);
    } finally {
        await harness.app.shutdown();
    }
});

test('AI recap generation uses SillyTavern generation for recap content', async () => {
    const calls = [];
    const harness = await createHarness({
        generateRaw: async (...args) => {
            calls.push(args);
            return JSON.stringify({ title: 'AI Recap', summary: 'Alice found the vault code.', tags: ['vault'] });
        },
    });
    try {
        const doc = createCanonicalDocument({ records: [makeFact('fact_1', 'Alice found the vault code.')], metadata: { chatId: 'chat-1' } }, { now: NOW });
        await harness.store.save('chat-1', doc, { now: NOW });
        const job = await harness.jobs.enqueue('recap.generate', { chatId: 'chat-1', storyId: 'chat-1', now: NOW });
        const completed = await harness.jobs.waitForJob(job.id, { timeoutMs: 3000 });
        assert.equal(completed.status, 'completed');
        assert.equal(calls.length, 1);
        assert.equal(completed.result.title, 'AI Recap');
        assert.equal(completed.result.summary, 'Alice found the vault code.');
        const saved = await harness.store.load('chat-1', { now: NOW, useCache: false });
        const recap = saved.records.find(record => record.type === 'recap');
        assert.ok(recap);
        assert.equal(recap.title, 'AI Recap');
        assert.equal(recap.summary, 'Alice found the vault code.');
    } finally {
        await harness.app.shutdown();
    }
});

test('AI reconciliation uses SillyTavern generation to propose canonical updates', async () => {
    const calls = [];
    const harness = await createHarness({
        generateRaw: async (...args) => {
            calls.push(args);
            return JSON.stringify({
                operation: 'update',
                proposed: { statement: 'AI updated fact' },
                confidence: 1.0,
                reason: 'AI reconciled evidence',
                evidenceKind: 'direct_statement',
            });
        },
    });
    try {
        const doc = createCanonicalDocument({ records: [makeFact('fact_1', 'Old fact')], metadata: { chatId: 'chat-1' } }, { now: NOW });
        await harness.store.save('chat-1', doc, { now: NOW });
        const job = await harness.jobs.enqueue('reconciliation.reconcile', {
            chatId: 'chat-1',
            storyId: 'chat-1',
            now: NOW,
            params: {
                recordId: 'fact_1',
                operation: 'update',
                proposed: { statement: 'User proposed fact' },
                evidence: [{ kind: 'direct_statement', ref: 'message:m1', messageId: 'm1', excerpt: 'Evidence', confidence: 0.9 }],
                actor: 'system',
                reason: 'test reconciliation',
            },
        });
        const completed = await harness.jobs.waitForJob(job.id, { timeoutMs: 3000 });
        assert.equal(completed.status, 'completed');
        assert.equal(calls.length, 1);
        assert.equal(completed.result.result.applied, true);
        const saved = await harness.store.load('chat-1', { now: NOW, useCache: false });
        assert.equal(saved.records.find(record => record.id === 'fact_1').statement, 'AI updated fact');
    } finally {
        await harness.app.shutdown();
    }
});

test('v2 slash commands register, execute actions and unregister cleanly', async () => {
    const extensionSettings = {
        nexusMemory: {
            enabled: true,
            lorebook: { enabled: true, targetName: '<Char> - Nexus Memory', syncWiki: true, syncStates: true, syncChapters: true },
        },
    };
    const harness = await createHarness({
        chat: [{ name: 'Alice', is_user: false, mes: 'Alice guards the North Gate.' }],
        extensionSettings,
        withSlash: true,
    });
    try {
        assert.equal(harness.commands.has('nm'), true);
        assert.equal(harness.commands.has('nm-clip'), true);
        assert.deepEqual(harness.slash.getRegisteredCommands(), ['nm', 'nm-clip']);
        const help = await harness.commands.get('nm').callback({}, 'help');
        assert.match(help, /Nexus Memory v2 commands/);
        const sync = await harness.commands.get('nm').callback({}, 'sync');
        assert.match(sync, /Synced \d+ entries/);
        assert.equal(harness.worldInfo.books.has('Alice - Nexus Memory'), true);
        const ingest = await harness.commands.get('nm').callback({}, 'ingest');
        assert.match(ingest, /Ingestion queued/);
        await harness.integration.waitForIdle({ timeoutMs: 3000 });
        assert.equal(harness.jobs.listJobs({ type: 'ingestion.ingestChat' }).some(job => job.status === 'completed'), true);
        const clip = await harness.commands.get('nm-clip').callback({}, 'Alice knows the vault code.');
        assert.match(clip, /Clip queued/);
        await harness.integration.waitForIdle({ timeoutMs: 3000 });
        assert.equal(harness.jobs.listJobs({ type: 'ingestion.ingestMessage' }).some(job => job.status === 'completed'), true);
        await harness.app.shutdown();
        assert.equal(harness.commands.has('nm'), false);
        assert.equal(harness.commands.has('nm-clip'), false);
    } finally {
        await harness.app.shutdown();
    }
});

test('automatic lorebook sync runs on v2 job completion events', async () => {
    const extensionSettings = {
        nexusMemory: {
            enabled: true,
            lorebook: {
                enabled: true,
                targetName: '<Char> - Nexus Memory',
                syncWiki: true,
                syncStates: true,
                syncChapters: true,
                syncSecrets: false,
                overwriteExisting: true,
                scanDepth: 4,
            },
        },
    };
    const harness = await createHarness({
        chat: [{ name: 'Alice', is_user: false, mes: 'Alice is at the North Gate.' }],
        extensionSettings,
    });
    try {
        harness.eventSource.emit(harness.eventTypes.MESSAGE_RECEIVED, 0);
        await harness.integration.waitForIdle({ timeoutMs: 3000 });
        const book = harness.worldInfo.books.get('Alice - Nexus Memory');
        assert.ok(book);
        assert.ok(Object.values(book.entries).length > 0);
        assert.equal(Object.values(book.entries).some(entry => entry.extensions?.nexusMemoryId), true);
    } finally {
        await harness.app.shutdown();
    }
});

test('v1 settings are automatically applied to active v2 config without mutating v1 data', async () => {
    const extensionSettings = {
        nexusMemory: {
            enabled: true,
            debugLogging: true,
            autoExtract: true,
            autoRunOnAi: true,
            autoRunOnUser: true,
            extractionBatchSize: 7,
            lookbackWindowMsgs: 12,
            staticDepth: 9,
            dynamicDepth: 3,
            injectionRole: 1,
            lorebookPerTierMapping: true,
            lorebook: {
                enabled: true,
                syncWiki: true,
                syncStates: true,
                syncChapters: true,
                syncSecrets: true,
                overwriteExisting: false,
                scanDepth: 6,
                targetName: '<Char> - Legacy Book',
                perTier: { wiki: { order: 55, depth: 5, position: 1 } },
            },
            backends: {
                fast: { profileId: 'profile-fast', modelOverride: 'model-fast', temperature: 0.35, maxTokens: 2048 },
            },
        },
        whoKnowsWhat: {
            autoExtractOnAi: true,
            autoExtractOnUser: true,
            maxOutputTokens: 1800,
            batchSize: 5,
            lookbackWindow: 10,
            maxTokenBudget: 2500,
            connectionProfileId: 'profile-wkw',
        },
    };
    const v1Before = deepClone(extensionSettings);
    const harness = await createHarness({ extensionSettings });
    try {
        assert.equal(harness.app.config.get('enabled'), true);
        assert.equal(harness.app.config.get('debugLogging'), true);
        assert.equal(harness.app.config.get('integration.autoIngest'), true);
        assert.equal(harness.app.config.get('integration.autoWkw'), true);
        assert.equal(harness.app.config.get('integration.autoLorebook'), true);
        assert.equal(harness.app.config.get('wkw.autoExtract'), true);
        assert.equal(harness.app.config.get('wkw.autoExtractOnAi'), true);
        assert.equal(harness.app.config.get('wkw.autoExtractOnUser'), true);
        assert.equal(harness.app.config.get('wkw.batchSize'), 5);
        assert.equal(harness.app.config.get('wkw.contextWindow'), 10);
        assert.equal(harness.app.config.get('wkw.maxOutputTokens'), 1800);
        assert.equal(harness.app.config.get('wkw.maxTokenBudget'), 2500);
        assert.equal(harness.app.config.get('prompt.staticDepth'), 9);
        assert.equal(harness.app.config.get('prompt.dynamicDepth'), 3);
        assert.equal(harness.app.config.get('prompt.defaultRole'), 1);
        assert.equal(harness.app.config.get('lorebook.enabled'), true);
        assert.equal(harness.app.config.get('lorebook.targetName'), '<Char> - Legacy Book');
        assert.equal(harness.app.config.get('lorebook.overwriteExisting'), false);
        assert.equal(harness.app.config.get('lorebook.scanDepth'), 6);
        assert.equal(harness.app.config.get('lorebook.perTier.wiki.order'), 55);
        assert.equal(harness.app.config.get('ai.connectionProfileId'), 'profile-wkw');
        assert.equal(harness.app.config.get('ai.model'), 'model-fast');
        assert.equal(harness.app.config.get('ai.temperature'), 0.35);
        assert.equal(harness.app.config.get('ai.maxTokens'), 2048);
        assert.equal(harness.app.config.get('compatibility.v1SettingsApplied'), true);
        assert.ok(extensionSettings.nexusMemoryV2);
        assert.deepEqual(extensionSettings.nexusMemory, v1Before.nexusMemory);
        assert.deepEqual(extensionSettings.whoKnowsWhat, v1Before.whoKnowsWhat);

        const migrationResult = await harness.migration.migrate({ chatId: 'chat-1', apply: true, forceSettings: true });
        assert.equal(migrationResult.settingsApplied.applied, true);
    } finally {
        await harness.app.shutdown();
    }
});
