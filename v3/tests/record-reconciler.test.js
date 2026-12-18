import test from 'node:test';
import assert from 'node:assert/strict';
import { RecordReconciler } from '../src/application/reconciliation/record-reconciler.js';
import { createMemoryDocument, createMemoryRecord } from '../src/domain/memory-document.js';

const scope = { kind: 'chat', id: 'story-a' };
function makeRecord(id, type, content, options = {}) {
    return createMemoryRecord({
        id,
        type,
        title: options.title || id,
        content,
        confidence: options.confidence ?? 0.8,
        sourceEvidence: options.sourceEvidence || [{ kind: 'direct_statement', messageId: options.messageId || 'm1' }],
        knowledge: options.knowledge || { visibility: 'public', knownBy: [] },
        metadata: options.metadata || {},
        temporalValidity: options.temporalValidity || {},
        protection: options.protection || {},
    }, scope, { now: () => 100 });
}
function makeDocument(records = []) {
    const document = createMemoryDocument(scope, { now: () => 1 });
    document.records = records;
    return document;
}

test('exact duplicates merge evidence without creating duplicate records', () => {
    const existing = makeRecord('fact-1', 'fact', 'The eastern gate is sealed.', {
        title: 'Eastern gate status',
        sourceEvidence: [{ kind: 'direct_statement', messageId: 'm1' }],
    });
    const incoming = makeRecord('fact-2', 'fact', 'The eastern gate is sealed.', {
        title: 'Eastern gate status',
        sourceEvidence: [{ kind: 'observed_event', messageId: 'm2' }],
    });
    const reconciler = new RecordReconciler({ now: () => 200 });
    const first = reconciler.reconcile(makeDocument([existing]), [incoming]);
    assert.equal(first.document.records.length, 1);
    assert.equal(first.stats.merged, 1);
    assert.equal(first.document.records[0].sourceEvidence.length, 2);
    const revision = first.document.records[0].revision;
    const second = reconciler.reconcile(first.document, [incoming]);
    assert.equal(second.stats.unchanged, 1);
    assert.equal(second.document.records[0].revision, revision);
    assert.equal(second.document.metadata.conflicts?.length || 0, 0);
});

test('conflicting claims are queued for review instead of silently overwriting canon', () => {
    const existing = makeRecord('fact-1', 'fact', 'The eastern gate is open.', {
        metadata: { claimKey: 'gate.status' },
    });
    const incoming = makeRecord('fact-2', 'fact', 'The eastern gate is sealed.', {
        metadata: { claimKey: 'gate.status' },
    });
    const result = new RecordReconciler().reconcile(makeDocument([existing]), [incoming]);
    assert.equal(result.document.records.length, 1);
    assert.equal(result.stats.conflicts, 1);
    assert.equal(result.conflicts[0].reason, 'claim-value-conflict');
    assert.equal(result.document.records[0].content, 'The eastern gate is open.');
});

test('repeated conflict does not create duplicate conflict entries', () => {
    const existing = makeRecord('fact-1', 'fact', 'Open', { metadata: { claimKey: 'gate.status' } });
    const incoming = makeRecord('fact-2', 'fact', 'Sealed', { metadata: { claimKey: 'gate.status' } });
    const reconciler = new RecordReconciler();
    const first = reconciler.reconcile(makeDocument([existing]), [incoming]);
    const second = reconciler.reconcile(first.document, [incoming]);
    assert.equal(first.document.metadata.conflicts.length, 1);
    assert.equal(second.document.metadata.conflicts.length, 1);
    assert.equal(second.stats.unchanged, 1);
});

test('pinned canon cannot be overwritten even when conflict auto-resolution is enabled', () => {
    const existing = makeRecord('fact-1', 'fact', 'Open', {
        metadata: { claimKey: 'gate.status' },
        protection: { pinned: true },
    });
    const incoming = makeRecord('fact-2', 'fact', 'Sealed', { metadata: { claimKey: 'gate.status' } });
    const result = new RecordReconciler().reconcile(makeDocument([existing]), [incoming], {
        reconciliation: { requireConfirmationForConflicts: false, protectPinnedCanon: true },
    });
    assert.equal(result.document.records.length, 1);
    assert.equal(result.document.records[0].lifecycle, 'active');
    assert.equal(result.document.records[0].content, 'Open');
});

test('first-name and full-name aliases reconcile automatically independent of fuzzy auto-merge settings', () => {
    const existing = makeRecord('entity-1', 'entity', { kind: 'person' }, {
        title: 'Ari',
        metadata: { aliases: ['Ari Voss'] },
    });
    const incoming = makeRecord('entity-2', 'entity', { kind: 'person' }, {
        title: 'Ari Voss',
        sourceEvidence: [{ kind: 'observed_event', messageId: 'm2' }],
    });
    const reconciler = new RecordReconciler();
    const disabled = reconciler.reconcile(makeDocument([existing]), [incoming]);
    assert.equal(disabled.document.records.length, 1);
    assert.equal(disabled.stats.merged, 1);
    const enabled = reconciler.reconcile(makeDocument([existing]), [incoming], {
        reconciliation: { autoMergeEntities: true, duplicateThreshold: 0.5 },
    });
    assert.equal(enabled.document.records.length, 1);
    assert.equal(enabled.stats.merged, 1);
});

test('records with different character-knowledge boundaries are never deduplicated', () => {
    const existing = makeRecord('fact-1', 'fact', 'Secret route', {
        title: 'Secret route',
        knowledge: { visibility: 'character-specific', knownBy: ['ari'] },
    });
    const incoming = makeRecord('fact-2', 'fact', 'Secret route', {
        title: 'Secret route',
        knowledge: { visibility: 'character-specific', knownBy: ['mira'] },
    });
    const result = new RecordReconciler().reconcile(makeDocument([existing]), [incoming]);
    assert.equal(result.document.records.length, 2);
    assert.equal(result.stats.created, 1);
});

test('cross-story candidates are rejected and disabled reconciliation returns pending candidates', () => {
    const existing = makeRecord('fact-1', 'fact', 'Local');
    const foreign = createMemoryRecord({ id: 'foreign', type: 'fact', content: 'Foreign' }, { kind: 'chat', id: 'story-b' });
    const reconciler = new RecordReconciler();
    const rejected = reconciler.reconcile(makeDocument([existing]), [foreign]);
    assert.equal(rejected.stats.rejected, 1);
    const disabled = reconciler.reconcile(makeDocument([existing]), [foreign], { reconciliation: { automatic: false } });
    assert.equal(disabled.pending.length, 1);
});


test('non-overlapping temporal claims coexist without a false contradiction', () => {
    const existing = makeRecord('state-1', 'state', 'The gate is open.', {
        metadata: { claimKey: 'gate.status' },
        temporalValidity: { validFrom: '2020-01-01T00:00:00.000Z', validTo: '2021-01-01T00:00:00.000Z' },
    });
    const incoming = makeRecord('state-2', 'state', 'The gate is sealed.', {
        metadata: { claimKey: 'gate.status' },
        temporalValidity: { validFrom: '2022-01-01T00:00:00.000Z' },
    });
    const result = new RecordReconciler().reconcile(makeDocument([existing]), [incoming]);
    assert.equal(result.document.records.length, 2);
    assert.equal(result.stats.conflicts, 0);
    assert.equal(result.stats.created, 1);
});

test('optional temporal policy closes a prior open interval when a later state is evidenced', () => {
    const existing = makeRecord('state-1', 'state', 'The gate is open.', {
        metadata: { claimKey: 'gate.status' },
        temporalValidity: { validFrom: '2020-01-01T00:00:00.000Z' },
    });
    const incoming = makeRecord('state-2', 'state', 'The gate is sealed.', {
        metadata: { claimKey: 'gate.status' },
        temporalValidity: { validFrom: '2022-01-01T00:00:00.000Z' },
    });
    const result = new RecordReconciler().reconcile(makeDocument([existing]), [incoming], {
        reconciliation: { autoClosePriorIntervals: true },
    });
    assert.equal(result.document.records.length, 2);
    assert.equal(result.document.records[0].temporalValidity.validTo, '2022-01-01T00:00:00.000Z');
    assert.equal(result.stats.conflicts, 0);
});

test('temporal policy never closes manually protected or pinned canon', () => {
    const existing = makeRecord('state-1', 'state', 'The gate is open.', {
        metadata: { claimKey: 'gate.status' },
        temporalValidity: { validFrom: '2020-01-01T00:00:00.000Z' },
        protection: { pinned: true },
    });
    const incoming = makeRecord('state-2', 'state', 'The gate is sealed.', {
        metadata: { claimKey: 'gate.status' },
        temporalValidity: { validFrom: '2022-01-01T00:00:00.000Z' },
    });
    const result = new RecordReconciler().reconcile(makeDocument([existing]), [incoming], {
        reconciliation: { autoClosePriorIntervals: true },
    });
    assert.equal(result.document.records.length, 1);
    assert.equal(result.stats.conflicts, 1);
    assert.equal(result.document.records[0].temporalValidity.validTo, undefined);
});

test('invalid temporal intervals are rejected before reconciliation', () => {
    const incoming = makeRecord('state-2', 'state', 'The gate is sealed.', {
        temporalValidity: { validFrom: '2023-01-01T00:00:00.000Z', validTo: '2022-01-01T00:00:00.000Z' },
    });
    const result = new RecordReconciler().reconcile(makeDocument(), [incoming]);
    assert.equal(result.stats.rejected, 1);
    assert.equal(result.document.records.length, 0);
});


test('short-name observations reconcile into one unambiguous full-name entity', () => {
    const existing = makeRecord('entity-full', 'entity', { kind: 'person' }, {
        title: 'Celeste Rothwell',
        sourceEvidence: [{ kind: 'direct_statement', messageId: 'import-1' }],
    });
    const incoming = makeRecord('entity-short', 'entity', { kind: 'person' }, {
        title: 'Celeste',
        sourceEvidence: [{ kind: 'observed_event', messageId: 'chat-2' }],
    });
    const result = new RecordReconciler({ now: () => 300 }).reconcile(makeDocument([existing]), [incoming]);
    assert.equal(result.document.records.length, 1);
    assert.equal(result.document.records[0].title, 'Celeste Rothwell');
    assert.ok(result.document.records[0].metadata.aliases.includes('Celeste'));
    assert.equal(result.document.records[0].sourceEvidence.length, 2);
    assert.equal(result.stats.merged, 1);
    assert.equal(result.stats.conflicts, 0);
});

test('full-name imports reconcile into an existing short-name entity and promote canonical title', () => {
    const existing = makeRecord('entity-short', 'entity', { kind: 'person' }, { title: 'Julian' });
    const incoming = makeRecord('entity-full', 'entity', { kind: 'person' }, { title: 'Julian Cross' });
    const result = new RecordReconciler().reconcile(makeDocument([existing]), [incoming]);
    assert.equal(result.document.records.length, 1);
    assert.equal(result.document.records[0].title, 'Julian Cross');
    assert.ok(result.document.records[0].metadata.aliases.includes('Julian'));
});

test('ambiguous short-name identity creates a review conflict without merging or duplicating', () => {
    const first = makeRecord('entity-a', 'entity', { kind: 'person' }, { title: 'Celeste Rothwell' });
    const second = makeRecord('entity-b', 'entity', { kind: 'person' }, { title: 'Celeste Voss' });
    const incoming = makeRecord('entity-observed', 'entity', { kind: 'person' }, { title: 'Celeste' });
    const result = new RecordReconciler().reconcile(makeDocument([first, second]), [incoming]);
    assert.equal(result.document.records.length, 2);
    assert.equal(result.stats.conflicts, 1);
    assert.equal(result.conflicts[0].reason, 'ambiguous-entity-identity');
    assert.deepEqual(result.conflicts[0].possibleEntityIds.sort(), ['entity-a', 'entity-b']);
    assert.equal(result.conflicts[0].candidateEntity.id, 'entity-observed');
});
