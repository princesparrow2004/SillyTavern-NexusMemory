import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryDocument, createMemoryRecord } from '../src/domain/memory-document.js';
import { createMemoryPackage, importMemoryPackage, previewMemoryPackage } from '../src/application/interchange/memory-package.js';

function fixture(scopeId = 'story-a') {
    const document = createMemoryDocument({ kind: 'chat', id: scopeId }, { now: () => 100 });
    document.records.push(createMemoryRecord({
        id: 'fact-1',
        type: 'fact',
        title: 'The archive is sealed',
        content: 'The archive door is sealed.',
        confidence: 0.9,
        sourceEvidence: [{ kind: 'direct_statement', messageId: 'm1' }],
        knowledge: { visibility: 'public' },
    }, document.scope, { now: () => 100 }));
    return document;
}

test('exports portable records without source chat IDs or runtime state', () => {
    const document = fixture();
    const pkg = createMemoryPackage({
        ...document,
        metadata: { ingestion: { cursor: 'private' }, jobs: [{ id: 'job-1' }] },
    }, { sourceLabel: 'Archive story' });
    assert.equal(pkg.format, 'nexus-memory-package');
    assert.equal(pkg.payload.records[0].scope, undefined);
    assert.equal(JSON.stringify(pkg).includes('story-a'), false);
    assert.equal(JSON.stringify(pkg).includes('cursor'), false);
});

test('previews merge and replace without mutating destination', () => {
    const source = fixture('source-story');
    const destination = fixture('destination-story');
    destination.records[0].id = 'different-fact';
    const pkg = createMemoryPackage(source);
    const before = structuredClone(destination);
    const preview = previewMemoryPackage(pkg, destination, { mode: 'merge' });
    assert.equal(preview.newRecords, 1);
    assert.equal(preview.sourceRecords, 1);
    assert.deepEqual(destination, before);
});

test('imports portable records rebinding scope and preserving existing destination data', () => {
    const source = fixture('source-story');
    const destination = fixture('destination-story');
    destination.records[0].id = 'destination-fact';
    const result = importMemoryPackage(createMemoryPackage(source), destination, { mode: 'merge', now: () => 200 });
    assert.equal(result.added.length, 1);
    assert.equal(result.document.records.at(-1).scope.id, 'destination-story');
    assert.equal(result.document.records.length, 2);
    assert.equal(result.document.records.at(-1).sourceEvidence[0].messageId, 'm1');
});

test('replace mode creates a fresh destination document and reports same-ID content collisions', () => {
    const source = fixture('source-story');
    const destination = fixture('destination-story');
    destination.records[0].title = 'Different destination content';
    const result = importMemoryPackage(createMemoryPackage(source), destination, { mode: 'replace', now: () => 300 });
    assert.equal(result.document.records.length, 1);
    assert.equal(result.document.records[0].scope.id, 'destination-story');
    assert.equal(result.conflicts.length, 0);
});

test('rejects package checksum tampering and unsupported runtime fields', () => {
    const pkg = createMemoryPackage(fixture());
    const tampered = structuredClone(pkg);
    tampered.payload.records[0].content = 'Changed';
    assert.throws(() => previewMemoryPackage(tampered, fixture()), /checksum/);
    assert.throws(() => previewMemoryPackage({ ...pkg, payload: { ...pkg.payload, records: {}, assets: [] } }, fixture()), /checksum/);
});


test('persists same-ID content collisions for later manual review', () => {
    const source = fixture('source-story');
    const destination = fixture('destination-story');
    destination.records[0].title = 'Different destination canon';
    const result = importMemoryPackage(createMemoryPackage(source), destination, { mode: 'merge', now: () => 400 });
    assert.equal(result.conflicts.length, 1);
    assert.equal(result.document.metadata.conflicts.length, 1);
    assert.equal(result.document.metadata.conflicts[0].reason, 'import-id-collision');
    assert.equal(result.document.metadata.conflicts[0].status, 'pending-review');
});
