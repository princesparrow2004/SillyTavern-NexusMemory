import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryContextInjector } from '../src/application/retrieval/context-injector.js';

function makeHarness() {
    const chat = [{ id: 'm1', text: 'Ari entered the archive.' }];
    const contextCalls = [];
    const retrievalCalls = [];
    let characterId = 'ari';
    let scopeId = 'story-a';
    let settings = {
        general: { enabled: true },
        retrieval: { enabled: true, maxTokens: 500, position: 2, depth: 5, scan: false, recentMessageWindow: 5 },
    };
    const platform = {
        getActiveScope: () => ({ kind: 'chat', id: scopeId }),
        getActiveCharacterId: () => characterId,
        getTranscriptSnapshot: () => ({ messages: chat }),
    };
    const store = {
        async loadDocument(id) { return { scope: { kind: 'chat', id }, records: [] }; },
    };
    const retriever = {
        async retrieve(args) {
            retrievalCalls.push(args);
            return {
                records: [{
                    record: {
                        id: 'record-' + characterId,
                        type: 'fact',
                        title: 'Permitted memory',
                        content: 'A permitted fact.',
                        confidence: 0.9,
                        sourceEvidence: [{ messageId: 'm1' }],
                    },
                }],
                tokens: 12,
            };
        },
    };
    const injector = new MemoryContextInjector({
        platform,
        store,
        retriever,
        getSettings: () => settings,
        getContext: () => ({
            setExtensionPrompt(...args) { contextCalls.push(args); },
        }),
    });
    return {
        injector, chat, contextCalls, retrievalCalls,
        setCharacter: value => { characterId = value; },
        setScope: value => { scopeId = value; },
        setSettings: value => { settings = value; },
    };
}

test('injects retrieval output through the extension prompt API without changing chat messages', async () => {
    const h = makeHarness();
    const before = structuredClone(h.chat);
    const result = await h.injector.refresh();
    assert.equal(result.tokens, 12);
    assert.equal(h.retrievalCalls[0].characterId, 'ari');
    assert.equal(h.retrievalCalls[0].scopeId, 'story-a');
    assert.equal(h.contextCalls.length, 1);
    assert.equal(h.contextCalls[0][0], 'nexus-memory-next');
    assert.match(h.contextCalls[0][1], /NEXUS MEMORY CONTEXT/);
    assert.equal(h.contextCalls[0][2], 2);
    assert.equal(h.contextCalls[0][3], 5);
    assert.equal(h.chat[0].text, before[0].text);
});

test('switching the responding character refreshes character-specific retrieval', async () => {
    const h = makeHarness();
    await h.injector.refresh();
    h.setCharacter('mira');
    await h.injector.refresh();
    assert.equal(h.retrievalCalls[1].characterId, 'mira');
    assert.match(h.contextCalls[1][1], /Permitted memory/);
});

test('disabled retrieval clears only the extension prompt', async () => {
    const h = makeHarness();
    await h.injector.refresh();
    h.setSettings({
        general: { enabled: true },
        retrieval: { enabled: false, position: 2, depth: 5, scan: false },
    });
    const result = await h.injector.refresh();
    assert.equal(result.skipped, 'disabled');
    assert.equal(h.contextCalls.at(-1)[1], '');
    assert.equal(h.chat.length, 1);
});

test('missing document clears stale memory prompt and chat changes use the new scope', async () => {
    const h = makeHarness();
    await h.injector.refresh();
    h.setScope('story-b');
    h.injector.store.loadDocument = async () => null;
    const result = await h.injector.refresh();
    assert.equal(result.scopeId, 'story-b');
    assert.equal(h.contextCalls.at(-1)[1], '');
});

test('unavailable prompt API fails explicitly instead of mutating the transcript', async () => {
    const h = makeHarness();
    const injector = new MemoryContextInjector({
        platform: h.injector.platform,
        store: h.injector.store,
        retriever: h.injector.retriever,
        getSettings: () => ({ general: { enabled: true }, retrieval: { enabled: true } }),
        getContext: () => ({}),
    });
    await assert.rejects(injector.refresh(), /extension prompt API is unavailable/);
    assert.equal(h.chat[0].text, 'Ari entered the archive.');
});
