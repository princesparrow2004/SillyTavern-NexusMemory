import test from 'node:test';
import assert from 'node:assert/strict';
import { ReadOnlySillyTavernAdapter } from '../src/platform/sillytavern/read-only-adapter.js';

test('scope is explicit and never falls back to a default story', () => {
    const adapter = new ReadOnlySillyTavernAdapter({
        getChatId: () => '',
        getMessages: () => [{ mes: 'ignored' }],
    });
    assert.equal(adapter.getActiveScope(), null);
    assert.deepEqual(adapter.getTranscriptSnapshot().messages, []);
});

test('snapshot is detached, normalized and deeply immutable', () => {
    const source = [{ name: 'Ari', mes: 'The gate is open.', is_user: false, send_date: 123 }];
    const adapter = new ReadOnlySillyTavernAdapter({
        getChatId: () => 'story-42',
        getMessages: () => source,
        now: () => 456,
    });
    const snapshot = adapter.getTranscriptSnapshot();
    assert.equal(snapshot.scope.id, 'story-42');
    assert.equal(snapshot.messages[0].text, 'The gate is open.');
    assert.equal(snapshot.messages[0].name, 'Ari');
    assert.equal(snapshot.messages[0].timestamp, 123);
    assert.ok(Object.isFrozen(snapshot));
    assert.ok(Object.isFrozen(snapshot.messages));
    assert.ok(Object.isFrozen(snapshot.messages[0]));
    source[0].mes = 'mutated later';
    assert.equal(snapshot.messages[0].text, 'The gate is open.');
});

test('message revision changes when message text changes', () => {
    let text = 'First';
    const adapter = new ReadOnlySillyTavernAdapter({
        getChatId: () => 'story-42',
        getMessages: () => [{ id: 'm1', mes: text }],
    });
    const first = adapter.getTranscriptSnapshot().messages[0].revision;
    text = 'Second';
    const second = adapter.getTranscriptSnapshot().messages[0].revision;
    assert.notEqual(first, second);
});

test('event subscription is removable and payload is detached', () => {
    const handlers = new Map();
    const source = {
        on: (name, handler) => handlers.set(name, handler),
        off: name => handlers.delete(name),
    };
    const payload = { index: 2, message: { name: 'Ari', mes: 'private transcript text' } };
    payload.circular = payload;
    const adapter = new ReadOnlySillyTavernAdapter({
        getChatId: () => 'story-42',
        getMessages: () => [],
        eventSource: source,
        eventTypes: { messageReceived: 'MESSAGE_RECEIVED' },
        eventKeys: ['messageReceived'],
        now: () => 99,
    });
    const events = [];
    adapter.subscribe(event => events.push(event));
    adapter.start();
    handlers.get('MESSAGE_RECEIVED')(payload);
    payload.index = 99;
    assert.equal(events[0].payload.index, 2);
    assert.equal(events[0].payload.message.name, 'Ari');
    assert.equal('mes' in events[0].payload.message, false);
    assert.equal('circular' in events[0].payload, false);
    assert.equal(events[0].scope.id, 'story-42');
    adapter.stop();
    assert.equal(handlers.size, 0);
});

test('character roster exposes only a detached minimal projection', () => {
    const source = [{ name: 'Ari', avatar: 'ari.png', secret: 'do not expose' }];
    const adapter = new ReadOnlySillyTavernAdapter({
        getChatId: () => 'story-42',
        getMessages: () => [],
        getCharacters: () => source,
    });
    const roster = adapter.getCharacterRoster();
    assert.deepEqual(roster, [{ id: 'ari.png', name: 'Ari', avatar: 'ari.png', avatarId: 'ari.png', nativeAvatarUrl: '' }]);
    assert.equal('secret' in roster[0], false);
});

test('timestamp-backed message identity stays stable across edits while revision changes', () => {
    let text = 'First wording';
    const adapter = new ReadOnlySillyTavernAdapter({
        getChatId: () => 'story-42',
        getMessages: () => [{ name: 'Ari', mes: text, send_date: '2026-12-17T10:00:00Z' }],
    });
    const first = adapter.getTranscriptSnapshot().messages[0];
    text = 'Edited wording';
    const second = adapter.getTranscriptSnapshot().messages[0];
    assert.equal(first.id, second.id);
    assert.equal(first.identityQuality, 'timestamp');
    assert.notEqual(first.revision, second.revision);
});


test('exposes only the active character identity supplied by the platform adapter', () => {
    const adapter = new ReadOnlySillyTavernAdapter({
        getChatId: () => 'chat-a',
        getMessages: () => [],
        getActiveCharacterId: () => 'character-17',
    });
    assert.equal(adapter.getActiveCharacterId(), 'character-17');
    const empty = new ReadOnlySillyTavernAdapter({
        getChatId: () => 'chat-a',
        getMessages: () => [],
        getActiveCharacterId: () => null,
    });
    assert.equal(empty.getActiveCharacterId(), null);
});


test('active character accessor safely returns null when the platform has no active character', () => {
    const adapter = new ReadOnlySillyTavernAdapter({
        getChatId: () => 'chat-a',
        getMessages: () => [],
    });
    assert.equal(adapter.getActiveCharacterId(), null);
});
