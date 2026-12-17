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
import { createFakeIndexedDBFactory } from './helpers/fake-indexeddb.js';
import { createFakeDocument, createFakeWindow, fireEvent } from './helpers/fake-dom.js';

const NOW = Date.UTC(2026, 0, 1, 0, 0, 0);
const silentLogger = () => createLogger({ name: 'ui-actions-test', level: 'silent' });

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
        saveSettingsDebounced: () => {},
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
        dbName: `nexusMemoryV2UiActions-${Math.random().toString(36).slice(2)}`,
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
    const ui = app.getService('ui.service');
    await ui.mount({ templateName: 'settings', targetSelector: '#extensions_settings2', rootId: 'nexus-memory-v2-settings' });
    const controller = ui.getController();
    controller.download = download || controller.download;
    controller.confirm = confirm;
    controller.matchMedia = createFakeWindow().matchMedia;
    await controller.refresh({ reloadDoc: true });
    return { app, ui, controller, document, target, ctx, platform, store, eventSource, eventTypes, worldInfo, extensionSettings, chatMetadata, factory, indexedDB };
}

function findAction(controller, action, attrs = {}) {
    const parts = [`[data-action="${action}"]`];
    for (const [key, value] of Object.entries(attrs)) parts.push(`[data-${key}="${value}"]`);
    return controller.root.querySelector(parts.join(''));
}

function setField(controller, path, value) {
    const container = controller.root.querySelector('#nmv2-record-editor-fields') || controller.root.querySelector('#nmv2-record-editor');
    const element = container.querySelector(`[data-field="${path}"]`);
    assert.ok(element, `field ${path} should exist`);
    if (element.type === 'checkbox') element.checked = Boolean(value);
    else element.value = String(value);
    return element;
}

test('UI sync actions cover navigation, selection, editors, filters, pagination, compact mode, banners and modal close', async () => {
    const harness = await createUiHarness({ seedDocs: { 'chat-1': makeFixtureDoc('chat-1') } });
    const { app, controller } = harness;
    try {
        for (const nav of ['dashboard', 'records', 'wkw', 'ica', 'settings']) {
            const element = findAction(controller, 'nav', { nav });
            assert.ok(element, `primary tab ${nav} should exist`);
            await controller._handleAction('nav', element);
            assert.equal(controller.state.nav, nav);
        }
        await controller._handleNav('ica');
        const toolsLink = findAction(controller, 'nav', { nav: 'tools' });
        assert.ok(toolsLink, 'ICA view should retain access to maintenance tools');
        await controller._handleAction('nav', toolsLink);
        assert.equal(controller.state.nav, 'tools');
        controller.state.lastError = 'test error';
        await controller._handleAction('dismiss-error', findAction(controller, 'dismiss-error'));
        assert.equal(controller.state.lastError, null);
        controller.state.lastSuccess = 'test success';
        await controller._handleAction('dismiss-success', findAction(controller, 'dismiss-success'));
        assert.equal(controller.state.lastSuccess, null);
        await controller._handleAction('toggle-compact', findAction(controller, 'toggle-compact'));
        assert.equal(controller.state.compact, true);
        assert.equal(controller.root.classList.contains('nmv2-compact'), true);
        await controller._handleAction('toggle-compact', findAction(controller, 'toggle-compact'));
        assert.equal(controller.state.compact, false);
        controller._openModal({ title: 'Test', body: 'Body', actions: [{ label: 'Close', action: 'close' }] });
        assert.ok(controller.state.modal);
        fireEvent(controller.root, 'keydown', { key: 'Escape' });
        assert.equal(controller.state.modal, null);
        controller._openModal({ title: 'Test', body: 'Body', actions: [{ label: 'Close', action: 'close' }] });
        await controller._handleAction('close-modal', findAction(controller, 'close-modal'));
        assert.equal(controller.state.modal, null);

        await controller._handleNav('records');
        await controller._handleAction('select-record', findAction(controller, 'select-record', { 'record-id': 'fact_1' }));
        assert.equal(controller.state.selectedRecordId, 'fact_1');
        const newTypeSelect = controller.root.querySelector('[data-editor-new-type]');
        newTypeSelect.value = 'fact';
        await controller._handleAction('new-record-from-select', findAction(controller, 'new-record-from-select'));
        assert.equal(controller.state.editingRecordType, 'fact');
        const editorType = controller.root.querySelector('[data-editor-type]');
        editorType.value = 'rule';
        fireEvent(editorType, 'change');
        assert.equal(controller.state.editingRecordType, 'rule');
        await controller._handleSelectRecord('fact_1');
        await controller._handleAction('edit-record', findAction(controller, 'edit-record', { 'record-id': 'fact_1' }));
        assert.equal(controller.state.editingRecordId, 'fact_1');
        await controller._handleAction('cancel-edit', findAction(controller, 'cancel-edit'));
        assert.equal(controller.state.editingRecordId, null);
        controller.state.recordSearch = 'x';
        controller.state.recordType = 'fact';
        controller.state.recordLimit = 1;
        await controller._handleAction('clear-record-filters', findAction(controller, 'clear-record-filters'));
        assert.equal(controller.state.recordSearch, '');
        assert.equal(controller.state.recordType, 'all');
        assert.equal(controller.state.recordLimit, 50);
        controller.state.recordLimit = 1;
        await controller._handleAction('record-load-more', findAction(controller, 'record-load-more'));
        assert.equal(controller.state.recordLimit, 51);
        await controller._handleNav('dynamic_wiki');
        controller.state.viewLimit = 1;
        await controller._handleAction('view-load-more', findAction(controller, 'view-load-more'));
        assert.equal(controller.state.viewLimit, 101);
        await controller._handleNav('wkw');
        controller.state.wkwLimit = 1;
        await controller._handleAction('wkw-load-more', findAction(controller, 'wkw-load-more'));
        assert.equal(controller.state.wkwLimit, 51);
        await controller._handleAction('wkw-new', findAction(controller, 'wkw-new'));
        assert.equal(controller.state.wkwEditingId, 'new');
        await controller._handleAction('wkw-edit', findAction(controller, 'wkw-edit', { 'record-id': 'kc_1' }));
        assert.equal(controller.state.wkwEditingId, 'kc_1');
        await controller._handleAction('wkw-cancel', findAction(controller, 'wkw-cancel'));
        assert.equal(controller.state.wkwEditingId, null);
    } finally {
        await app.shutdown();
    }
});

test('UI async actions cover refresh, extraction jobs, snapshots, validation, prompt preview, lorebook, views and export/import', async () => {
    const downloads = [];
    const chat = [
        { name: 'Alice', is_user: false, mes: 'Alice knows the gate is open.' },
        { name: 'Bob', is_user: false, mes: 'Bob knows the gate is open.' },
    ];
    const harness = await createUiHarness({
        seedDocs: { 'chat-1': makeFixtureDoc('chat-1') },
        chat,
        download: payload => downloads.push(payload),
    });
    const { app, controller } = harness;
    try {
        const jobs = app.getService('jobs.service');
        await controller._handleAction('refresh', findAction(controller, 'refresh'));
        assert.equal(controller._lastAction, 'Refreshed');
        await controller._handleAction('ingest-chat', findAction(controller, 'ingest-chat'));
        assert.ok(jobs.listJobs({ type: 'ingestion.ingestChat' }).length > 0);
        await jobs.waitForIdle({ timeoutMs: 5000 });
        await controller._handleAction('run-wkw', findAction(controller, 'run-wkw'));
        assert.equal(controller.state.modal.title, 'Manual Memory Extraction');
        assert.match(controller.state.modal.body, /value="dynamic_wiki"/);
        assert.match(controller.state.modal.body, /value="character_states"/);
        assert.match(controller.state.modal.body, /value="wkw"/);
        assert.match(controller.state.modal.body, /data-modal-field="manual-start"/);
        assert.match(controller.state.modal.body, /data-modal-field="manual-end"/);
        controller.root.querySelector('[data-modal-field="manual-mode"]').value = 'all';
        controller.root.querySelector('[data-modal-field="manual-range"]').value = 'last';
        controller.root.querySelector('[data-modal-field="manual-count"]').value = '2';
        await controller._handleModalAction('run-manual-extraction');
        assert.ok(jobs.listJobs({ type: 'memory.manualExtract' }).length > 0);
        await jobs.waitForIdle({ timeoutMs: 5000 });
        await controller._handleAction('generate-recap', findAction(controller, 'generate-recap'));
        assert.ok(jobs.listJobs({ type: 'recap.generate' }).length > 0);
        await jobs.waitForIdle({ timeoutMs: 5000 });
        await controller._handleAction('merge-recaps-chapter', findAction(controller, 'merge-recaps-chapter'));
        assert.ok(controller._doc.records.some(record => record.type === 'chapter' && record.tags?.includes('merged')));
        await controller._handleAction('rebuild-indexes', findAction(controller, 'rebuild-indexes'));
        assert.ok(jobs.listJobs({ type: 'indexing.rebuild' }).length > 0);
        await jobs.waitForIdle({ timeoutMs: 5000 });
        await controller._handleAction('maintenance', findAction(controller, 'maintenance'));
        assert.ok(jobs.listJobs({ type: 'maintenance.run' }).length > 0);
        await jobs.waitForIdle({ timeoutMs: 5000 });
        await controller._handleAction('create-snapshot', findAction(controller, 'create-snapshot'));
        assert.ok(controller._snapshots.length > 0);
        await controller._handleAction('validate-stored', findAction(controller, 'validate-stored'));
        assert.equal(controller.state.modal.title, 'Stored data validation');
        await controller._handleModalAction('validate-close');
        await controller._handleAction('preview-prompt', findAction(controller, 'preview-prompt'));
        assert.equal(controller.state.modal.title, 'Prompt context preview');
        await controller._handleModalAction('prompt-preview-close');
        await controller._handleAction('sync-lorebook', findAction(controller, 'sync-lorebook'));
        assert.equal(controller.state.modal.title, 'Lorebook synchronization');
        assert.match(controller.state.modal.body, /nmv2-kpi-grid/);
        assert.match(controller.state.modal.body, /View raw JSON details/);
        await controller._handleModalAction('close');
        await controller._handleAction('refresh-views', findAction(controller, 'refresh-views'));
        assert.equal(controller._lastAction, 'Views refreshed');
        await controller._handleAction('export-nif', findAction(controller, 'export-nif'));
        assert.equal(downloads.length, 1);
        await controller._handleAction('export-json', findAction(controller, 'export-json'));
        assert.equal(downloads.length, 2);
        await controller._handleNav('tools');
        const input = controller.root.querySelector('[data-file="import-json"]');
        let clicked = 0;
        input.click = () => { clicked++; };
        await controller._handleAction('import-json', findAction(controller, 'import-json'));
        assert.equal(clicked, 1);
        await controller._handleAction('migration-preview', findAction(controller, 'migration-preview'));
        assert.equal(controller.state.modal.title, 'v1 migration preview');
        assert.match(controller.state.modal.body, /nmv2-kpi-grid/);
        assert.match(controller.state.modal.body, /View raw JSON details/);
        await controller._handleModalAction('migration-preview-close');
        await controller._handleNav('settings');
        await controller._handleAction('settings-save', findAction(controller, 'settings-save'));
        assert.equal(controller._lastAction, 'Settings saved');
        await controller._handleAction('settings-reset', findAction(controller, 'settings-reset'));
        assert.equal(controller._lastAction, 'Settings reset');
        await controller._handleNav('tools');
        const delayed = await jobs.enqueue('maintenance.run', { chatId: 'chat-1' }, { delayMs: 60000, dedupeKey: 'ui-actions-delayed' });
        await controller._handleAction('cancel-pending-jobs', findAction(controller, 'cancel-pending-jobs'));
        assert.equal(jobs.getJob(delayed.id).status, 'cancelled');
        await controller._handleAction('clear-completed-jobs', findAction(controller, 'clear-completed-jobs'));
        assert.match(controller._lastAction, /Cleared/);
        await controller._handleAction('recover-jobs', findAction(controller, 'recover-jobs'));
        assert.equal(controller._lastAction, 'Jobs recovered');
        await controller._handleAction('refresh-snapshots', findAction(controller, 'refresh-snapshots'));
        assert.equal(controller._lastAction, 'Snapshots refreshed');
        const snapshotId = controller._snapshots[0].id;
        await controller._handleAction('restore-snapshot', { dataset: { snapshotId } });
        assert.match(controller._lastAction, /Restored snapshot/);
        await controller._handleAction('create-snapshot', findAction(controller, 'create-snapshot'));
        const deleteId = controller._snapshots[0].id;
        await controller._handleAction('delete-snapshot', { dataset: { snapshotId: deleteId } });
        assert.match(controller._lastAction, /Deleted snapshot/);
        await controller._handleAction('refresh-v1', findAction(controller, 'refresh-v1'));
        assert.equal(controller._lastAction, 'v1 data refreshed');
        await controller._handleAction('refresh-ica', findAction(controller, 'refresh-ica'));
        assert.equal(controller._lastAction, 'ICA compatibility refreshed');
        await controller._handleAction('refresh-jobs', findAction(controller, 'refresh-jobs'));
        assert.equal(controller._lastAction, 'Jobs refreshed');
        await controller._handleNav('records');
        await controller._handleNewRecord('fact');
        setField(controller, 'statement', 'UI action created fact');
        await controller._handleAction('save-record', findAction(controller, 'save-record'));
        const created = controller._doc.records.find(record => record.statement === 'UI action created fact');
        assert.ok(created);
        await controller._handleAction('delete-record', { dataset: { recordId: created.id } });
        assert.equal(controller._doc.records.some(record => record.id === created.id), false);
        await controller._handleSelectRecord('fact_1');
        await controller._handleAction('transition-lifecycle', findAction(controller, 'transition-lifecycle', { status: 'archived' }));
        assert.equal(controller._doc.records.find(record => record.id === 'fact_1').lifecycle.status, 'archived');
        await controller._handleSelectRecord('fact_1');
        await controller._handleAction('set-protection', findAction(controller, 'set-protection', { level: 'locked' }));
        assert.equal(controller._doc.records.find(record => record.id === 'fact_1').protection.level, 'locked');
        await controller._handleSelectRecord('ent_alice');
        const mergeSelect = controller.root.querySelector('[data-merge-target]');
        mergeSelect.value = 'ent_bob';
        await controller._handleAction('merge-entity', findAction(controller, 'merge-entity', { 'record-id': 'ent_alice' }));
        assert.equal(controller._doc.extensions.identity.redirects.ent_alice.targetId, 'ent_bob');
        await controller._handleNav('wkw');
        await controller._handleWkwNew();
        controller.root.querySelector('#wkw-edit-fact').value = 'UI action WKW fact';
        controller.root.querySelector('#wkw-edit-knownby').value = 'Alice';
        await controller._handleAction('wkw-save', findAction(controller, 'wkw-save'));
        const wkwRecord = controller._doc.records.find(record => record.extensions?.wkw?.fact === 'UI action WKW fact');
        assert.ok(wkwRecord);
        await controller._handleAction('wkw-delete', { dataset: { recordId: wkwRecord.id } });
        assert.equal(controller._doc.records.some(record => record.id === wkwRecord.id), false);
        await controller._handleNav('dashboard');
        await controller._handleAction('reset-chat', findAction(controller, 'reset-chat'));
        assert.equal(controller._doc.records.length, 0);
    } finally {
        await app.shutdown();
    }
});

test('UI migration actions preview, apply, rollback and recover work with v1 data', async () => {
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
        await controller._handleNav('tools');
        await controller._handleAction('migration-preview', findAction(controller, 'migration-preview'));
        assert.equal(controller.state.modal.title, 'v1 migration preview');
        await controller._handleModalAction('migration-preview-close');
        await controller._handleAction('migration-apply', findAction(controller, 'migration-apply'));
        assert.equal(controller._doc.records.some(record => record.id === 'wik_1'), true);
        assert.equal(extensionSettings.nexusMemory.enabled, true);
        await controller._handleAction('migration-rollback', findAction(controller, 'migration-rollback'));
        assert.equal(controller._doc.records.some(record => record.id === 'wik_1'), false);
        await controller._handleAction('migration-recover', findAction(controller, 'migration-recover'));
        assert.match(controller._lastAction, /Migration recovery/);
        await controller._handleAction('migration-preview', findAction(controller, 'migration-preview'));
        await controller._handleModalAction('migration-apply');
        assert.equal(controller.state.modal.title, 'Migration result');
        assert.match(controller.state.modal.body, /nmv2-kpi-grid/);
        assert.match(controller.state.modal.body, /View raw JSON details/);
        assert.equal(controller._doc.records.some(record => record.id === 'wik_1'), true);
    } finally {
        await app.shutdown();
    }
});

test('UI modal actions close, apply import and migration apply reliably', async () => {
    const harness = await createUiHarness({ seedDocs: { 'chat-1': makeFixtureDoc('chat-1') } });
    const { app, controller } = harness;
    try {
        controller._openModal({ title: 'Test', body: 'Body', actions: [{ label: 'Close', action: 'close' }] });
        await controller._handleModalAction('close');
        assert.equal(controller.state.modal, null);
        controller._openModal({ title: 'Test', body: 'Body', actions: [{ label: 'Close', action: 'close' }] });
        await controller._handleModalAction('migration-preview-close');
        assert.equal(controller.state.modal, null);
        controller._openModal({ title: 'Test', body: 'Body', actions: [{ label: 'Close', action: 'close' }] });
        await controller._handleModalAction('prompt-preview-close');
        assert.equal(controller.state.modal, null);
        controller._openModal({ title: 'Test', body: 'Body', actions: [{ label: 'Close', action: 'close' }] });
        await controller._handleModalAction('validate-close');
        assert.equal(controller.state.modal, null);
        const incoming = createCanonicalDocument({
            records: [createRecord('fact', {
                id: 'fact_modal_import',
                statement: 'Modal imported fact',
                scope: storyScope('chat-1'),
                sourceEvidence: [evidence('m-modal', 'Modal imported fact')],
                confidence: 0.8,
                lifecycle: { status: 'active' },
                protection: { level: 'none', locked: false },
                revision: { number: 1 },
                metadata: {},
                extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
            }, { now: NOW })],
            metadata: { chatId: 'chat-1' },
        }, { now: NOW });
        await controller._previewImportText(JSON.stringify(incoming));
        assert.equal(controller.state.modal.title, 'Canonical JSON import preview');
        await controller._handleModalAction('apply-import');
        assert.equal(controller._doc.records.some(record => record.id === 'fact_modal_import'), true);
        assert.equal(controller.state.modal, null);
        await controller._handleNav('tools');
        const fileInput = controller.root.querySelector('[data-file="import-json"]');
        fileInput.files = [{ text: async () => JSON.stringify(incoming) }];
        fireEvent(fileInput, 'change');
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.equal(controller.state.modal.title, 'Canonical JSON import preview');
        await controller._handleModalAction('close');
    } finally {
        await app.shutdown();
    }
});

test('mobile CSS includes touch, safe-area, scroll containment and reduced-motion rules', () => {
    const template = renderV2Template();
    assert.match(template, /@media \(max-width: 720px\)/);
    assert.match(template, /touch-action: manipulation/);
    assert.ok(template.includes('grid-template-columns: repeat(5, minmax(0, 1fr))'));
    assert.match(template, /overscroll-behavior: contain/);
    assert.match(template, /-webkit-overflow-scrolling: touch/);
    assert.match(template, /env\(safe-area-inset/);
    assert.match(template, /font-size: 16px/);
    assert.match(template, /min-height: 44px/);
    assert.match(template, /prefers-reduced-motion: reduce/);
});
