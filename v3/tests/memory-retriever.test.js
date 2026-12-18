import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryRetriever } from '../src/application/retrieval/memory-retriever.js';

function record(id, {
    scope = { kind: 'chat', id: 'story-a' },
    visibility = 'public',
    knownBy = [],
    notKnownBy = [],
    confidence = 0.9,
    pinned = false,
    importance = 0.5,
    text = id,
    updatedAt = 1000,
    scene = undefined,
} = {}) {
    return {
        id,
        type: 'fact',
        scope,
        title: text,
        content: '',
        knowledge: { visibility, knownBy, notKnownBy, evidenceIds: [] },
        confidence,
        lifecycle: 'active',
        protection: { pinned, manual: false, lockedFields: [] },
        metadata: { importance },
        updatedAt,
        scene,
    };
}
function document(scope, records) {
    return { scope, records };
}

test('retrieval enforces per-character knowledge boundaries and hides unknown claims', async () => {
    const doc = document({ kind: 'chat', id: 'story-a' }, [
        record('public', { text: 'The city gates are open' }),
        record('secret-a', { visibility: 'character-specific', knownBy: ['ari'], text: 'Ari knows the hidden route' }),
        record('secret-b', { visibility: 'character-specific', knownBy: ['mira'], text: 'Mira knows the hidden key' }),
        record('unknown', { visibility: 'unknown', text: 'Unverified rumour' }),
    ]);
    const retriever = new MemoryRetriever({ now: () => 2000 });
    const result = await retriever.retrieve({ documents: [doc], scopeId: 'story-a', characterId: 'ari', query: 'hidden' });
    assert.deepEqual(result.records.map(item => item.record.id), ['secret-a', 'public']);
});

test('without a character identity, only public knowledge is retrieved', async () => {
    const doc = document({ kind: 'chat', id: 'story-a' }, [
        record('public'),
        record('restricted', { visibility: 'character-specific', knownBy: ['ari'] }),
    ]);
    const result = await new MemoryRetriever().retrieve({ documents: [doc], scopeId: 'story-a' });
    assert.deepEqual(result.records.map(item => item.record.id), ['public']);
});

test('scene-restricted memories fail closed when scene membership is unknown', async () => {
    const doc = document({ kind: 'chat', id: 'story-a' }, [
        record('scene-only', { scene: { activeCharacterIds: ['ari'] } }),
        record('public'),
    ]);
    const retriever = new MemoryRetriever();
    const withoutScene = await retriever.retrieve({ documents: [doc], scopeId: 'story-a', characterId: 'ari' });
    assert.deepEqual(withoutScene.records.map(item => item.record.id), ['public']);
    const withScene = await retriever.retrieve({
        documents: [doc],
        scopeId: 'story-a',
        characterId: 'ari',
        sceneContext: { activeCharacterIds: new Set(['ari']) },
    });
    assert.ok(withScene.records.some(item => item.record.id === 'scene-only'));
});

test('retrieval never crosses story boundaries and global memory requires opt-in', async () => {
    const docs = [
        document({ kind: 'chat', id: 'story-a' }, [record('local')]),
        document({ kind: 'chat', id: 'story-b' }, [record('foreign', { scope: { kind: 'chat', id: 'story-b' } })]),
        document({ kind: 'global', id: 'shared', shared: true }, [
            record('global', { scope: { kind: 'global', id: 'shared', shared: true } }),
        ]),
    ];
    const retriever = new MemoryRetriever();
    const normal = await retriever.retrieve({ documents: docs, scopeId: 'story-a' });
    assert.deepEqual(normal.records.map(item => item.record.id), ['local']);
    const shared = await retriever.retrieve({ documents: docs, scopeId: 'story-a', settings: { includeGlobalMemory: true } });
    assert.deepEqual(new Set(shared.records.map(item => item.record.id)), new Set(['local', 'global']));
});

test('pinned records receive static budget and dynamic records respect their own budget', async () => {
    const doc = document({ kind: 'chat', id: 'story-a' }, [
        record('pinned', { pinned: true, text: 'canon', importance: 1 }),
        record('dynamic', { text: 'ordinary', importance: 1 }),
    ]);
    const retriever = new MemoryRetriever({ tokenCounter: async () => 5 });
    const result = await retriever.retrieve({
        documents: [doc],
        scopeId: 'story-a',
        settings: { maxTokens: 10, staticTokens: 5, dynamicTokens: 5, maxRecords: 10 },
    });
    assert.deepEqual(result.records.map(item => item.record.id), ['pinned', 'dynamic']);
    assert.equal(result.tokens, 10);
    const noDynamic = await retriever.retrieve({
        documents: [doc],
        scopeId: 'story-a',
        settings: { maxTokens: 10, staticTokens: 5, dynamicTokens: 0 },
    });
    assert.deepEqual(noDynamic.records.map(item => item.record.id), ['pinned']);
});

test('token budget is never exceeded and explanations are optional', async () => {
    const doc = document({ kind: 'chat', id: 'story-a' }, [
        record('one', { text: 'first fact' }),
        record('two', { text: 'second fact' }),
        record('three', { text: 'third fact' }),
    ]);
    const retriever = new MemoryRetriever({ tokenCounter: async () => 7 });
    const result = await retriever.retrieve({
        documents: [doc],
        scopeId: 'story-a',
        settings: { maxTokens: 14, staticTokens: 0, dynamicTokens: 14, explainSelections: true },
    });
    assert.equal(result.tokens, 14);
    assert.equal(result.records.length, 2);
    assert.ok(result.records.every(item => item.reason && typeof item.reason.relevance === 'number'));
});


test('durable indexing job primes a reusable lexical index and content changes rebuild it', async () => {
    const doc = document({ kind: 'chat', id: 'story-index' }, [
        record('dragon', { scope: { kind: 'chat', id: 'story-index' }, text: 'The dragon guards the northern gate', updatedAt: 1000 }),
        record('library', { scope: { kind: 'chat', id: 'story-index' }, text: 'The library contains old maps', updatedAt: 1000 }),
    ]);
    const retriever = new MemoryRetriever({ now: () => 2000 });
    const built = retriever.buildIndex(doc, 'story-index');
    assert.equal(built.recordsIndexed, 2);
    assert.ok(built.termsIndexed >= 7);
    assert.equal(retriever.getIndexStatus('story-index').recordsIndexed, 2);
    const first = await retriever.retrieve({ documents: [doc], scopeId: 'story-index', query: 'dragon' });
    assert.equal(first.records[0].record.id, 'dragon');
    doc.records[0].title = 'The guardian protects the northern gate';
    doc.records[0].content = 'A stone guardian waits at the gate.';
    doc.revision = (Number(doc.revision) || 0) + 1;
    const second = await retriever.retrieve({ documents: [doc], scopeId: 'story-index', query: 'dragon', settings: { explainSelections: true } });
    const changedRecord = second.records.find(item => item.record.id === 'dragon');
    assert.equal(changedRecord.reason.relevance, 0, 'stale terms must not survive a record content change');
    retriever.invalidateIndex('story-index');
    assert.equal(retriever.getIndexStatus('story-index'), null);
});
