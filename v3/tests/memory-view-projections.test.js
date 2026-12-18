import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryDocument, createMemoryRecord } from '../src/domain/memory-document.js';
import { MEMORY_VIEW_NAMES, MemoryViewProjectionCache, projectMemoryViews } from '../src/application/views/memory-view-projections.js';

test('all six projections are story-scoped and classify their canonical record types', () => {
    const doc = createMemoryDocument({ kind: 'chat', id: 'story-a' });
    const add = (id, type, extra = {}) => doc.records.push(createMemoryRecord({
        id, type, title: id, content: id, sourceEvidence: [{ kind: 'direct_statement', messageId: 'm1' }],
        ...extra,
    }, doc.scope));
    add('recap', 'recap');
    add('chapter', 'chapter');
    add('fact', 'fact');
    add('state', 'state');
    add('secret', 'knowledge_claim', { extensions: { secret: true } });
    add('pinned', 'fact', { protection: { pinned: true } });
    const views = projectMemoryViews(doc, 'story-a');
    assert.deepEqual(Object.keys(views), [...MEMORY_VIEW_NAMES]);
    assert.deepEqual(views.rolling_recaps.entries.map(item => item.id).sort(), ['fact','pinned','recap','secret','state'].sort());
    assert.deepEqual(views.chapter_archives.entries.map(item => item.id), ['recap','chapter']);
    assert.deepEqual(views.dynamic_wiki.entries.map(item => item.id).sort(), ['fact','pinned'].sort());
    assert.deepEqual(views.character_states.entries.map(item => item.id).sort(), ['secret','state'].sort());
    assert.deepEqual(views.secrets.entries.map(item => item.id), ['secret']);
    assert.deepEqual(views.pinned_canon.entries.map(item => item.id), ['pinned']);
});

test('projection engine returns no entries when requested scope does not match document scope', () => {
    const doc = createMemoryDocument({ kind: 'chat', id: 'story-a' });
    const views = projectMemoryViews(doc, 'story-b');
    for (const name of MEMORY_VIEW_NAMES) {
        assert.equal(views[name].entries.length, 0);
        assert.ok(views[name].warning);
    }
});


test('projection cache reuses unchanged views and invalidates views when evidence changes', () => {
    const doc = createMemoryDocument({ kind: 'chat', id: 'story-cache' });
    doc.records.push(createMemoryRecord({
        id: 'fact-cache', type: 'fact', title: 'The archive is sealed', content: 'The archive is sealed.',
        sourceEvidence: [{ kind: 'direct_statement', messageId: 'm1' }],
    }, doc.scope));
    const cache = new MemoryViewProjectionCache();
    const first = cache.getViews(doc, 'story-cache');
    const second = cache.getViews(doc, 'story-cache');
    assert.equal(second.dynamic_wiki, first.dynamic_wiki, 'unchanged dynamic wiki projection should be reused');
    assert.equal(second.chapter_archives, first.chapter_archives, 'unaffected chapter projection should be reused');
    doc.records[0].sourceEvidence = [{ kind: 'observed_event', messageId: 'm2' }];
    const third = cache.getViews(doc, 'story-cache');
    assert.notEqual(third.dynamic_wiki, first.dynamic_wiki, 'evidence changes must invalidate dependent projections');
    assert.notEqual(third.secrets, first.secrets, 'fact evidence changes must invalidate the secrets projection');
    assert.equal(third.chapter_archives, first.chapter_archives, 'unaffected projections should retain their cache');
    assert.equal(third.dynamic_wiki.entries[0].sourceEvidence[0].messageId, 'm2');
    assert.equal(cache.getStatus('story-cache').recordCount, 1);
});

test('projection cache excludes unsupported evidence-free records unless explicitly protected', () => {
    const doc = createMemoryDocument({ kind: 'chat', id: 'story-evidence' });
    const unsupported = createMemoryRecord({
        id: 'unsupported', type: 'fact', title: 'Unsubstantiated', content: 'No evidence.',
        sourceEvidence: [{ kind: 'direct_statement', messageId: 'm1' }],
    }, doc.scope);
    unsupported.sourceEvidence = [];
    doc.records.push(unsupported);
    const manual = createMemoryRecord({
        id: 'manual', type: 'fact', title: 'Manual canon', content: 'User-protected.',
        sourceEvidence: [{ kind: 'direct_statement', messageId: 'm2' }],
        protection: { manual: true, pinned: true },
    }, doc.scope);
    manual.sourceEvidence = [];
    doc.records.push(manual);
    const views = projectMemoryViews(doc, 'story-evidence');
    assert.deepEqual(views.dynamic_wiki.entries.map(record => record.id), ['manual']);
    assert.deepEqual(views.pinned_canon.entries.map(record => record.id), ['manual']);
});


test('projection cache invalidates order-sensitive views when records are reordered', () => {
    const doc = createMemoryDocument({ kind: 'chat', id: 'story-order' });
    for (const id of ['first', 'second']) {
        doc.records.push(createMemoryRecord({
            id, type: 'fact', title: id, content: id,
            sourceEvidence: [{ kind: 'direct_statement', messageId: 'm-' + id }],
        }, doc.scope));
    }
    const cache = new MemoryViewProjectionCache();
    const first = cache.getViews(doc, 'story-order');
    doc.records.reverse();
    const second = cache.getViews(doc, 'story-order');
    assert.notEqual(second.dynamic_wiki, first.dynamic_wiki);
    assert.deepEqual(second.dynamic_wiki.entries.map(record => record.id), ['second', 'first']);
});
