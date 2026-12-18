import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryDocument, createMemoryRecord } from '../src/domain/memory-document.js';
import { MEMORY_VIEW_NAMES, projectMemoryViews } from '../src/application/views/memory-view-projections.js';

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
    add('secret', 'knowledge_claim', { protection: { level: 'secret' } });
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
