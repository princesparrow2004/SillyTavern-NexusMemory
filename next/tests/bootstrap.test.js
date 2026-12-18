import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { indexedDB } from 'fake-indexeddb';
import { createNexusMemoryNext, ensureNextStylesheet } from '../src/bootstrap.js';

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
        extensionSettings: {},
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
    assert.equal(memory.records.length,2);
    const contents=memory.records.map(record=>record.content).sort();
    assert.deepEqual(contents,['Second message selected.','Third message selected.']);
    await app.destroy();
    dom.window.close();
});
