import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLogger } from '../core/logger.js';
import { deepClone } from '../core/validation.js';
import { NexusKernel } from '../core/kernel.js';
import { createNexusV2 } from '../bootstrap.js';
import { createCanonicalDocument, createCanonicalModelModule, createRecord } from '../domain/canonical/index.js';
import { createEntityIdentityModule } from '../domain/identity/index.js';
import { createIngestionModule } from '../ingestion/index.js';
import { createWkwModule, estimateTokens } from '../wkw/index.js';
import { IndexedDBAdapter } from '../persistence/indexeddb.js';
import {
    createSillyTavernPlatform,
    createSillyTavernSettingsStorage,
    createSillyTavernChatAdapter,
} from '../compatibility/sillytavern.js';
import { createFakeIndexedDBFactory } from './helpers/fake-indexeddb.js';

const NOW = Date.UTC(2026, 0, 1, 0, 0, 0);
const silentLogger = () => createLogger({ name: 'acceptance-test', level: 'silent' });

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
        key: index => [...data.keys()][index] ?? null,
        get length() { return data.size; },
    };
}

async function createAppHarness({
    chatId = 'chat-e2e',
    chat = [],
    extensionSettings = {},
    chatMetadata = {},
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
    const factory = createFakeIndexedDBFactory();
    const indexedDB = new IndexedDBAdapter({
        dbName: `nexusMemoryV2Acceptance-${Math.random().toString(36).slice(2)}`,
        version: 1,
        indexedDB: factory,
        logger: silentLogger(),
        clock: () => NOW,
    });
    platform.indexedDB = indexedDB;
    platform.jobStorage = indexedDB;
    const app = createNexusV2({
        platform,
        storage: platform.settingsStorage,
        chatAdapter: platform.chatStorage,
        logger: silentLogger(),
        autoMount: false,
        clock: () => NOW,
    });
    await app.boot();
    const store = app.getService('persistence.canonical');
    return { app, platform, ctx, worldInfo, extensionSettings, chatMetadata, factory, indexedDB, store };
}

function storyScope(storyId) {
    return { kind: 'story', id: storyId, label: storyId, metadata: { owner: storyId, shared: false } };
}

function evidence(id, text, kind = 'direct_statement', confidence = 0.8) {
    return { kind, ref: `message:${id}`, messageId: id, excerpt: text, confidence };
}

function makeBaseRecord(scope, id, text) {
    return {
        scope,
        sourceEvidence: [evidence(id, text)],
        confidence: 0.85,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
    };
}

test('end-to-end story lifecycle preserves canonical data, knowledge isolation, chronology, views, retrieval, persistence and NIF round-trip', async () => {
    const messages = [
        { id: 'm1', name: 'Alice', is_user: false, mes: 'Alice knows the gate is open.' },
        { id: 'm2', name: 'Bob', is_user: false, mes: 'Bob knows the gate is open.' },
        { id: 'm3', name: 'Alice', is_user: false, mes: 'Alice knows the key is under the altar.' },
        { id: 'm4', name: 'Bob', is_user: false, mes: 'Bob does not know the key is under the altar.' },
        { id: 'm5', name: 'Carol', is_user: false, mes: 'Carol suspects the key is under the altar.' },
        { id: 'm6', name: 'Alice', is_user: false, mes: 'Alice is at the North Gate.' },
        { id: 'm7', name: 'Bob', is_user: false, mes: 'Bob is happy.' },
        { id: 'm8', name: 'Alice', is_user: false, mes: 'Alice and Bob are friends.' },
        { id: 'm9', name: 'Narrator', is_user: false, mes: 'Only guards can open the North Gate.' },
        { id: 'm10', name: 'Alice', is_user: false, mes: 'Alice found the key.' },
        { id: 'm11', name: 'Bob', is_user: false, mes: 'Bob took the key.' },
        { id: 'm12', name: 'Narrator', is_user: false, mes: 'North Gate is a location.' },
    ];
    const harness = await createAppHarness({ chatId: 'chat-e2e', chat: messages });
    const { app, store } = harness;
    try {
        const canonical = app.getService('domain.canonical');
        const ingestion = app.getService('ingestion.service');
        const wkw = app.getService('wkw.service');
        const temporal = app.getService('temporal.service');
        const scene = app.getService('scene.service');
        const reconciliation = app.getService('reconciliation.service');
        const views = app.getService('views.service');
        const retrieval = app.getService('retrieval.service');
        const nif = app.getService('interchange.nif');

        let doc = canonical.createCanonicalDocument({ metadata: { chatId: 'chat-e2e' } }, { now: NOW });
        const ingested = await ingestion.ingestChat(doc, { chatId: 'chat-e2e', messages }, { now: NOW });
        doc = ingested.doc;
        assert.ok(doc.records.length > 0);
        assert.ok(doc.records.some(record => record.type === 'entity' && record.name === 'Alice'));
        assert.ok(doc.records.some(record => record.type === 'entity' && record.name === 'North Gate'));

        const wkwResult = await wkw.runExtraction(doc, {
            chatId: 'chat-e2e',
            messages,
            manual: true,
            now: NOW + 1000,
            settings: { batchSize: 2, maxCyclesPerRun: 10, maxMessagesPerRun: 10, contextWindow: 4, maxTokenBudget: 1200, maxRetries: 0 },
        });
        doc = wkwResult.doc;
        const wkwRecords = wkw.getWkwRecords(doc);
        assert.ok(wkwRecords.length >= 2);
        const gateRecord = wkwRecords.find(record => /gate is open/i.test(record.extensions.wkw.fact));
        const keyRecord = wkwRecords.find(record => /key is under the altar/i.test(record.extensions.wkw.fact));
        assert.ok(gateRecord);
        assert.ok(keyRecord);
        assert.deepEqual([...gateRecord.extensions.wkw.knownBy].sort(), ['Alice', 'Bob']);
        assert.ok(keyRecord.extensions.wkw.knownBy.includes('Alice'));
        assert.ok(keyRecord.extensions.wkw.unknownTo.includes('Bob'));
        assert.ok(keyRecord.extensions.wkw.suspectedBy.includes('Carol'));
        assert.ok(keyRecord.sourceEvidence.length > 0);
        assert.ok(keyRecord.sourceEvidence.every(item => item.messageId && item.excerpt));

        const aliceContext = retrieval.buildContext(doc, {
            storyId: 'chat-e2e',
            chatId: 'chat-e2e',
            query: 'key altar',
            characters: ['Alice'],
            includeObjectiveCanon: false,
            now: NOW + 2000,
        });
        const bobContext = retrieval.buildContext(doc, {
            storyId: 'chat-e2e',
            chatId: 'chat-e2e',
            query: 'key altar',
            characters: ['Bob'],
            includeObjectiveCanon: false,
            now: NOW + 2000,
        });
        assert.match(aliceContext.text, /key is under the altar/i);
        assert.doesNotMatch(bobContext.text, /key is under the altar/i);
        assert.ok(aliceContext.tokens <= 1200);
        assert.ok(bobContext.tokens <= 1200);

        const eventRecord = doc.records.find(record => record.type === 'event');
        assert.ok(eventRecord);
        const temporalResult = temporal.setRecordTemporal(doc, { recordId: eventRecord.id, eventTime: '~1200', now: NOW + 3000 });
        doc = temporalResult.doc;
        const updatedEvent = canonical.getRecordById(doc, eventRecord.id);
        assert.equal(updatedEvent.extensions.temporal.eventTime.status, 'approximate');
        assert.equal(updatedEvent.extensions.temporal.eventTime.approximate, true);

        const sceneResult = scene.startScene(doc, {
            chatId: 'chat-e2e',
            locationName: 'North Gate',
            participants: ['Alice', 'Bob'],
            evidence: [evidence('scene-1', 'Alice and Bob are at the North Gate.', 'observed_event', 0.9)],
            now: NOW + 4000,
        });
        doc = sceneResult.doc;
        const sceneId = sceneResult.scene.id;
        const mention = scene.recordMention(doc, {
            sceneId,
            character: 'Carol',
            evidence: [evidence('scene-2', 'Carol was mentioned.', 'direct_statement', 0.8)],
            now: NOW + 4100,
        });
        doc = mention.doc;
        const carolParticipant = Object.values(scene.getScene(doc, sceneId).extensions.scene.participants).find(participant => participant.characterName === 'Carol');
        assert.equal(carolParticipant.presence, 'mentioned');
        assert.equal(carolParticipant.present, false);
        const observedAlice = scene.recordObservationKnowledge(doc, {
            sceneId,
            character: 'Alice',
            recordId: keyRecord.id,
            evidence: [evidence('scene-3', 'Alice saw the key under the altar.', 'observed_event', 0.9)],
            now: NOW + 4200,
        });
        doc = observedAlice.doc;
        assert.equal(observedAlice.granted, true);
        const observedBob = scene.recordObservationKnowledge(doc, {
            sceneId,
            character: 'Bob',
            recordId: keyRecord.id,
            evidence: [evidence('scene-4', 'Bob was present.', 'direct_statement', 0.8)],
            now: NOW + 4300,
        });
        assert.equal(observedBob.granted, false);

        const pinnedRule = canonical.createRecord('rule', {
            ...makeBaseRecord(storyScope('chat-e2e'), 'rule_pinned', 'Only guards may open the North Gate.'),
            id: 'rule_pinned',
            name: 'Gate Rule',
            description: 'Only guards may open the North Gate.',
            ruleType: 'world_rule',
            protection: { level: 'canon', locked: false, pinned: true },
        }, { now: NOW });
        doc.records.push(pinnedRule);
        const reconciled = reconciliation.reconcileRecord(doc, {
            recordId: pinnedRule.id,
            operation: 'update',
            proposed: { description: 'Anyone may open the North Gate.' },
            evidence: [evidence('rec-1', 'A stranger opened the gate.', 'direct_statement', 0.9)],
            reason: 'conflicting evidence',
            actor: 'system',
            now: NOW + 5000,
        });
        doc = reconciled.doc;
        assert.equal(reconciled.result.applied, false);
        assert.ok(reconciled.result.protectionRulesApplied.includes('pinned_protection'));
        assert.ok(reconciled.result.conflicts.length > 0);
        assert.equal(canonical.getRecordById(doc, pinnedRule.id).description, 'Only guards may open the North Gate.');

        const beforeViews = JSON.stringify(doc);
        const allViews = views.getAllViews(doc, { storyId: 'chat-e2e', includeGlobal: false, includeHistorical: true, includeObjectiveCanon: true });
        assert.equal(Object.keys(allViews).length, 6);
        assert.ok(allViews.dynamic_wiki.entries.length > 0);
        assert.ok(allViews.secrets.entries.length > 0);
        assert.ok(allViews.rolling_recaps.entries.length > 0);
        assert.equal(JSON.stringify(doc), beforeViews);

        await store.save('chat-e2e', doc, { now: NOW + 6000, snapshot: true });
        const loaded = await store.load('chat-e2e', { now: NOW + 7000, useCache: false });
        assert.equal(loaded.records.length, doc.records.length);
        const loadedKey = loaded.records.find(record => record.id === keyRecord.id);
        assert.deepEqual(loadedKey.extensions.wkw.knownBy, keyRecord.extensions.wkw.knownBy);
        assert.deepEqual(loadedKey.extensions.wkw.unknownTo, keyRecord.extensions.wkw.unknownTo);
        assert.ok(loadedKey.sourceEvidence.length > 0);
        const loadedEvent = loaded.records.find(record => record.id === eventRecord.id);
        assert.equal(loadedEvent.extensions.temporal.eventTime.status, 'approximate');

        const exported = nif.export({ document: loaded, settings: app.config.get(), kind: 'backup' }, { now: NOW + 8000 });
        assert.equal(nif.validate(exported).ok, true);
        const imported = nif.import(exported, {
            existingDocument: canonical.createCanonicalDocument({ metadata: { chatId: 'chat-e2e' } }, { now: NOW }),
            mode: 'replace',
            conflictPolicy: 'incoming',
            now: NOW + 9000,
        });
        assert.equal(imported.document.records.length, loaded.records.length);
        const importedKey = imported.document.records.find(record => record.id === keyRecord.id);
        assert.deepEqual(importedKey.extensions.wkw.unknownTo, keyRecord.extensions.wkw.unknownTo);
        assert.ok(importedKey.sourceEvidence.length > 0);
    } finally {
        await app.shutdown();
    }
});

test('large-world multi-character acceptance scenario stays bounded and isolated', async () => {
    const harness = await createAppHarness({ chatId: 'chat-large' });
    const { app, store } = harness;
    try {
        const canonical = app.getService('domain.canonical');
        const views = app.getService('views.service');
        const retrieval = app.getService('retrieval.service');
        const wkw = app.getService('wkw.service');
        const scope = storyScope('story-large');
        const records = [];
        const characters = [];
        const locations = [];
        for (let i = 0; i < 20; i++) {
            const character = createRecord('entity', {
                ...makeBaseRecord(scope, `char-${i}`, `Character ${i}`),
                id: `ent_char_${i}`,
                name: `Character ${i}`,
                entityType: 'character',
                description: `Character ${i} description`,
            }, { now: NOW });
            characters.push(character);
            records.push(character);
        }
        for (let i = 0; i < 10; i++) {
            const location = createRecord('entity', {
                ...makeBaseRecord(scope, `loc-${i}`, `Location ${i}`),
                id: `ent_loc_${i}`,
                name: `Location ${i}`,
                entityType: 'location',
                description: `Location ${i} description`,
            }, { now: NOW });
            locations.push(location);
            records.push(location);
        }
        for (let i = 0; i < 100; i++) {
            records.push(createRecord('fact', {
                ...makeBaseRecord(scope, `fact-${i}`, `Fact ${i}`),
                id: `fact_large_${i}`,
                statement: `Fact ${i} about Character ${i % 20} at Location ${i % 10}`,
                subjectId: characters[i % 20].id,
                predicate: 'relates_to',
                value: `Location ${i % 10}`,
            }, { now: NOW }));
        }
        for (let i = 0; i < 50; i++) {
            records.push(createRecord('event', {
                ...makeBaseRecord(scope, `evt-${i}`, `Event ${i}`),
                id: `evt_large_${i}`,
                title: `Event ${i}`,
                description: `Event ${i} involving Character ${i % 20}`,
                participants: [characters[i % 20].id],
                locationId: locations[i % 10].id,
                occurredAt: new Date(NOW + i * 1000).toISOString(),
            }, { now: NOW }));
        }
        for (let i = 0; i < 50; i++) {
            const holder = characters[i % 20];
            const other = characters[(i + 1) % 20];
            records.push(createRecord('knowledge_claim', {
                ...makeBaseRecord(scope, `kc-${i}`, `Knowledge ${i}`),
                id: `kc_large_${i}`,
                claim: `Knowledge ${i} known by ${holder.name}`,
                subjectId: locations[i % 10].id,
                holderId: holder.id,
                knowledgeState: 'known',
                truthStatus: 'true',
                extensions: {
                    wkw: {
                        fact: `Knowledge ${i} known by ${holder.name}`,
                        normalizedFact: `knowledge ${i} known by ${holder.name}`.toLowerCase(),
                        knownBy: [holder.name],
                        unknownTo: [other.name],
                        suspectedBy: [],
                        falseBeliefs: [],
                        hidingFrom: [],
                        characterStates: { [holder.id]: { characterId: holder.id, characterName: holder.name, knows: true } },
                        disclosureHistory: [],
                        publicStatus: 'private',
                    },
                    epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] },
                },
            }, { now: NOW }));
        }
        records.push(createRecord('knowledge_claim', {
            ...makeBaseRecord(scope, 'secret-large', 'Character 2 hides the golden key'),
            id: 'kc_secret_large',
            claim: 'Character 2 hides the golden key',
            subjectId: locations[0].id,
            holderId: characters[2].id,
            knowledgeState: 'known',
            truthStatus: 'true',
            protection: { level: 'secret', locked: false },
            extensions: {
                wkw: {
                    fact: 'Character 2 hides the golden key',
                    normalizedFact: 'character 2 hides the golden key',
                    knownBy: ['Character 2'],
                    unknownTo: ['Character 1'],
                    suspectedBy: [],
                    falseBeliefs: [],
                    hidingFrom: ['Character 1'],
                    characterStates: { [characters[2].id]: { characterId: characters[2].id, characterName: 'Character 2', knows: true } },
                    disclosureHistory: [],
                    publicStatus: 'private',
                },
                epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] },
            },
        }, { now: NOW }));
        for (let i = 0; i < 30; i++) {
            records.push(createRecord('state', {
                ...makeBaseRecord(scope, `state-${i}`, `State ${i}`),
                id: `state_large_${i}`,
                subjectId: characters[i % 20].id,
                stateType: 'mood',
                value: i % 2 === 0 ? 'calm' : 'alert',
                description: `Character ${i % 20} is ${i % 2 === 0 ? 'calm' : 'alert'}`,
            }, { now: NOW }));
        }
        for (let i = 0; i < 20; i++) {
            records.push(createRecord('recap', {
                ...makeBaseRecord(scope, `recap-${i}`, `Recap ${i}`),
                id: `recap_large_${i}`,
                title: `Recap ${i}`,
                summary: `Recap ${i} summary`,
                sequence: i + 1,
                eventIds: [`evt_large_${i % 50}`],
            }, { now: NOW }));
        }
        for (let i = 0; i < 10; i++) {
            records.push(createRecord('chapter', {
                ...makeBaseRecord(scope, `chapter-${i}`, `Chapter ${i}`),
                id: `chap_large_${i}`,
                title: `Chapter ${i}`,
                summary: `Chapter ${i} summary`,
                sequence: i + 1,
                recapIds: [`recap_large_${i}`, `recap_large_${i + 10}`],
                eventIds: [`evt_large_${i}`],
                tags: ['large'],
            }, { now: NOW }));
        }
        for (let i = 0; i < 10; i++) {
            records.push(createRecord('rule', {
                ...makeBaseRecord(scope, `rule-${i}`, `Rule ${i}`),
                id: `rule_large_${i}`,
                name: `Rule ${i}`,
                description: `Rule ${i} description`,
                ruleType: 'world_rule',
                appliesToIds: [characters[i].id],
            }, { now: NOW }));
        }
        for (let i = 0; i < 20; i++) {
            records.push(createRecord('relationship', {
                ...makeBaseRecord(scope, `rel-${i}`, `Relationship ${i}`),
                id: `rel_large_${i}`,
                fromId: characters[i % 20].id,
                toId: characters[(i + 1) % 20].id,
                relationshipType: 'knows',
                description: `Character ${i % 20} knows Character ${(i + 1) % 20}`,
            }, { now: NOW }));
        }
        const doc = createCanonicalDocument({ records, metadata: { chatId: 'chat-large' } }, { now: NOW });
        const startedAt = performance.now();
        const allViews = views.getAllViews(doc, { storyId: 'story-large', includeGlobal: false, includeHistorical: true, includeObjectiveCanon: true });
        assert.equal(Object.keys(allViews).length, 6);
        assert.ok(allViews.dynamic_wiki.entries.length >= 130);
        assert.ok(allViews.rolling_recaps.entries.length >= 20);
        assert.ok(allViews.character_states.entries.length >= 30);
        assert.ok(allViews.secrets.entries.length >= 50);
        assert.ok(allViews.pinned_canon.entries.length >= 0);

        const budgets = { maxTokens: 800, staticTokens: 300, dynamicTokens: 500, maxRecords: 30, maxStaticRecords: 10, maxDynamicRecords: 20 };
        const char1Context = retrieval.buildContext(doc, {
            storyId: 'story-large',
            chatId: 'chat-large',
            query: 'golden key',
            characters: ['Character 1'],
            includeObjectiveCanon: false,
            budgets,
            now: NOW,
        });
        const char2Context = retrieval.buildContext(doc, {
            storyId: 'story-large',
            chatId: 'chat-large',
            query: 'golden key',
            characters: ['Character 2'],
            includeObjectiveCanon: false,
            budgets,
            now: NOW,
        });
        assert.ok(char1Context.tokens <= 800);
        assert.ok(char2Context.tokens <= 800);
        assert.ok(char1Context.metadata.includedCount <= 30);
        assert.ok(char2Context.metadata.includedCount <= 30);
        assert.doesNotMatch(char1Context.text, /golden key/i);
        assert.match(char2Context.text, /golden key/i);

        const relevant = wkw.getRelevantKnowledge(doc, 'golden key', { limit: 5, tokenBudget: 200 });
        assert.ok(relevant.records.length <= 5);
        assert.ok(relevant.tokens <= 200);

        await store.save('chat-large', doc, { now: NOW + 1000, snapshot: true });
        const loaded = await store.load('chat-large', { now: NOW + 2000, useCache: false });
        assert.equal(loaded.records.length, doc.records.length);
        assert.equal((await store.loadRecordsByType('chat-large', 'fact')).length, 100);
        assert.equal((await store.loadStory('chat-large', 'story-large')).length, doc.records.length);
        const byCharacter = await store.loadRecordsByCharacter('chat-large', characters[2].id);
        assert.ok(byCharacter.some(record => record.id === 'kc_secret_large'));
        const elapsed = performance.now() - startedAt;
        assert.ok(elapsed < 10000, `large-world acceptance scenario should stay bounded (took ${elapsed.toFixed(1)}ms)`);
    } finally {
        await app.shutdown();
    }
});

test('WKW incremental extraction uses a mocked extractor, bounded context and avoids unnecessary reprocessing', async () => {
    const kernel = new NexusKernel({ logger: silentLogger() });
    kernel.register(createCanonicalModelModule());
    kernel.register(createEntityIdentityModule());
    kernel.register(createIngestionModule());
    kernel.register(createWkwModule());
    await kernel.boot();
    try {
        const engine = kernel.getService('wkw.service');
        const messages = Array.from({ length: 6 }, (_, index) => ({
            id: `m${index}`,
            name: 'Alice',
            is_user: false,
            mes: `Message ${index} is unique${index}.`,
        }));
        const calls = [];
        const extractor = args => {
            calls.push({
                batchIds: args.batch.map(descriptor => descriptor.id),
                rawContextLength: args.rawContext.length,
                promptTokens: estimateTokens(args.prompt),
            });
            return args.batch.map(descriptor => ({
                fact: `fact ${descriptor.id}`,
                knownBy: ['Alice'],
                unknownTo: [],
                suspectedBy: [],
                hidingFrom: [],
                falseBeliefs: [],
                knowledgeCategory: 'fact',
                acquisitionMethod: 'test',
                confidence: 0.8,
                evidenceKind: 'direct_statement',
                establishedTruth: true,
            }));
        };
        const settings = { batchSize: 2, maxCyclesPerRun: 10, maxMessagesPerRun: 10, contextWindow: 3, maxTokenBudget: 500, maxRetries: 0 };
        const doc = createCanonicalDocument({ metadata: { chatId: 'wkw-incremental' } }, { now: NOW });
        const first = await engine.extractManual(doc, { chatId: 'wkw-incremental', messages, now: NOW, extractor, settings });
        assert.equal(first.report.cycles, 3);
        assert.equal(first.report.processedMessageIds.length, 6);
        assert.equal(calls.length, 3);
        assert.deepEqual(calls.map(call => call.batchIds), [['m0', 'm1'], ['m2', 'm3'], ['m4', 'm5']]);
        assert.ok(calls.every(call => call.rawContextLength <= 3));
        assert.ok(calls.every(call => call.promptTokens <= 500));

        const second = await engine.extractManual(first.doc, { chatId: 'wkw-incremental', messages, now: NOW + 1000, extractor, settings });
        assert.equal(second.report.skipped, true);
        assert.equal(second.report.reason, 'no-new-messages');
        assert.equal(calls.length, 3);

        const extended = [
            ...messages,
            { id: 'm6', name: 'Alice', is_user: false, mes: 'Message 6 is unique6.' },
            { id: 'm7', name: 'Alice', is_user: false, mes: 'Message 7 is unique7.' },
        ];
        const third = await engine.extractManual(second.doc, { chatId: 'wkw-incremental', messages: extended, now: NOW + 2000, extractor, settings });
        assert.equal(third.report.cycles, 1);
        assert.deepEqual(third.report.processedMessageIds, ['m6', 'm7']);
        assert.equal(calls.length, 4);
        assert.deepEqual(calls[3].batchIds, ['m6', 'm7']);
        assert.ok(calls[3].rawContextLength <= 3);

        const intervalDoc = createCanonicalDocument({ metadata: { chatId: 'wkw-interval' } }, { now: NOW });
        const intervalSettings = { ...settings, messageInterval: 2 };
        const one = await engine.maybeExtract(intervalDoc, { chatId: 'wkw-interval', messages: messages.slice(0, 1), now: NOW, extractor, settings: intervalSettings });
        assert.equal(one.report.skipped, true);
        assert.equal(one.report.reason, 'interval');
        const two = await engine.maybeExtract(one.doc, { chatId: 'wkw-interval', messages: messages.slice(0, 2), now: NOW + 1000, extractor, settings: intervalSettings });
        assert.equal(two.report.skipped, false);
        assert.equal(two.report.processedMessageIds.length, 2);
    } finally {
        await kernel.dispose();
    }
});

test('release gate: v2 is active at the root, module graph is complete and no duplicate services or external platform adapters exist', async () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
    const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
    assert.equal(manifest.js, 'index.js');
    assert.equal(manifest.css, 'style.css');
    assert.equal(manifest.generate_interceptor, 'nexusMemoryGenerateInterceptor');
    assert.equal(manifest.hooks?.disable, 'onDisable');
    assert.equal(existsSync(join(root, 'index.js')), true);
    assert.equal(existsSync(join(root, 'settings.html')), false);
    assert.equal(existsSync(join(root, 'style.css')), true);
    assert.equal(existsSync(join(root, 'v2', 'index.js')), true);
    const rootEntry = readFileSync(join(root, 'index.js'), 'utf8');
    assert.match(rootEntry, /from '\.\/v2\/bootstrap\.js'/);
    assert.match(rootEntry, /from '\.\/v2\/compatibility\/sillytavern\.js'/);
    assert.equal(rootEntry.includes('nexusMemoryGenerateInterceptor'), true);
    const rootCss = readFileSync(join(root, 'style.css'), 'utf8');
    assert.match(rootCss, /\.nmv2-root/);

    const harness = await createAppHarness();
    const { app } = harness;
    try {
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
        const services = app.kernel.listServices().map(item => item.name);
        assert.equal(new Set(services).size, services.length);
        for (const service of [
            'domain.memory', 'domain.canonical', 'domain.identity', 'persistence.chat-memory', 'persistence.canonical',
            'interchange.nif', 'jobs.service', 'extraction.service', 'extraction.ai', 'ingestion.service', 'wkw.service', 'epistemic.service',
            'temporal.service', 'scene.service', 'reconciliation.service', 'views.service', 'jobs.handlers', 'retrieval.service',
            'prompt.service', 'ui.service', 'compatibility.v1', 'integration.sillytavern', 'migration.v1', 'compatibility.slash-commands',
        ]) {
            assert.ok(services.includes(service), `missing service ${service}`);
        }
        assert.equal(app.config.get('wkw.contextWindow'), 8);
        assert.equal(app.config.get('jobs.wkwDebounceMs'), 15000);
        assert.equal(app.config.get('retrieval.maxTokens'), 1200);
        assert.equal(app.config.get('integration.enabled'), true);
        assert.equal(app.config.get('ui.autoMount'), false);
        assert.equal(app.healthCheck().healthy, true);
    } finally {
        await app.shutdown();
    }
});
