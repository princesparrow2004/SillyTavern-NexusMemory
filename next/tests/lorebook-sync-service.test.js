import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryDocument, createMemoryRecord } from '../src/domain/memory-document.js';
import { LorebookSyncService, lorebookSyncInternals } from '../src/compatibility/lorebook/lorebook-sync-service.js';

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


test('bidirectional sync reports simultaneous memory and Lorebook edits as a conflict without overwriting either side', async () => {
    const document = makeDocument();
    const baseHash = lorebookSyncInternals.stableHash({
        title: 'The gate is sealed', content: 'The gate was sealed last week.',
    });
    const writes = [];
    const imported = [];
    const existing = {
        uid: 11, key: ['The gate is sealed'], comment: 'The gate is sealed',
        content: 'The northern gate is now open.',
        enabled: true,
        extensions: { nexusMemoryNext: {
            recordId: 'fact-1', recordType: 'fact', scopeId: 'story-a', managed: true, syncHash: baseHash,
        } },
    };
    const service = new LorebookSyncService({
        adapter: {
            listEntries: async () => [existing],
            upsertEntry: async entry => writes.push(entry),
            getActiveScopeId: () => 'story-a',
        },
        onImport: async value => imported.push(value),
        getSettings: () => ({ lorebook: { enabled: true, syncDirection: 'bidirectional', syncCategories: ['facts'], overwriteExisting: true } }),
    });
    const preview = await service.preview(document);
    assert.equal(preview.conflicts.length, 1);
    assert.equal(preview.conflicts[0].recordId, 'fact-1');
    assert.ok(preview.actions.some(item => item.action === 'conflict'));
    const result = await service.apply(preview, { confirmed: true });
    assert.equal(result.conflicts, 1);
    assert.equal(writes.length, 0);
    assert.equal(imported.length, 0);
});

test('memory-to-Lorebook sync deletes only stale managed entries in the current story scope', async () => {
    const document = makeDocument();
    document.records[0].lifecycle = 'archived';
    const deleted = [];
    const existing = {
        uid: 12, key: ['The gate is sealed'], comment: 'The gate is sealed',
        content: 'The northern gate is sealed.',
        enabled: true,
        extensions: { nexusMemoryNext: {
            recordId: 'fact-1', recordType: 'fact', scopeId: 'story-a', managed: true,
            syncHash: lorebookSyncInternals.stableHash({ title: 'The gate is sealed', content: 'The northern gate is sealed.' }),
        } },
    };
    const foreign = {
        uid: 13, key: ['Foreign'], comment: 'Foreign', content: 'Keep this.',
        extensions: { nexusMemoryNext: { recordId: 'foreign', scopeId: 'story-b', managed: true } },
    };
    const service = new LorebookSyncService({
        adapter: {
            listEntries: async () => [existing, foreign],
            upsertEntry: async () => assert.fail('no upsert expected'),
            deleteEntryByRecordId: async id => { deleted.push(id); return true; },
            getActiveScopeId: () => 'story-a',
        },
        getSettings: () => ({ lorebook: { enabled: true, syncDirection: 'memory-to-lorebook', syncCategories: ['facts'] } }),
    });
    const preview = await service.preview(document);
    assert.equal(preview.deletions, 1);
    assert.ok(preview.actions.some(item => item.action === 'delete' && item.recordId === 'fact-1'));
    const result = await service.apply(preview, { confirmed: true });
    assert.deepEqual(deleted, ['fact-1']);
    assert.equal(result.deleted, 1);
});

test('bidirectional sync protects edited Lorebook entries when their memory record is archived', async () => {
    const document = makeDocument();
    document.records[0].lifecycle = 'archived';
    const existing = {
        uid: 14, key: ['The gate is sealed'], comment: 'The gate is sealed',
        content: 'Someone edited this Lorebook entry.',
        extensions: { nexusMemoryNext: {
            recordId: 'fact-1', scopeId: 'story-a', managed: true,
            syncHash: lorebookSyncInternals.stableHash({ title: 'The gate is sealed', content: 'The northern gate is sealed.' }),
        } },
    };
    let deleted = false;
    const service = new LorebookSyncService({
        adapter: {
            listEntries: async () => [existing],
            upsertEntry: async () => {},
            deleteEntryByRecordId: async () => { deleted = true; return true; },
            getActiveScopeId: () => 'story-a',
        },
        getSettings: () => ({ lorebook: { enabled: true, syncDirection: 'bidirectional', syncCategories: ['facts'] } }),
    });
    const preview = await service.preview(document);
    assert.equal(preview.deletions, 0);
    assert.ok(preview.conflicts.some(item => item.action === 'delete-conflict'));
    const result = await service.apply(preview, { confirmed: true });
    assert.equal(result.conflicts, 1);
    assert.equal(deleted, false);
});


test('bidirectional sync propagates a one-sided memory edit without importing stale Lorebook content', async () => {
    const document = makeDocument();
    const baseHash = lorebookSyncInternals.stableHash({
        title: 'The gate is sealed', content: 'The gate was sealed last week.',
    });
    const writes = [];
    const imported = [];
    const existing = {
        uid: 21, key: ['The gate is sealed'], comment: 'The gate is sealed',
        content: 'The gate was sealed last week.', enabled: true,
        extensions: { nexusMemoryNext: {
            recordId: 'fact-1', scopeId: 'story-a', managed: true, syncHash: baseHash,
        } },
    };
    const service = new LorebookSyncService({
        adapter: {
            listEntries: async () => [existing],
            upsertEntry: async entry => writes.push(entry),
            getActiveScopeId: () => 'story-a',
        },
        onImport: async value => imported.push(value),
        getSettings: () => ({ lorebook: { enabled: true, syncDirection: 'bidirectional', syncCategories: ['facts'] } }),
    });
    const preview = await service.preview(document);
    assert.ok(preview.actions.some(item => item.direction === 'memory-to-lorebook'));
    assert.equal(preview.actions.some(item => item.direction === 'lorebook-to-memory'), false);
    const result = await service.apply(preview, { confirmed: true });
    assert.equal(result.written, 1);
    assert.equal(writes[0].content, 'The northern gate is sealed.');
    assert.equal(imported.length, 0);
});

test('bidirectional sync propagates a one-sided Lorebook edit and advances the shared sync hash', async () => {
    const document = makeDocument();
    const baseHash = lorebookSyncInternals.stableHash({
        title: 'The gate is sealed', content: 'The northern gate is sealed.',
    });
    const writes = [];
    const imported = [];
    const existing = {
        uid: 22, key: ['The gate is sealed'], comment: 'The gate is sealed',
        content: 'The northern gate is now open.', enabled: true,
        extensions: { nexusMemoryNext: {
            recordId: 'fact-1', scopeId: 'story-a', managed: true, syncHash: baseHash,
        } },
    };
    const service = new LorebookSyncService({
        adapter: {
            listEntries: async () => [existing],
            upsertEntry: async entry => writes.push(entry),
            getActiveScopeId: () => 'story-a',
        },
        onImport: async value => imported.push(value),
        getSettings: () => ({ lorebook: { enabled: true, syncDirection: 'bidirectional', syncCategories: ['facts'] } }),
    });
    const preview = await service.preview(document);
    assert.equal(preview.actions.some(item => item.direction === 'memory-to-lorebook'), false);
    assert.ok(preview.actions.some(item => item.direction === 'lorebook-to-memory'));
    const result = await service.apply(preview, { confirmed: true });
    assert.equal(result.written, 1);
    assert.equal(imported[0].records.find(record => record.id === 'fact-1').content, 'The northern gate is now open.');
    assert.equal(writes.length, 1, 'metadata-only upsert records the new shared sync hash');
    assert.equal(writes[0].content, 'The northern gate is now open.');
    assert.equal(writes[0].extensions.nexusMemoryNext.syncHash, lorebookSyncInternals.stableHash({
        title: 'The gate is sealed', content: 'The northern gate is now open.',
    }));
});


test('bidirectional sync protects an edited Lorebook entry when its memory record was deleted', async () => {
    const document = makeDocument();
    document.records = [];
    const baseHash = lorebookSyncInternals.stableHash({
        title: 'The gate is sealed', content: 'The northern gate is sealed.',
    });
    const existing = {
        uid: 31, key: ['The gate is sealed'], comment: 'The gate is sealed',
        content: 'A Lorebook-only edit after the memory record was deleted.',
        extensions: { nexusMemoryNext: {
            recordId: 'fact-1', scopeId: 'story-a', managed: true, syncHash: baseHash,
        } },
    };
    let deleted = false;
    const service = new LorebookSyncService({
        adapter: {
            listEntries: async () => [existing],
            upsertEntry: async () => {},
            deleteEntryByRecordId: async () => { deleted = true; return true; },
            getActiveScopeId: () => 'story-a',
        },
        getSettings: () => ({ lorebook: { enabled: true, syncDirection: 'bidirectional', syncCategories: ['facts'] } }),
    });
    const preview = await service.preview(document);
    assert.equal(preview.deletions, 0);
    assert.ok(preview.conflicts.some(item => item.action === 'delete-conflict'));
    const result = await service.apply(preview, { confirmed: true });
    assert.equal(result.conflicts, 1);
    assert.equal(deleted, false);
});


test('bidirectional sync advances the base hash when both sides independently converge to the same content', async () => {
    const document = makeDocument();
    const baseHash = lorebookSyncInternals.stableHash({
        title: 'The gate is sealed', content: 'The gate was sealed last week.',
    });
    const writes = [];
    const existing = {
        uid: 41, key: ['The gate is sealed'], comment: 'The gate is sealed',
        content: 'The northern gate is sealed.',
        extensions: { nexusMemoryNext: {
            recordId: 'fact-1', scopeId: 'story-a', managed: true, syncHash: baseHash,
        } },
    };
    const service = new LorebookSyncService({
        adapter: {
            listEntries: async () => [existing],
            upsertEntry: async entry => writes.push(entry),
            getActiveScopeId: () => 'story-a',
        },
        getSettings: () => ({ lorebook: { enabled: true, syncDirection: 'bidirectional', syncCategories: ['facts'] } }),
    });
    const preview = await service.preview(document);
    assert.ok(preview.actions.some(item => item.direction === 'memory-to-lorebook' && item.action === 'update'));
    assert.equal(preview.actions.some(item => item.direction === 'lorebook-to-memory'), false);
    const result = await service.apply(preview, { confirmed: true });
    assert.equal(result.written, 1);
    assert.equal(writes[0].extensions.nexusMemoryNext.syncHash, lorebookSyncInternals.stableHash({
        title: 'The gate is sealed', content: 'The northern gate is sealed.',
    }));
});


test('Lorebook conflict and deletion previews respect disabled sync categories', async () => {
    const document = makeDocument();
    document.records[0].lifecycle = 'archived';
    const existing = {
        uid: 51, key: ['The gate is sealed'], comment: 'The gate is sealed',
        content: 'Edited outside the selected sync categories.',
        extensions: { nexusMemoryNext: {
            recordId: 'fact-1', recordType: 'fact', scopeId: 'story-a', managed: true,
            syncHash: lorebookSyncInternals.stableHash({ title: 'The gate is sealed', content: 'The northern gate is sealed.' }),
        } },
    };
    const service = new LorebookSyncService({
        adapter: { listEntries: async () => [existing], upsertEntry: async () => {}, deleteEntryByRecordId: async () => true, getActiveScopeId: () => 'story-a' },
        getSettings: () => ({ lorebook: { enabled: true, syncDirection: 'bidirectional', syncCategories: [] } }),
    });
    const preview = await service.preview(document);
    assert.equal(preview.conflicts.length, 0);
    assert.equal(preview.deletions, 0);
    assert.equal(preview.actions.length, 0);
});
