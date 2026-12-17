import test from 'node:test';
import assert from 'node:assert/strict';
import {
    MemoryTypeRegistry,
    createMemoryDocument,
    createMemoryRecord,
    validateMemoryDocument,
    validateMemoryRecord,
} from '../src/domain/memory-document.js';

test('documents require explicit story scope and never default to global', () => {
    assert.throws(() => createMemoryDocument({ kind: 'chat', id: '' }), /Scope ID is required/);
    assert.throws(() => createMemoryDocument({ kind: 'global', id: 'shared' }), /explicitly shared global scope/);
    const document = createMemoryDocument({ kind: 'global', id: 'shared', shared: true });
    assert.deepEqual(document.scope, { kind: 'global', id: 'shared', shared: true });
});

test('records are normalized and scoped to their containing document', () => {
    const scope = { kind: 'chat', id: 'story-1' };
    const record = createMemoryRecord({
        type: 'fact',
        title: 'The eastern gate is sealed',
        confidence: 1.5,
        sourceEvidence: [{ kind: 'observed_event', messageId: 'm-1' }],
    }, scope, { idFactory: () => 'fact-1', now: () => 123 });
    assert.equal(record.id, 'fact-1');
    assert.equal(record.confidence, 1);
    assert.equal(record.createdAt, 123);
    assert.deepEqual(record.scope, { kind: 'chat', id: 'story-1' });
    assert.equal(validateMemoryRecord(record, scope), true);
});

test('cross-story records are rejected', () => {
    const record = createMemoryRecord({ id: 'f1', type: 'fact' }, { kind: 'chat', id: 'story-a' });
    assert.throws(() => validateMemoryRecord(record, { kind: 'chat', id: 'story-b' }), /scope does not match/);
});

test('documents reject duplicate record IDs and invalid evidence', () => {
    const scope = { kind: 'chat', id: 'story-1' };
    const first = createMemoryRecord({ id: 'same', type: 'fact' }, scope);
    const second = createMemoryRecord({ id: 'same', type: 'event' }, scope);
    const document = createMemoryDocument(scope);
    document.records.push(first, second);
    assert.throws(() => validateMemoryDocument(document), /Duplicate record ID/);
    first.sourceEvidence = [{ kind: 'made-up' }];
    document.records = [first];
    assert.throws(() => validateMemoryDocument(document), /Unsupported evidence kind/);
});

test('custom record types can be registered without changing domain core', () => {
    const registry = new MemoryTypeRegistry();
    registry.register('plugin_note', record => {
        if (typeof record.content !== 'string') throw new TypeError('plugin_note content must be text');
    });
    const scope = { kind: 'chat', id: 'story-1' };
    const record = createMemoryRecord({ id: 'n1', type: 'plugin_note', content: 'A custom note' }, scope, { registry });
    assert.equal(record.type, 'plugin_note');
    assert.equal(validateMemoryRecord(record, scope, registry), true);
});
