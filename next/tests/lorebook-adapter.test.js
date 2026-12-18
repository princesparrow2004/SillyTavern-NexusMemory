import test from 'node:test';
import assert from 'node:assert/strict';
import { createSillyTavernLorebookAdapter } from '../src/platform/sillytavern/lorebook-adapter.js';

function fixture({ bookName = 'chat-book', configuredName = '' } = {}) {
    const books = new Map([[bookName, { entries: {
        0: { uid: 0, key: ['Existing'], comment: 'Existing', content: 'Existing text', extensions: {} },
    } }]]);
    const saved = [];
    let chatSaves = 0;
    const context = {
        chatId: 'story-a',
        chatMetadata: { world_info: bookName },
        async loadWorldInfo(name) { return books.get(name) || null; },
        async saveWorldInfo(name, data, immediately) {
            saved.push({ name, immediately });
            books.set(name, structuredClone(data));
        },
        async saveChat() { chatSaves += 1; },
    };
    const adapter = createSillyTavernLorebookAdapter({
        sillyTavern: { getContext: () => context },
        getSettings: () => ({ lorebook: { worldName: configuredName } }),
    });
    return { adapter, books, saved, getChatSaves: () => chatSaves };
}

test('reads only the active chat-bound lorebook and exposes normalized entries', async () => {
    const h = fixture();
    const entries = await h.adapter.listEntries();
    assert.equal(entries.length, 1);
    assert.deepEqual(entries[0].key, ['Existing']);
    assert.equal(h.adapter.getBookName(), 'chat-book');
    assert.equal(h.adapter.getActiveScopeId(), 'story-a');
});

test('upserts stable managed entries while preserving unrelated world info', async () => {
    const h = fixture();
    const result = await h.adapter.upsertEntry({
        comment: 'Nexus Memory: Gate',
        key: ['Gate', 'Northern Gate'],
        content: 'The northern gate is sealed.',
        extensions: { nexusMemoryNext: { recordId: 'record-1', managed: true } },
    });
    const savedBook = h.books.get('chat-book');
    assert.equal(Object.keys(savedBook.entries).length, 2);
    assert.equal(savedBook.entries[0].comment, 'Existing');
    assert.equal(result.uid, 1);
    assert.deepEqual(result.key, ['Gate', 'Northern Gate']);
    assert.deepEqual(h.saved, [{ name: 'chat-book', immediately: true }]);
    assert.equal(h.getChatSaves(), 0);
});

test('updates the same managed entry instead of creating duplicates', async () => {
    const h = fixture();
    await h.adapter.upsertEntry({
        comment: 'Nexus Memory: Gate',
        key: ['Gate'],
        content: 'Old',
        extensions: { nexusMemoryNext: { recordId: 'record-1' } },
    });
    await h.adapter.upsertEntry({
        comment: 'Nexus Memory: Gate',
        key: ['Gate'],
        content: 'New',
        extensions: { nexusMemoryNext: { recordId: 'record-1' } },
    });
    const entries = Object.values(h.books.get('chat-book').entries)
        .filter(entry => entry.extensions?.nexusMemoryNext?.recordId === 'record-1');
    assert.equal(entries.length, 1);
    assert.equal(entries[0].content, 'New');
});

test('supports a configured destination but never creates an unbound lorebook silently', async () => {
    const h = fixture({ bookName: 'chat-book', configuredName: 'missing-book' });
    await assert.rejects(h.adapter.listEntries(), /could not be loaded/);
});


test('deletes only the requested managed Lorebook entry and preserves unrelated entries', async () => {
    const h = fixture();
    await h.adapter.upsertEntry({
        comment: 'Managed gate',
        key: ['Gate'],
        content: 'The gate is sealed.',
        extensions: { nexusMemoryNext: { recordId: 'record-delete', managed: true } },
    });
    assert.equal(await h.adapter.deleteEntryByRecordId('record-delete'), true);
    assert.equal(await h.adapter.deleteEntryByRecordId('record-delete'), false);
    const entries = Object.values(h.books.get('chat-book').entries);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].comment, 'Existing');
    assert.equal(h.getChatSaves(), 0);
});
