import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { indexedDB } from 'fake-indexeddb';
import { createNexusMemoryNext, ensureNextStylesheet } from '../src/bootstrap.js';
import { IndexedDbMemoryStore } from '../src/persistence/indexeddb-memory-store.js';
import { computeNifChecksum } from '../../v2/interchange/nif.js';


function zipU16(value) { return [value & 255, value >>> 8 & 255]; }
function zipU32(value) { return [value & 255, value >>> 8 & 255, value >>> 16 & 255, value >>> 24 & 255]; }
function zipCrc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    return (crc ^ 0xffffffff) >>> 0;
}
function makeStoredZip(files) {
    const locals = []; const centrals = []; let offset = 0;
    for (const file of files) {
        const name = new TextEncoder().encode(file.name); const data = file.data; const crc = zipCrc32(data);
        const local = new Uint8Array([...zipU32(0x04034b50), ...zipU16(20), ...zipU16(0), ...zipU16(0),
            ...zipU16(0), ...zipU16(0), ...zipU32(crc), ...zipU32(data.length), ...zipU32(data.length),
            ...zipU16(name.length), ...zipU16(0), ...name, ...data]);
        const central = new Uint8Array([...zipU32(0x02014b50), ...zipU16(20), ...zipU16(20), ...zipU16(0),
            ...zipU16(0), ...zipU16(0), ...zipU16(0), ...zipU32(crc), ...zipU32(data.length), ...zipU32(data.length),
            ...zipU16(name.length), ...zipU16(0), ...zipU16(0), ...zipU16(0), ...zipU16(0),
            ...zipU32(0), ...zipU32(offset), ...name]);
        locals.push(local); centrals.push(central); offset += local.length;
    }
    const join = parts => {
        const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
        let cursor = 0; for (const part of parts) { result.set(part, cursor); cursor += part.length; }
        return result;
    };
    const localBytes = join(locals); const centralBytes = join(centrals);
    const end = new Uint8Array([...zipU32(0x06054b50), ...zipU16(0), ...zipU16(0),
        ...zipU16(files.length), ...zipU16(files.length), ...zipU32(centralBytes.length),
        ...zipU32(localBytes.length), ...zipU16(0)]);
    return join([localBytes, centralBytes, end]);
}

function eventBus() {
    const listeners = new Map();
    return {
        on(type, callback) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(callback);
        },
        off(type, callback) { listeners.get(type)?.delete(callback); },
        emit(type, ...args) { for (const callback of listeners.get(type) || []) callback(...args); },
        count() { return [...listeners.values()].reduce((sum, set) => sum + set.size, 0); },
    };
}

test('boots the root runtime with read-only chat access and cleans up all resources', async () => {
    const dom = new JSDOM('<!doctype html><body><div id="extensions_settings"></div><div id="chat"></div></body>');
    const bus = eventBus();
    const chat = Object.freeze([
        Object.freeze({ mes: 'Ari entered the archive.', name: 'Ari', is_user: false, send_date: 1 }),
    ]);
    const transcriptBefore = JSON.stringify(chat);
    const promptCalls = [];
    let settingsSaves = 0;
    const context = {
        chat,
        characters: [{ avatar: 'ari.png', name: 'Ari' }],
        groups: [],
        characterId: 0,
        groupId: null,
        chatId: 'story-a',
        extensionSettings: { nexus_memory_next: { ingestion: { autoExtractLagMessages: 0 } } },
        eventSource: bus,
        eventTypes: {
            MESSAGE_RECEIVED: 'MESSAGE_RECEIVED',
            MESSAGE_SENT: 'MESSAGE_SENT',
            MESSAGE_EDITED: 'MESSAGE_EDITED',
            MESSAGE_DELETED: 'MESSAGE_DELETED',
            MESSAGE_SWIPED: 'MESSAGE_SWIPED',
            USER_MESSAGE_RENDERED: 'USER_MESSAGE_RENDERED',
            CHARACTER_MESSAGE_RENDERED: 'CHARACTER_MESSAGE_RENDERED',
            CHAT_CHANGED: 'CHAT_CHANGED',
            CHAT_LOADED: 'CHAT_LOADED',
            CHAT_CREATED: 'CHAT_CREATED',
            CHAT_DELETED: 'CHAT_DELETED',
            CHARACTER_EDITED: 'CHARACTER_EDITED',
            WORLDINFO_UPDATED: 'WORLDINFO_UPDATED',
            SETTINGS_UPDATED: 'SETTINGS_UPDATED',
        },
        getCurrentChatId: () => 'story-a',
        getThumbnailUrl: (_type, avatar) => '/thumbnail/' + avatar,
        saveSettingsDebounced: () => { settingsSaves += 1; },
        async generateRaw() { return '{"records":[]}'; },
        async getTokenCountAsync(value) { return String(value).length; },
        setExtensionPrompt(...args) { promptCalls.push(args); },
        async loadWorldInfo() { return null; },
        async saveWorldInfo() {},
    };
    const app = await createNexusMemoryNext({
        sillyTavern: { getContext: () => context },
        document: dom.window.document,
        indexedDB,
    });
    assert.ok(app.platform);
    assert.ok(app.jobRunner);
    assert.ok(app.dashboard);
    assert.ok(app.icaImportPanel);
    assert.equal(app.platform.getActiveScope().id, 'story-a');
    assert.equal(app.platform.getActiveCharacterId(), 'ari.png');
    assert.equal(app.dashboard.root.isConnected, true);
    assert.equal(app.icaImportPanel.root.isConnected, true);
    assert.equal(JSON.stringify(chat), transcriptBefore);
    assert.equal(promptCalls.length > 0, true);
    assert.equal(bus.count() > 0, true);

    // The adapter must bridge host events into the scheduler; merely
    // subscribing the scheduler to the adapter is not sufficient.
    for (let index = 0; index < 4; index += 1) bus.emit('MESSAGE_RECEIVED', {});
    await app.scheduler.inFlight;
    const ingestionState = await app.store.loadIngestionState('story-a');
    assert.equal(Object.values(ingestionState.messages).some(item => item.status === 'processed'), true);

    assert.equal(app.jobRunner.handlers.has('indexing'), true, 'the durable indexing handler must be registered');
    const indexingResult = await app.jobRunner.handlers.get('indexing')({}, { scopeId: 'story-a' });
    assert.equal(indexingResult.scopeId, 'story-a');
    assert.ok(indexingResult.recordsIndexed >= 0);
    const persistedIndexStatus = await app.store.loadEngineState('story-a', 'memory-search-index');
    assert.equal(persistedIndexStatus.version, 1);
    assert.equal(persistedIndexStatus.recordsIndexed, indexingResult.recordsIndexed);

    await app.destroy();
    assert.equal(bus.count(), 0);
    assert.equal(JSON.stringify(chat), transcriptBefore);
    assert.equal(dom.window.document.querySelector('#nexus-memory-next-settings'), null);
    assert.equal(settingsSaves, 0);
});


test('injects the nested Greenfield stylesheet into document.head with a cache-busting version', () => {
    const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>');
    const first = ensureNextStylesheet(dom.window.document);
    assert.ok(first);
    assert.equal(first.parentElement, dom.window.document.head);
    assert.equal(first.rel, 'stylesheet');
    assert.match(first.href, /\/next\/style\.css\?v=/);
    const second = ensureNextStylesheet(dom.window.document);
    assert.equal(second, first);
    assert.equal(dom.window.document.head.querySelectorAll('#nexus-memory-next-stylesheet').length, 1);
    dom.window.close();
});


test('full memory scan processes a two-message chat through the durable job and persists extracted records', async () => {
    const dom = new JSDOM('<!doctype html><body><div id="extensions_settings"></div><div id="chat"></div></body>');
    const bus = eventBus();
    const chat = [
        { id: 'message-a', mes: 'Ari keeps the archive key.', name: 'Ari', is_user: false, send_date: 1 },
        { id: 'message-b', mes: 'The archive opens at dawn.', name: 'Ari', is_user: false, send_date: 2 },
    ];
    const context = {
        chat, characters: [{ avatar: 'ari.png', name: 'Ari' }], groups: [], characterId: 0, groupId: null,
        chatId: 'short-scan-story', extensionSettings: {}, eventSource: bus,
        eventTypes: {
            MESSAGE_RECEIVED: 'MESSAGE_RECEIVED', MESSAGE_SENT: 'MESSAGE_SENT', MESSAGE_EDITED: 'MESSAGE_EDITED',
            MESSAGE_DELETED: 'MESSAGE_DELETED', MESSAGE_SWIPED: 'MESSAGE_SWIPED',
            USER_MESSAGE_RENDERED: 'USER_MESSAGE_RENDERED', CHARACTER_MESSAGE_RENDERED: 'CHARACTER_MESSAGE_RENDERED',
            CHAT_CHANGED: 'CHAT_CHANGED', CHAT_LOADED: 'CHAT_LOADED', CHAT_CREATED: 'CHAT_CREATED',
            CHAT_DELETED: 'CHAT_DELETED', CHARACTER_EDITED: 'CHARACTER_EDITED',
            WORLDINFO_UPDATED: 'WORLDINFO_UPDATED', SETTINGS_UPDATED: 'SETTINGS_UPDATED',
        },
        getCurrentChatId: () => 'short-scan-story',
        getThumbnailUrl: (_type, avatar) => '/thumbnail/' + avatar,
        saveSettingsDebounced() {},
        async generateRaw(args) {
            const payloadText = String(args.prompt).split('\n\n')[1].split('\n\nReturn JSON only')[0];
            const payload = JSON.parse(payloadText);
            const message = payload.messages[0];
            return JSON.stringify({ records: [{
                type: 'fact', title: 'Extracted ' + message.id, content: message.text, confidence: 0.95,
                sourceEvidence: [{ kind: 'direct_statement', messageId: message.id, excerpt: message.text }],
                knowledge: { visibility: 'public', knownBy: [] },
            }] });
        },
        async getTokenCountAsync(value) { return String(value).length; },
        setExtensionPrompt() {},
        async loadWorldInfo() { return null; },
        async saveWorldInfo() {},
    };
    const app = await createNexusMemoryNext({ sillyTavern: { getContext: () => context }, document: dom.window.document, indexedDB });
    const result = await app.panel.actions.fullScan();
    const memory = await app.store.loadDocument('short-scan-story');
    assert.equal(result.added, 2);
    assert.equal(memory.records.length, 2);
    assert.equal(memory.records[0].content, 'Ari keeps the archive key.');
    assert.equal(memory.records[1].content, 'The archive opens at dawn.');
    await app.destroy();
    dom.window.close();
});


test('manual extraction applies only the requested inclusive message range', async () => {
    const dom = new JSDOM('<!doctype html><body><div id="extensions_settings"></div><div id="chat"></div></body>');
    const bus = eventBus();
    const chat = [
        { id:'range-a', mes:'First message.', name:'Ari', is_user:false, send_date:1 },
        { id:'range-b', mes:'Second message selected.', name:'Ari', is_user:false, send_date:2 },
        { id:'range-c', mes:'Third message selected.', name:'Ari', is_user:false, send_date:3 },
        { id:'range-d', mes:'Fourth message.', name:'Ari', is_user:false, send_date:4 },
    ];
    const context = {
        chat, characters:[{avatar:'ari.png',name:'Ari'}], groups:[], characterId:0, groupId:null,
        chatId:'manual-range-story', extensionSettings:{}, eventSource:bus,
        eventTypes:{
            MESSAGE_RECEIVED:'MESSAGE_RECEIVED', MESSAGE_SENT:'MESSAGE_SENT', MESSAGE_EDITED:'MESSAGE_EDITED',
            MESSAGE_DELETED:'MESSAGE_DELETED', MESSAGE_SWIPED:'MESSAGE_SWIPED',
            USER_MESSAGE_RENDERED:'USER_MESSAGE_RENDERED', CHARACTER_MESSAGE_RENDERED:'CHARACTER_MESSAGE_RENDERED',
            CHAT_CHANGED:'CHAT_CHANGED', CHAT_LOADED:'CHAT_LOADED', CHAT_CREATED:'CHAT_CREATED',
            CHAT_DELETED:'CHAT_DELETED', CHARACTER_EDITED:'CHARACTER_EDITED',
            WORLDINFO_UPDATED:'WORLDINFO_UPDATED', SETTINGS_UPDATED:'SETTINGS_UPDATED',
        },
        getCurrentChatId:()=> 'manual-range-story',
        getThumbnailUrl:(_type,avatar)=>'/thumbnail/'+avatar,
        saveSettingsDebounced(){},
        async generateRaw(args) {
            const payloadText=String(args.prompt).split('\n\n')[1].split('\n\nReturn JSON only')[0];
            const payload=JSON.parse(payloadText);
            const message=payload.messages[0];
            return JSON.stringify({records:[{
                type:'fact', title:'Selected '+message.id, content:message.text, confidence:0.9,
                sourceEvidence:[{kind:'direct_statement',messageId:message.id,excerpt:message.text}],
                knowledge:{visibility:'public',knownBy:[]},
            }]});
        },
        async getTokenCountAsync(value){return String(value).length;},
        setExtensionPrompt(){},
        async loadWorldInfo(){return null;},
        async saveWorldInfo(){},
    };
    const app=await createNexusMemoryNext({sillyTavern:{getContext:()=>context},document:dom.window.document,indexedDB});
    const result=await app.panel.actions.manualExtraction({
        engines:['dynamicWiki'],
        selection:{mode:'custom',start:2,end:3},
    });
    const memory=await app.store.loadDocument('manual-range-story');
    assert.match(result.summary,/Dynamic Wiki: 2 messages processed/);
    assert.equal(app.panel.extractionProgressDetail.textContent, '2 / 2 messages processed · 2 records returned · 2 created');
    assert.equal(app.panel.extractionProgressElement.value, 100);
    assert.equal(app.panel.extractionProgressLabel.textContent, 'Operation progress · Manual extraction: completed');
    assert.equal(memory.records.length,2);
    const contents=memory.records.map(record=>record.content).sort();
    assert.deepEqual(contents,['Second message selected.','Third message selected.']);
    await app.destroy();
    dom.window.close();
});


test('Portraits top-level Import selected package persists all 279 NIF records and the selected portrait', async () => {
    const dom = new JSDOM('<!doctype html><body><div id="extensions_settings"></div><div id="chat"></div></body>');
    const bus = eventBus();
    const context = {
        chat: [], characters: [{ avatar: 'ari.png', name: 'Ari' }], groups: [], characterId: 0, groupId: null,
        chatId: 'package-e2e-story', extensionSettings: {}, eventSource: bus,
        eventTypes: {
            MESSAGE_RECEIVED:'MESSAGE_RECEIVED', MESSAGE_SENT:'MESSAGE_SENT', MESSAGE_EDITED:'MESSAGE_EDITED',
            MESSAGE_DELETED:'MESSAGE_DELETED', MESSAGE_SWIPED:'MESSAGE_SWIPED', USER_MESSAGE_RENDERED:'USER_MESSAGE_RENDERED',
            CHARACTER_MESSAGE_RENDERED:'CHARACTER_MESSAGE_RENDERED', CHAT_CHANGED:'CHAT_CHANGED', CHAT_LOADED:'CHAT_LOADED',
            CHAT_CREATED:'CHAT_CREATED', CHAT_DELETED:'CHAT_DELETED', CHARACTER_EDITED:'CHARACTER_EDITED',
            WORLDINFO_UPDATED:'WORLDINFO_UPDATED', SETTINGS_UPDATED:'SETTINGS_UPDATED',
        },
        getCurrentChatId: () => 'package-e2e-story', getThumbnailUrl: (_type, avatar) => '/thumbnail/' + avatar,
        saveSettingsDebounced() {}, async generateRaw() { return '{"records":[]}'; },
        async getTokenCountAsync(value) { return String(value).length; }, setExtensionPrompt() {},
        async loadWorldInfo() { return null; }, async saveWorldInfo() {},
    };
    const recordTypes = ['fact', 'entity', 'event', 'rule', 'state'];
    const records = Array.from({ length: 279 }, (_, index) => {
        const type = recordTypes[index % recordTypes.length];
        const common = {
            id: 'fixture-record-' + index, type, scope: { kind: 'scenario', id: 'fixture-scenario' },
            confidence: 1,
            sourceEvidence: [{ kind: 'scenario_export', excerpt: 'Portable scenario memory entry ' + index,
                metadata: { sourceEntryId: 'entry-' + index, sourceCategory: type } }],
            temporalValidity: {}, lifecycle: { status: 'active', metadata: {} },
            protection: { level: 'none', locked: false, metadata: {} },
            revision: { number: 1, createdAt: '2026-12-17T08:44:40.324Z', updatedAt: '2026-12-17T08:44:40.324Z' },
            metadata: { sourceEntryName: 'Fixture ' + index }, extensions: { scenarioImporter: { sourceEntry: { sourcePath: 'lorebook' } } },
            commitments: [],
        };
        if (type === 'fact') return { ...common, statement: 'Portable fact ' + index, qualifiers: [] };
        if (type === 'entity') return { ...common, name: 'Fixture entity ' + index, entityType: 'character',
            aliases: [], titles: [], pronouns: {}, references: [], classification: {}, description: 'Entity description ' + index, attributes: {} };
        if (type === 'event') return { ...common, title: 'Fixture event ' + index, description: 'Event description ' + index,
            participants: [], causes: [], effects: [] };
        if (type === 'rule') return { ...common, name: 'Fixture rule ' + index, description: 'Rule description ' + index,
            ruleType: 'general', conditions: [], effects: [], appliesToIds: [], exceptions: [] };
        return { ...common, subjectId: 'fixture-entity', stateType: 'status', value: 'Active', description: 'State description ' + index };
    });
    const nif = {
        format: 'nexus-interchange', formatVersion: 1, schemaVersion: 1,
        source: { scenarioName: 'Generic fixture' },
        document: { schemaVersion: 1, records, metadata: { scenarioName: 'Generic fixture' }, extensions: {} },
        checkpoints: [], settings: {}, lorebook: {}, v1: {},
    };
    nif.integrity = { algorithm: 'fnv1a', checksum: computeNifChecksum(nif) };
    nif.checksum = nif.integrity.checksum;
    const nifPath = 'scenario/fixture.nif.json';
    const portraitPath = 'ica/assets/characters/Ari.webp';
    const icaManifest = {
        format: 'nexus-memory-ica-package', formatVersion: 2,
        scenario: { name: 'Generic fixture' },
        files: { nexusMemoryNif: nifPath, characterPortrait: portraitPath },
        assets: [{ id: 'fixture-portrait', path: portraitPath, category: 'character',
            assetType: 'character_avatar', characterName: 'Ari', mimeType: 'image/webp' }],
    };
    const packageManifest = {
        format: 'scenario-importer-package', formatVersion: 2,
        scenario: { name: 'Generic fixture' },
        files: [
            { path: nifPath, kind: 'nexus-memory-v2-nif' },
            { path: 'ica/manifest.json', kind: 'nexus-memory-ica-manifest' },
            { path: portraitPath, kind: 'character_avatar', assetId: 'fixture-portrait' },
        ],
        icaManifest: 'ica/manifest.json',
    };
    const webp = new Uint8Array([0x52,0x49,0x46,0x46,0,0,0,0,0x57,0x45,0x42,0x50]);
    const zip = makeStoredZip([
        { name: nifPath, data: new TextEncoder().encode(JSON.stringify(nif)) },
        { name: portraitPath, data: webp },
        // Match Scenario Importer v2 output order: nested ICA manifest first,
        // then the root package manifest with its files array.
        { name: 'ica/manifest.json', data: new TextEncoder().encode(JSON.stringify(icaManifest)) },
        { name: 'manifest.json', data: new TextEncoder().encode(JSON.stringify(packageManifest)) },
    ]);
    const file = {
        name: 'fixture.zip', type: 'application/zip', size: zip.byteLength,
        async arrayBuffer() { return zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength); },
    };
    const originalClick = dom.window.HTMLInputElement.prototype.click;
    dom.window.HTMLInputElement.prototype.click = function () {
        if (this.type === 'file') {
            Object.defineProperty(this, 'files', { configurable: true, value: [file] });
            this.dispatchEvent(new dom.window.Event('change'));
        }
    };
    const app = await createNexusMemoryNext({ sillyTavern: { getContext: () => context }, document: dom.window.document, indexedDB });
    try {
        const importAction = [...app.panel.root.querySelectorAll('button')].find(button => button.textContent === 'Import package / backup');
        assert.ok(importAction);
        importAction.click();
        for (let attempt = 0; attempt < 20 && !app.icaImportPanel.previewElement.querySelector('.nm-next-ica-import-selected-package'); attempt += 1) {
            await new Promise(resolve => setImmediate(resolve));
        }
        const commit = app.icaImportPanel.previewElement.querySelector('.nm-next-ica-import-selected-package');
        assert.ok(commit, 'top-level package commit action should appear in the preview header; ICA status=' + app.icaImportPanel.statusElement.textContent + '; panel status=' + app.panel.statusElement?.textContent);
        assert.match(app.icaImportPanel.previewElement.textContent, /Records in file: 279/);
        commit.click();
        for (let attempt = 0; attempt < 40 && !app.icaImportPanel.statusElement.textContent.includes('Imported 279 memory records'); attempt += 1) {
            await new Promise(resolve => setImmediate(resolve));
        }
        const savedMemory = await app.store.loadDocument('package-e2e-story');
        const savedAssets = await app.store.listAssets('package-e2e-story');
        assert.equal(savedMemory.records.length, 279);
        assert.deepEqual([...new Set(savedMemory.records.map(record => record.type))].sort(),
            ['entity', 'event', 'fact', 'rule', 'state'], 'all five Scenario Importer record types must survive conversion');
        assert.equal(savedMemory.records.filter(record => record.lifecycle === 'active').length, 279);
        assert.equal(savedAssets.length, 1);
        assert.equal(savedAssets[0].characterName, 'Ari');
        assert.match(app.icaImportPanel.statusElement.textContent, /Imported 279 memory records and 1 character portraits/);
        assert.match(app.dashboard.healthElement.textContent, /279 records · 279 active/);
        // Verify the committed document from a fresh store instance, not only
        // through the in-memory importer/store objects used for the preview.
        const reloadedStore = new IndexedDbMemoryStore({ indexedDB });
        const reloaded = await reloadedStore.loadDocument('package-e2e-story');
        assert.equal(reloaded.records.length, 279);
        assert.deepEqual([...new Set(reloaded.records.map(record => record.type))].sort(),
            ['entity', 'event', 'fact', 'rule', 'state']);
        assert.equal(reloaded.records.filter(record => record.lifecycle === 'active').length, 279);
    } finally {
        await app.destroy();
        dom.window.HTMLInputElement.prototype.click = originalClick;
        dom.window.close();
    }
});
