import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryDocument, createMemoryRecord } from '../src/domain/memory-document.js';
import { LorebookSyncService } from '../src/compatibility/lorebook/lorebook-sync-service.js';

function makeDocument() {
    const document = createMemoryDocument({ kind: 'chat', id: 'story-a' });
    document.records.push(createMemoryRecord({
        id: 'fact-1', type: 'fact', title: 'The gate is sealed',
        content: 'The northern gate is sealed.',
        confidence: 0.9,
        knowledge: { visibility: 'public' },
        sourceEvidence: [{ kind: 'observed_event', messageId: 'm1' }],
    }, document.scope));
    return document;
}

test('preview describes creates without writing and apply requires confirmation', async () => {
    const writes = [];
    const service = new LorebookSyncService({
        adapter: { listEntries: async () => [], upsertEntry: async entry => writes.push(entry), getActiveScopeId: () => 'story-a' },
        getSettings: () => ({ lorebook: { enabled: true, syncDirection: 'memory-to-lorebook', requirePreview: true, overwriteExisting: true, syncCategories: ['facts'] } }),
    });
    const preview = await service.preview(makeDocument());
    assert.equal(preview.actions.length, 1);
    assert.equal(writes.length, 0);
    await assert.rejects(service.apply(preview), /confirmation/);
    const result = await service.apply(preview, { confirmed: true });
    assert.equal(result.written, 1);
    assert.equal(writes[0].extensions.nexusMemoryNext.recordId, 'fact-1');
});

test('refuses writes if the active chat changes after preview', async () => {
    let active = 'story-a';
    const service = new LorebookSyncService({
        adapter: { listEntries: async () => [], upsertEntry: async () => assert.fail('must not write'), getActiveScopeId: () => active },
        getSettings: () => ({ lorebook: { enabled: true, syncCategories: ['facts'], overwriteExisting: true } }),
    });
    const preview = await service.preview(makeDocument());
    active = 'story-b';
    await assert.rejects(service.apply(preview, { confirmed: true }), /Active story changed/);
});

test('does not overwrite existing lorebook entries when configured to protect them', async () => {
    const writes = [];
    const existing = { uid: 3, key: 'old key', comment: 'The gate is sealed', content: 'old', extensions: { nexusMemoryNext: { recordId: 'fact-1' } } };
    const service = new LorebookSyncService({
        adapter: { listEntries: async () => [existing], upsertEntry: async entry => writes.push(entry), getActiveScopeId: () => 'story-a' },
        getSettings: () => ({ lorebook: { enabled: true, syncCategories: ['facts'], overwriteExisting: false } }),
    });
    const preview = await service.preview(makeDocument());
    assert.equal(preview.actions[0].action, 'update');
    const result = await service.apply(preview, { confirmed: true });
    assert.equal(result.results[0].status, 'skipped-existing');
    assert.equal(writes.length, 0);
});

test('rejects a stale or fabricated preview token', async () => {
    const service = new LorebookSyncService({
        adapter: { listEntries: async () => [], upsertEntry: async () => {}, getActiveScopeId: () => 'story-a' },
        getSettings: () => ({ lorebook: { enabled: true, syncCategories: ['facts'] } }),
    });
    await assert.rejects(service.apply({ token: 'fake', scopeId: 'story-a', createdAt: 1 }, { confirmed: true }), /missing or expired/);
});


test('Lorebook-to-memory preview imports enabled entries only after explicit confirmation', async () => {
    const imported = [];
    const service = new LorebookSyncService({
        adapter: {
            listEntries: async () => [
                { uid: 4, key: ['sealed gate'], comment: 'Gate status', content: 'The north gate is sealed.', enabled: true },
                { uid: 5, key: ['disabled'], comment: 'Disabled entry', content: 'Ignore me.', enabled: false },
            ],
            upsertEntry: async () => assert.fail('reverse sync must not write lorebook entries'),
            getActiveScopeId: () => 'story-a',
            getBookName: () => 'Story Book',
        },
        onImport: async document => imported.push(document),
        getSettings: () => ({ lorebook: { enabled: true, syncDirection: 'lorebook-to-memory', syncCategories: ['facts'], overwriteExisting: true } }),
    });
    const preview = await service.preview(makeDocument());
    assert.equal(preview.actions.length, 1);
    assert.equal(preview.actions[0].direction, 'lorebook-to-memory');
    assert.equal(imported.length, 0);
    const result = await service.apply(preview, { confirmed: true });
    assert.equal(result.written, 1);
    assert.equal(imported.length, 1);
    assert.ok(imported[0].records.some(record => record.title === 'Gate status' && record.content === 'The north gate is sealed.'));
});

test('bidirectional preview includes both memory writes and Lorebook imports', async () => {
    const writes = [];
    const imported = [];
    const service = new LorebookSyncService({
        adapter: {
            listEntries: async () => [{ uid: 7, key: ['old note'], comment: 'Old note', content: 'An imported note.', enabled: true }],
            upsertEntry: async entry => writes.push(entry),
            getActiveScopeId: () => 'story-a',
            getBookName: () => 'Story Book',
        },
        onImport: async document => imported.push(document),
        getSettings: () => ({ lorebook: { enabled: true, syncDirection: 'bidirectional', syncCategories: ['facts'], overwriteExisting: true } }),
    });
    const preview = await service.preview(makeDocument());
    assert.ok(preview.actions.some(item => item.direction === 'memory-to-lorebook'));
    assert.ok(preview.actions.some(item => item.direction === 'lorebook-to-memory'));
    const result = await service.apply(preview, { confirmed: true });
    assert.equal(writes.length, 1);
    assert.equal(imported.length, 1);
    assert.equal(result.written, 2);
});


test('rejects applying a preview after the selected lorebook changes', async () => {
    let bookName = 'book-a';
    let writes = 0;
    const service = new LorebookSyncService({
        adapter: {
            listEntries: async () => [],
            upsertEntry: async () => { writes += 1; },
            getActiveScopeId: () => 'story-a',
            getBookName: () => bookName,
        },
        getSettings: () => ({ lorebook: { enabled: true, syncCategories: ['facts'], overwriteExisting: true } }),
    });
    const preview = await service.preview(makeDocument());
    bookName = 'book-b';
    await assert.rejects(service.apply(preview, { confirmed: true }), /selected lorebook changed/);
    assert.equal(writes, 0);
});
