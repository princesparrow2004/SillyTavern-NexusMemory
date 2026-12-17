import test from 'node:test';
import assert from 'node:assert/strict';
import { createLogger } from '../core/logger.js';
import { deepClone } from '../core/validation.js';
import { createNexusV2 } from '../bootstrap.js';
import { createCanonicalDocument, createRecord } from '../domain/canonical/index.js';
import { IndexedDBAdapter } from '../persistence/indexeddb.js';
import {
    createSillyTavernPlatform,
    createSillyTavernSettingsStorage,
    createSillyTavernChatAdapter,
} from '../compatibility/sillytavern.js';
import { renderV2Template } from '../ui/template.js';
import { VIEW_LABELS } from '../ui/render.js';
import { recordTitle } from '../ui/utils.js';
import { createFakeIndexedDBFactory } from './helpers/fake-indexeddb.js';
import { createFakeDocument, createFakeWindow, fireEvent } from './helpers/fake-dom.js';

const NOW = Date.UTC(2026, 0, 1, 0, 0, 0);
const silentLogger = () => createLogger({ name: 'ui-test', level: 'silent' });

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

function storyScope(storyId = 'chat-1') {
    return { kind: 'story', id: storyId, label: storyId, metadata: { owner: storyId, shared: false } };
}

function evidence(id, text, kind = 'direct_statement', confidence = 0.8) {
    return { kind, ref: `message:${id}`, messageId: id, excerpt: text, confidence };
}

function makeFixtureDoc(chatId = 'chat-1') {
    const scope = storyScope(chatId);
    const base = {
        scope,
        sourceEvidence: [evidence('m1', 'evidence')],
        confidence: 0.85,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
    };
    const alice = createRecord('entity', { ...base, id: 'ent_alice', name: 'Alice', entityType: 'character', aliases: ['Ali'], description: 'A guard' }, { now: NOW });
    const bob = createRecord('entity', { ...base, id: 'ent_bob', name: 'Bob', entityType: 'character', description: 'A merchant' }, { now: NOW });
    const gate = createRecord('entity', { ...base, id: 'ent_gate', name: 'North Gate', entityType: 'location', description: 'A fortified gate' }, { now: NOW });
    const fact = createRecord('fact', { ...base, id: 'fact_1', statement: 'Alice guards the North Gate', subjectId: alice.id, predicate: 'guards', value: 'North Gate' }, { now: NOW });
    const event = createRecord('event', { ...base, id: 'evt_1', title: 'Gate alarm', description: 'The alarm rang', participants: [alice.id], locationId: gate.id, occurredAt: new Date(NOW).toISOString() }, { now: NOW });
    const relationship = createRecord('relationship', { ...base, id: 'rel_1', fromId: alice.id, toId: bob.id, relationshipType: 'trusts', description: 'Alice trusts Bob' }, { now: NOW });
    const knowledge = createRecord('knowledge_claim', {
        ...base,
        id: 'kc_1',
        claim: 'The key is under the altar',
        subjectId: gate.id,
        holderId: alice.id,
        knowledgeState: 'known',
        truthStatus: 'true',
        protection: { level: 'secret', locked: false },
        extensions: {
            wkw: {
                fact: 'The key is under the altar',
                normalizedFact: 'the key is under the altar',
                knownBy: ['Alice'],
                unknownTo: ['Bob'],
                suspectedBy: ['Carol'],
                hidingFrom: ['Bob'],
                falseBeliefs: [{ character: 'Bob', belief: 'The key is lost' }],
                characterStates: { alice: { characterId: alice.id, characterName: 'Alice', knows: true } },
                disclosureHistory: [],
                publicStatus: 'private',
            },
            epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] },
        },
    }, { now: NOW });
    const state = createRecord('state', {
        ...base,
        id: 'state_1',
        subjectId: alice.id,
        stateType: 'mood',
        value: 'alert',
        description: 'Alice is alert',
        extensions: { temporal: { statePersistence: { persistence: 'temporary', expired: false } }, epistemic: base.extensions.epistemic },
    }, { now: NOW });
    const rule = createRecord('rule', { ...base, id: 'rule_1', name: 'Gate Rule', description: 'Only guards may open the gate', ruleType: 'world_rule', protection: { level: 'canon', locked: false, pinned: true } }, { now: NOW });
    const recap = createRecord('recap', { ...base, id: 'recap_1', title: 'Recap 1', summary: 'Alice guarded the gate', sequence: 1, messageRange: { from: 0, to: 1 } }, { now: NOW });
    const chapter = createRecord('chapter', { ...base, id: 'chap_1', title: 'Chapter 1', summary: 'The gate chapter', sequence: 1, tags: ['gate'], messageRange: { from: 0, to: 1 } }, { now: NOW });
    return createCanonicalDocument({
        records: [alice, bob, gate, fact, event, relationship, knowledge, state, rule, recap, chapter],
        metadata: { chatId },
        extensions: {},
    }, { now: NOW });
}

async function createUiHarness({
    seedDocs = {},
    chatId = 'chat-1',
    chat = [],
    extensionSettings = {},
    chatMetadata = {},
    reducedMotion = false,
    download = null,
    confirm = () => true,
} = {}) {
    const document = createFakeDocument();
    const target = document.createElement('div');
    target.id = 'extensions_settings2';
    document.body.appendChild(target);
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
        savedSettings: 0,
        saveSettingsDebounced: () => { ctx.savedSettings++; },
        setExtensionPrompt: () => {},
    };
    const worldInfo = createWorldInfo();
    const st = {
        getContext: () => ctx,
        renderExtensionTemplateAsync: async () => renderV2Template(),
        document,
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
        dbName: `nexusMemoryV2UiTest-${Math.random().toString(36).slice(2)}`,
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
    for (const [id, doc] of Object.entries(seedDocs)) {
        await store.save(id, doc, { now: NOW });
    }
    const baselineBusListeners = app.events.listenerCount();
    const ui = app.getService('ui.service');
    await ui.mount({ templateName: 'settings', targetSelector: '#extensions_settings2', rootId: 'nexus-memory-v2-settings' });
    const controller = ui.getController();
    if (controller) {
        controller.download = download || controller.download;
        controller.confirm = confirm;
        controller.matchMedia = createFakeWindow({ reducedMotion }).matchMedia;
        await controller.refresh({ reloadDoc: true });
    }
    return {
        app,
        ui,
        controller,
        document,
        target,
        ctx,
        platform,
        store,
        eventSource,
        eventTypes,
        worldInfo,
        extensionSettings,
        chatMetadata,
        factory,
        indexedDB,
        baselineBusListeners,
    };
}

function setField(controller, path, value) {
    const container = controller.root.querySelector('#nmv2-record-editor-fields') || controller.root.querySelector('#nmv2-record-editor');
    const element = container.querySelector(`[data-field="${path}"]`);
    assert.ok(element, `field ${path} should exist`);
    if (element.type === 'checkbox') element.checked = Boolean(value);
    else element.value = String(value);
    return element;
}

function findAction(controller, action, attrs = {}) {
    const parts = [`[data-action="${action}"]`];
    for (const [key, value] of Object.entries(attrs)) parts.push(`[data-${key}="${value}"]`);
    return controller.root.querySelector(parts.join(''));
}

test('UI service mounts the v2 template, renders dashboard/navigation and cleans up on unmount', async () => {
    const harness = await createUiHarness({ seedDocs: { 'chat-1': makeFixtureDoc('chat-1') } });
    const { app, ui, controller, document, baselineBusListeners } = harness;
    try {
        assert.ok(controller);
        assert.equal(ui.isMounted(), true);
        assert.ok(controller.root.querySelector('[data-nmv2-nav]'));
        assert.equal(controller.root.querySelectorAll('.nmv2-nav-item').length, 5);
        assert.deepEqual([...controller.root.querySelectorAll('.nmv2-nav-item')].map(item => item.textContent), ['Overview', 'Records', 'WKW', 'ICA', 'Settings']);
        for (const nav of ['dashboard', 'records', 'wkw', 'ica', 'settings']) {
            assert.ok(findAction(controller, 'nav', { nav }), `navigation tab ${nav} is present and clickable`);
            await controller._handleNav(nav);
            assert.equal(controller.state.nav, nav);
        }
        await controller._handleNav('dashboard');
        const template = renderV2Template();
        assert.ok(template.includes('grid-template-columns: repeat(5, minmax(0, 1fr))'));
        assert.match(template, /max-width: 480px/);
        assert.match(template, /max-height: 85dvh/);
        assert.match(template, /<main class="nmv2-main" data-nmv2-main><\/main>\s*<\/div>\s*<div class="nmv2-modal-layer"/);
        assert.equal(controller.root.querySelectorAll('.nmv2-kpi').length, 6);
        assert.equal(controller.root.querySelectorAll('.nmv2-action-pill').length, 3);
        assert.match(controller.root.querySelector('[data-nmv2-main]').innerHTML, /Dashboard/);
        assert.match(controller.root.querySelector('[data-nmv2-status]').innerHTML, /Healthy/);
        assert.match(controller.root.querySelector('[data-nmv2-status]').innerHTML, /AI Settings/);
        await controller._handleNav('settings');
        const aiAccordion = [...controller.root.querySelectorAll('.nmv2-settings-group')].find(group => group.querySelector('summary')?.textContent.includes('AI & Connection Profile'));
        assert.ok(aiAccordion?.hasAttribute('open'), 'AI & Connection Profile is expanded by default');
        assert.equal(controller.root._listeners.get('click').length, 1);
        assert.equal(document._listeners.get('keydown').length, 1);
        assert.equal(await ui.unmount(), true);
        assert.equal(controller._disposed, true);
        assert.equal(ui.isMounted(), false);
        assert.equal(document.getElementById('nexus-memory-v2-settings'), null);
        assert.equal(document._listeners.get('keydown').length, 0);
        assert.equal(app.events.listenerCount(), baselineBusListeners);
    } finally {
        await app.shutdown();
    }
});

test('UI startup without an active chat never reads a synthetic default canonical key', async () => {
    const harness = await createUiHarness({ chatId: null });
    const { controller } = harness;
    try {
        assert.equal(controller._currentChatId(), '');
        await controller.refresh({ reloadDoc: true });
        assert.equal(controller._doc?.metadata?.chatId, '');
        assert.equal(controller._currentChatId(), '');
    } finally {
        await harness.app.shutdown();
    }
});

test('all six memory views render and view search/filter updates incrementally', async () => {
    const harness = await createUiHarness({ seedDocs: { 'chat-1': makeFixtureDoc('chat-1') } });
    const { app, controller } = harness;
    try {
        const expected = {
            rolling_recaps: 'Alice guarded the gate',
            chapter_archives: 'Chapter 1',
            dynamic_wiki: 'North Gate',
            character_states: 'Alice',
            secrets: 'The key is under the altar',
            pinned_canon: 'Gate Rule',
        };
        for (const [viewName, text] of Object.entries(expected)) {
            await controller._handleNav(viewName);
            const main = controller.root.querySelector('[data-nmv2-main]').innerHTML;
            assert.match(main, new RegExp(VIEW_LABELS[viewName]));
            assert.match(main, new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
        }
        await controller._handleNav('dynamic_wiki');
        const search = controller.root.querySelector('[data-filter="view-search"]');
        search.value = 'North Gate';
        fireEvent(search, 'input');
        await controller.flush();
        const content = controller.root.querySelector('[data-region="view-content"]').innerHTML;
        assert.match(content, /North Gate/);
        assert.doesNotMatch(content, /Bob/);
        const character = controller.root.querySelector('[data-filter="view-character"]');
        character.value = 'Alice';
        fireEvent(character, 'change');
        assert.match(controller.root.querySelector('[data-region="view-content"]').innerHTML, /North Gate|Alice/);
    } finally {
        await app.shutdown();
    }
});

test('records search, filters and inspector expose provenance, uncertainty, protection, temporal validity and character knowledge', async () => {
    const harness = await createUiHarness({ seedDocs: { 'chat-1': makeFixtureDoc('chat-1') } });
    const { app, controller } = harness;
    try {
        await controller._handleNav('records');
        const typeFilter = controller.root.querySelector('[data-filter="record-type"]');
        typeFilter.value = 'fact';
        fireEvent(typeFilter, 'change');
        let list = controller.root.querySelector('[data-region="records-list"]').innerHTML;
        assert.match(list, /Alice guards the North Gate/);
        assert.doesNotMatch(list, /Gate Rule/);
        typeFilter.value = 'all';
        fireEvent(typeFilter, 'change');
        const search = controller.root.querySelector('[data-filter="record-search"]');
        search.value = 'key';
        fireEvent(search, 'input');
        await controller.flush();
        list = controller.root.querySelector('[data-region="records-list"]').innerHTML;
        assert.match(list, /The key is under the altar/);
        assert.doesNotMatch(list, /Gate Rule/);
        await controller._handleSelectRecord('kc_1');
        const inspector = controller.root.querySelector('[data-region="record-inspector"]').innerHTML;
        assert.match(inspector, /Provenance/);
        assert.match(inspector, /Uncertainty/);
        assert.match(inspector, /Protection/);
        assert.match(inspector, /Temporal validity/);
        assert.match(inspector, /Character knowledge boundaries/);
        assert.match(inspector, /The key is under the altar/);
        assert.match(inspector, /Known by/);
        assert.match(inspector, /Unknown to/);
        assert.match(inspector, /secret/);
        assert.match(inspector, /evidence/);
    } finally {
        await app.shutdown();
    }
});

test('editors create and edit all nine canonical record types', async () => {
    const harness = await createUiHarness({ seedDocs: { 'chat-1': makeFixtureDoc('chat-1') } });
    const { app, controller } = harness;
    try {
        const required = {
            entity: { name: 'New Entity' },
            fact: { statement: 'New fact statement', subjectId: 'ent_alice' },
            event: { title: 'New Event' },
            relationship: { fromId: 'ent_alice', toId: 'ent_bob', relationshipType: 'knows' },
            knowledge_claim: { claim: 'New knowledge claim' },
            state: { subjectId: 'ent_alice', stateType: 'status', value: 'ready' },
            rule: { name: 'New Rule' },
            recap: { summary: 'New recap summary' },
            chapter: { summary: 'New chapter summary' },
        };
        const createdIds = {};
        for (const [type, fields] of Object.entries(required)) {
            await controller._handleNewRecord(type);
            for (const [path, value] of Object.entries(fields)) setField(controller, path, value);
            await controller._handleSaveRecord();
            const record = controller._doc.records.find(item => item.type === type && !['ent_alice', 'ent_bob', 'ent_gate', 'fact_1', 'evt_1', 'rel_1', 'kc_1', 'state_1', 'rule_1', 'recap_1', 'chap_1'].includes(item.id));
            assert.ok(record, `record of type ${type} should be created`);
            createdIds[type] = record.id;
        }
        const entityId = createdIds.entity;
        await controller._handleEditRecord(entityId);
        setField(controller, 'name', 'Updated Entity');
        await controller._handleSaveRecord();
        const updated = controller._doc.records.find(record => record.id === entityId);
        assert.equal(updated.name, 'Updated Entity');
        assert.equal(updated.revision.number, 2);
    } finally {
        await app.shutdown();
    }
});

test('WKW editor opens without jumping away from its entry and saves knowledge boundaries', async () => {
    const harness = await createUiHarness({ seedDocs: { 'chat-1': makeFixtureDoc('chat-1') } });
    const { app, controller, document } = harness;
    try {
        await controller._handleNav('wkw');
        await controller._handleWkwNew();
        let lastScroll = document.scrollLog.at(-1);
        assert.equal(lastScroll.element.id, 'wkw-edit-fact');
        assert.equal(lastScroll.options.behavior, 'smooth');
        controller.root.querySelector('#wkw-edit-fact').value = 'Alice knows the password';
        controller.root.querySelector('#wkw-edit-knownby').value = 'Alice, Carol';
        controller.root.querySelector('#wkw-edit-unknownto').value = 'Bob';
        controller.root.querySelector('#wkw-edit-falsebeliefs').value = 'Bob: The password is lost';
        await controller._handleWkwSave();
        const created = controller._doc.records.find(record => record.extensions?.wkw?.fact === 'Alice knows the password');
        assert.ok(created);
        assert.deepEqual(created.extensions.wkw.knownBy, ['Alice', 'Carol']);
        assert.deepEqual(created.extensions.wkw.unknownTo, ['Bob']);
        assert.equal(created.extensions.wkw.falseBeliefs[0].character, 'Bob');
        const scrollCountBeforeEdit = document.scrollLog.length;
        await controller._handleWkwEdit(created.id);
        assert.equal(document.scrollLog.length, scrollCountBeforeEdit);
        assert.ok(controller.root.querySelector('[data-region="wkw-editor"]'));
        controller.root.querySelector('#wkw-edit-fact').value = 'Alice knows the updated password';
        await controller._handleWkwSave();
        assert.equal(controller._doc.records.find(record => record.id === created.id).extensions.wkw.fact, 'Alice knows the updated password');
        controller.matchMedia = () => ({ matches: true });
        const scrollCountBeforeSecondEdit = document.scrollLog.length;
        await controller._handleWkwEdit(created.id);
        assert.equal(document.scrollLog.length, scrollCountBeforeSecondEdit);
    } finally {
        await app.shutdown();
    }
});

test('record editor opens beside the selected entry without changing scroll position', async () => {
    const harness = await createUiHarness({ seedDocs: { 'chat-1': makeFixtureDoc('chat-1') } });
    const { app, controller, document } = harness;
    try {
        await controller._handleNav('records');
        await controller._handleSelectRecord('fact_1');
        const scrollCountBeforeEdit = document.scrollLog.length;
        await controller._handleEditRecord('fact_1');
        assert.equal(document.scrollLog.length, scrollCountBeforeEdit);
        assert.ok(controller.root.querySelector('[data-region="record-editor"]'));
        assert.ok(controller.root.querySelector('#nmv2-record-editor'));
    } finally {
        await app.shutdown();
    }
});

test('settings controls validate and persist through ConfigStore', async () => {
    const harness = await createUiHarness({ seedDocs: { 'chat-1': makeFixtureDoc('chat-1') } });
    const { app, controller, extensionSettings } = harness;
    try {
        await controller._handleNav('settings');
        assert.ok(controller.root.querySelector('.nmv2-settings-group'));
        assert.ok(controller.root.querySelector('[data-setting="ai.ingestion"]'));
        assert.ok(controller.root.querySelector('[data-setting="ai.wkw"]'));
        assert.ok(controller.root.querySelector('[data-setting="ai.recaps"]'));
        assert.ok(controller.root.querySelector('[data-setting="ai.reconciliation"]'));
        assert.ok(controller.root.querySelector('[data-setting="lorebook.enabled"]'));
        const debug = controller.root.querySelector('[data-setting="debugLogging"]');
        assert.ok(debug);
        debug.checked = true;
        fireEvent(debug, 'change');
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.equal(app.config.get('debugLogging'), true);
        assert.equal(extensionSettings.nexusMemoryV2.debugLogging, true);
        const maxTokens = controller.root.querySelector('[data-setting="retrieval.maxTokens"]');
        maxTokens.value = '1500';
        fireEvent(maxTokens, 'change');
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.equal(app.config.get('retrieval.maxTokens'), 1500);
        assert.equal(extensionSettings.nexusMemoryV2.retrieval.maxTokens, 1500);
    } finally {
        await app.shutdown();
    }
});

test('NIF and canonical JSON export/import work through the UI controller', async () => {
    const downloads = [];
    const harness = await createUiHarness({
        seedDocs: { 'chat-1': makeFixtureDoc('chat-1') },
        download: payload => downloads.push(payload),
    });
    const { app, controller } = harness;
    try {
        await controller._handleExportNif();
        assert.equal(downloads.length, 1);
        assert.match(downloads[0].filename, /\.nif\.json$/);
        const exported = JSON.parse(downloads[0].text);
        assert.equal(exported.format, 'nexus-interchange');
        const incoming = createCanonicalDocument({
            records: [createRecord('fact', {
                id: 'fact_imported',
                statement: 'Imported fact',
                scope: storyScope('chat-1'),
                sourceEvidence: [evidence('m2', 'Imported fact')],
                confidence: 0.8,
                lifecycle: { status: 'active' },
                protection: { level: 'none', locked: false },
                revision: { number: 1 },
                metadata: {},
                extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
            }, { now: NOW })],
            metadata: { chatId: 'chat-1' },
        }, { now: NOW });
        const nif = app.getService('interchange.nif');
        const incomingNif = nif.serialize(nif.export({ document: incoming }, { now: NOW }));
        await controller._previewImportText(incomingNif);
        assert.equal(controller.state.modal.title, 'NIF import preview');
        await controller._applyImportFromModal();
        assert.equal(controller._doc.records.some(record => record.id === 'fact_imported'), true);
        await controller._handleExportJson();
        assert.equal(downloads.length, 2);
        const canonicalJson = JSON.parse(downloads[1].text);
        assert.equal(canonicalJson.records.some(record => record.id === 'fact_imported'), true);
        const incoming2 = createCanonicalDocument({
            records: [createRecord('fact', {
                id: 'fact_imported_2',
                statement: 'Imported canonical fact',
                scope: storyScope('chat-1'),
                sourceEvidence: [evidence('m3', 'Imported canonical fact')],
                confidence: 0.8,
                lifecycle: { status: 'active' },
                protection: { level: 'none', locked: false },
                revision: { number: 1 },
                metadata: {},
                extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
            }, { now: NOW })],
            metadata: { chatId: 'chat-1' },
        }, { now: NOW });
        await controller._previewImportText(JSON.stringify(incoming2));
        assert.equal(controller.state.modal.title, 'Canonical JSON import preview');
        await controller._applyImportFromModal();
        assert.equal(controller._doc.records.some(record => record.id === 'fact_imported_2'), true);
    } finally {
        await app.shutdown();
    }
});

test('v1 migration preview, apply and rollback work from the UI without modifying v1 data', async () => {
    const extensionSettings = {
        nexusMemory: { enabled: true, lorebook: { enabled: true, targetName: '<Char> - Nexus Memory' } },
        whoKnowsWhat: { enablePromptInjection: true },
        nexusMemoryInlineAvatars: { enabled: true, characters: { c1: { name: 'Alice' } } },
    };
    const chatMetadata = {
        nexusMemory: {
            version: 1,
            tiers: {
                wiki: [{ id: 'wik_1', name: 'North Gate', content: 'A fortified gate.' }],
                secrets: [{ id: 'sec_1', title: 'Hidden Key', secret: 'The key is under the altar.', knownBy: ['Alice'], unknownTo: ['Bob'] }],
            },
            checkpoints: [],
        },
        whoKnowsWhat: { lastProcessedMsgIdx: 0, items: [{ id: 'wkw_1', fact: 'Alice knows the password', knownBy: ['Alice'], unknownTo: ['Bob'] }] },
    };
    const harness = await createUiHarness({ extensionSettings, chatMetadata });
    const { app, controller } = harness;
    try {
        await controller._handleMigrationPreview();
        assert.equal(controller.state.modal.title, 'v1 migration preview');
        await controller._handleMigrationApply();
        assert.equal(controller._doc.records.some(record => record.id === 'wik_1'), true);
        assert.equal(controller._doc.records.some(record => record.id === 'sec_1'), true);
        assert.equal(extensionSettings.nexusMemory.enabled, true);
        assert.equal(chatMetadata.nexusMemory.tiers.wiki[0].name, 'North Gate');
        await controller._handleMigrationRollback();
        assert.equal(controller._doc.records.some(record => record.id === 'wik_1'), false);
    } finally {
        await app.shutdown();
    }
});

test('chat switching resets UI state, reloads the new chat and keeps a single set of listeners', async () => {
    const docA = makeFixtureDoc('chat-1');
    const docB = createCanonicalDocument({
        records: [createRecord('fact', {
            id: 'fact_chat2',
            statement: 'Chat two fact',
            scope: storyScope('chat-2'),
            sourceEvidence: [evidence('m4', 'Chat two fact')],
            confidence: 0.8,
            lifecycle: { status: 'active' },
            protection: { level: 'none', locked: false },
            revision: { number: 1 },
            metadata: {},
            extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
        }, { now: NOW })],
        metadata: { chatId: 'chat-2' },
    }, { now: NOW });
    const harness = await createUiHarness({ seedDocs: { 'chat-1': docA, 'chat-2': docB } });
    const { app, controller, ctx, document } = harness;
    try {
        await controller._handleNav('records');
        await controller._handleSelectRecord('fact_1');
        assert.equal(controller.state.selectedRecordId, 'fact_1');
        ctx.chatId = 'chat-2';
        await controller.handleChatChanged('chat-2');
        assert.equal(controller.state.selectedRecordId, null);
        assert.equal(controller._doc.metadata.chatId, 'chat-2');
        assert.equal(controller._doc.records.some(record => record.id === 'fact_chat2'), true);
        for (let i = 0; i < 5; i++) {
            await controller._handleNav(i % 2 === 0 ? 'dashboard' : 'records');
        }
        assert.equal(controller.root._listeners.get('click').length, 1);
        assert.equal(document._listeners.get('keydown').length, 1);
    } finally {
        await app.shutdown();
    }
});

test('large datasets paginate with load more and long records remain inspectable', async () => {
    const records = [];
    for (let i = 0; i < 120; i++) {
        records.push(createRecord('fact', {
            id: `fact_${i}`,
            statement: `Fact ${i} ${'long text '.repeat(40)}`,
            scope: storyScope('chat-1'),
            sourceEvidence: [evidence(`m${i}`, `Fact ${i}`)],
            confidence: 0.8,
            lifecycle: { status: 'active' },
            protection: { level: 'none', locked: false },
            revision: { number: 1 },
            metadata: {},
            extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
        }, { now: NOW }));
    }
    const doc = createCanonicalDocument({ records, metadata: { chatId: 'chat-1' } }, { now: NOW });
    const harness = await createUiHarness({ seedDocs: { 'chat-1': doc } });
    const { app, controller } = harness;
    try {
        await controller._handleNav('records');
        let list = controller.root.querySelector('[data-region="records-list"]').innerHTML;
        assert.match(list, /Showing 50 of 120 records/);
        await controller._handleAction('record-load-more', findAction(controller, 'record-load-more'));
        list = controller.root.querySelector('[data-region="records-list"]').innerHTML;
        assert.match(list, /Showing 100 of 120 records/);
        await controller._handleAction('record-load-more', findAction(controller, 'record-load-more'));
        list = controller.root.querySelector('[data-region="records-list"]').innerHTML;
        assert.match(list, /Showing 120 records/);
        await controller._handleSelectRecord('fact_0');
        const inspector = controller.root.querySelector('[data-region="record-inspector"]').innerHTML;
        assert.match(inspector, /Fact 0/);
        assert.match(inspector, /long text/);
    } finally {
        await app.shutdown();
    }
});

test('template includes mobile/touch/reduced-motion styles and every rendered button is wired to an action', async () => {
    const template = renderV2Template();
    assert.match(template, /@media \(max-width: 720px\)/);
    assert.match(template, /touch-action: manipulation/);
    assert.match(template, /prefers-reduced-motion: reduce/);
    assert.match(template, /min-height: 44px/);
    assert.match(template, /-webkit-overflow-scrolling: touch/);
    assert.match(template, /env\(safe-area-inset/);
    const harness = await createUiHarness({ seedDocs: { 'chat-1': makeFixtureDoc('chat-1') } });
    const { app, controller } = harness;
    try {
        for (const nav of ['dashboard', ...Object.keys(VIEW_LABELS), 'records', 'wkw', 'settings', 'tools']) {
            await controller._handleNav(nav);
            const buttons = controller.root.querySelectorAll('button');
            assert.ok(buttons.length > 0, `${nav} should render buttons`);
            for (const button of buttons) {
                assert.ok(button.hasAttribute('data-action') || button.hasAttribute('data-modal-action'), `button in ${nav} must be wired: ${button.outerHTML.slice(0, 120)}`);
            }
        }
    } finally {
        await app.shutdown();
    }
});


test('Overview counts Dynamic Wiki and Character States from canonical records', async () => {
    const harness = await createUiHarness({ seedDocs: { 'chat-1': makeFixtureDoc('chat-1') } });
    const { app, controller } = harness;
    try {
        const counts = controller._computeViewCounts(makeFixtureDoc('chat-1'), 'chat-1');
        assert.equal(counts.dynamic_wiki, 7);
        assert.equal(counts.character_states, 1);
        await controller._handleNav('dashboard');
        const html = controller.root.querySelector('[data-nmv2-main]').innerHTML;
        assert.match(html, /7 entries/);
        assert.match(html, /1 entries/);
    } finally {
        await app.shutdown();
    }
});

test('ICA settings save through SillyTavern and immediately request a visible-message refresh', async () => {
    const harness = await createUiHarness({ seedDocs: { 'chat-1': makeFixtureDoc('chat-1') } });
    const { app, controller, ctx } = harness;
    try {
        app.config.set('ica.enabled', true);
        app.config.set('ica.characters.Qiu Meihua', { id: 'Qiu Meihua', name: 'Qiu Meihua', enabled: true });
        await app.config.save();
        ctx.savedSettings = 0;
        let refreshes = 0;
        const integration = app.getService('integration.sillytavern');
        const originalRefresh = integration.refreshIca.bind(integration);
        integration.refreshIca = async options => { refreshes++; return originalRefresh(options); };
        await controller.refresh({ reloadDoc: true });
        await controller._handleNav('ica');
        const size = controller.root.querySelector('[data-setting="ica.avatarSize"]');
        assert.ok(size);
        size.value = '480';
        await controller._handleSettingChange(size);
        assert.equal(app.config.get('ica.avatarSize'), 480);
        assert.equal(ctx.savedSettings, 1);
        assert.equal(refreshes, 1);
        const toggle = controller.root.querySelector('[data-setting="ica.characters.Qiu Meihua.enabled"]');
        assert.ok(toggle);
        toggle.checked = false;
        await controller._handleSettingChange(toggle);
        assert.equal(app.config.get('ica.characters.Qiu Meihua.enabled'), false);
        assert.equal(ctx.savedSettings, 2);
        assert.equal(refreshes, 2);
        const html = controller.root.querySelector('[data-nmv2-main]').innerHTML;
        assert.match(html, /max="1024"/);
        assert.doesNotMatch(html, /data-setting="ica\.avatarWidth"/);
        assert.doesNotMatch(html, /data-setting="ica\.avatarHeight"/);
    } finally {
        await app.shutdown();
    }
});


test('five-tab navigation remains compact on narrow Android widths', () => {
    const template = renderV2Template();
    assert.match(template, /grid-template-columns: repeat\(5, minmax\(0, 1fr\)\)/);
    assert.match(template, /max-width: 390px/);
    assert.match(template, /font-size: 9px/);
    assert.match(template, /white-space: nowrap/);
});


test('manual WKW extraction opens a range-selection dialog with arbitrary numeric input', async () => {
    const harness = await createUiHarness({ seedDocs: { 'chat-1': makeFixtureDoc('chat-1') }, chat: Array.from({ length: 1250 }, (_, index) => ({ id: `m${index}`, name: 'Alice', is_user: false, mes: `Message ${index}` })) });
    const { app, controller } = harness;
    try {
        await controller._handleRunWkw();
        assert.equal(controller.state.modal.title, 'Manual Memory Extraction');
        assert.match(controller.state.modal.body, /data-modal-field="manual-range"/);
        assert.match(controller.state.modal.body, /data-modal-field="manual-count"/);
        assert.match(controller.state.modal.body, /1250/);
    } finally {
        await app.shutdown();
    }
});


test('memory entry titles are concise and meaningful instead of copying long entry text', () => {
    const statement = 'The northern kingdom declared war on the eastern empire.';
    assert.equal(recordTitle({ type: 'fact', statement }), 'Northern Kingdom Declared War Eastern Empire');
    const longTitle = 'Qiu Meihua has known the protagonist since childhood and trusts them.';
    assert.equal(recordTitle({ type: 'fact', title: longTitle, statement: longTitle }), 'Qiu Meihua Known Protagonist Since Childhood Trusts');
    assert.equal(recordTitle({ type: 'entity', name: 'Qiu Meihua', description: 'A long character description.' }), 'Qiu Meihua');
});
