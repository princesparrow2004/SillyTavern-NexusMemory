import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryDocument, createMemoryRecord } from '../src/domain/memory-document.js';
import { EntityIdentityResolver } from '../src/application/reconciliation/entity-identity-resolver.js';

const scope = { kind: 'chat', id: 'story-a' };
function entity(id, title, options = {}) {
    return createMemoryRecord({
        id,
        type: 'entity',
        title,
        content: { kind: 'person' },
        confidence: 0.9,
        sourceEvidence: [{
            kind: 'direct_statement',
            messageId: options.messageId || 'm1',
            excerpt: options.excerpt || title,
        }],
        knowledge: options.knowledge || { visibility: 'public', knownBy: [] },
        metadata: { aliases: options.aliases || [] },
        protection: options.protection || {},
    }, options.scope || scope);
}
function documentWith(records, scopeInput = scope) {
    const document = createMemoryDocument(scopeInput);
    document.records = records;
    return document;
}

test('suggests likely identity matches without changing the memory document', () => {
    const document = documentWith([
        entity('ari', 'Ari Voss', { aliases: ['The Archivist'] }),
        entity('ari-duplicate', 'The Archivist'),
        entity('mira', 'Mira', { knowledge: { visibility: 'character-specific', knownBy: ['mira'] } }),
    ]);
    const before = structuredClone(document);
    const resolver = new EntityIdentityResolver();
    const suggestions = resolver.suggest(document, 'ari');
    assert.equal(suggestions[0].entityId, 'ari-duplicate');
    assert.equal(suggestions[0].exact, true);
    assert.deepEqual(document, before);
});

test('requires explicit confirmation and matching knowledge boundaries before merging', () => {
    const document = documentWith([
        entity('ari', 'Ari Voss'),
        entity('ari-duplicate', 'Ari'),
        entity('secret-ari', 'Ari (Secret)', { knowledge: { visibility: 'character-specific', knownBy: ['ari'] } }),
    ]);
    const resolver = new EntityIdentityResolver();
    assert.throws(() => resolver.merge(document, 'ari', 'ari-duplicate'), /explicit confirmation/);
    assert.throws(() => resolver.merge(document, 'ari', 'secret-ari', { confirmed: true }), /knowledge boundaries/);
});

test('explicit merge preserves aliases and evidence and records a reversible redirect', () => {
    const document = documentWith([
        entity('ari', 'Ari Voss', { aliases: ['Ari'] }),
        entity('ari-duplicate', 'The Archivist', { aliases: ['Archive Keeper'], messageId: 'm2' }),
    ]);
    const resolver = new EntityIdentityResolver({ now: () => 500 });
    const result = resolver.merge(document, 'ari', 'ari-duplicate', { confirmed: true });
    const canonical = result.document.records.find(record => record.id === 'ari');
    const duplicate = result.document.records.find(record => record.id === 'ari-duplicate');
    assert.deepEqual(canonical.metadata.aliases, ['Ari Voss', 'Ari', 'The Archivist', 'Archive Keeper']);
    assert.equal(canonical.sourceEvidence.length, 2);
    assert.equal(duplicate.lifecycle, 'superseded');
    assert.equal(resolver.resolveId(result.document, 'ari-duplicate'), 'ari');
    const restored = resolver.undoMerge(result.document, result.historyId);
    assert.equal(restored.records.find(record => record.id === 'ari-duplicate').lifecycle, 'active');
    assert.deepEqual(restored.records.find(record => record.id === 'ari').metadata.aliases, ['Ari']);
    assert.equal(resolver.resolveId(restored, 'ari-duplicate'), 'ari-duplicate');
});

test('does not merge manually protected or pinned entities by default', () => {
    const document = documentWith([
        entity('ari', 'Ari', { protection: { pinned: true } }),
        entity('ari-copy', 'Ari Copy'),
    ]);
    const resolver = new EntityIdentityResolver();
    assert.throws(() => resolver.merge(document, 'ari', 'ari-copy', { confirmed: true }), /protected or pinned/);
});

test('safe undo is refused after either entity changes', () => {
    const document = documentWith([entity('ari', 'Ari'), entity('ari-copy', 'Ari Copy')]);
    const resolver = new EntityIdentityResolver({ now: () => 900 });
    const result = resolver.merge(document, 'ari', 'ari-copy', { confirmed: true });
    result.document.records.find(record => record.id === 'ari').revision += 1;
    assert.throws(() => resolver.undoMerge(result.document, result.historyId), /safe undo is unavailable/);
});


test('duplicate cleanup merges only an unambiguous short-name/full-name pair', () => {
    const document = documentWith([
        entity('short', 'Ari', { excerpt: 'Ari Voss enters the archive.' }),
        entity('full', 'Ari Voss', { messageId: 'm2' }),
        entity('other', 'Mira Sol'),
    ]);
    const resolver = new EntityIdentityResolver({ now: () => 1200 });
    const result = resolver.reconcileDuplicates(document);
    assert.equal(result.merged.length, 1);
    assert.equal(result.merged[0].canonicalId, 'full');
    assert.equal(result.merged[0].duplicateId, 'short');
    assert.equal(result.document.records.find(item => item.id === 'short').lifecycle, 'superseded');
    assert.equal(result.document.records.find(item => item.id === 'full').sourceEvidence.length, 2);
});

test('duplicate cleanup leaves ambiguous first-name matches untouched', () => {
    const document = documentWith([
        entity('short', 'Ari'),
        entity('full-a', 'Ari Voss'),
        entity('full-b', 'Ari Vale'),
    ]);
    const resolver = new EntityIdentityResolver();
    assert.deepEqual(resolver.findUnambiguousDuplicates(document), []);
    const result = resolver.reconcileDuplicates(document);
    assert.equal(result.merged.length, 0);
    assert.equal(result.document.records.filter(item => item.lifecycle === 'active').length, 3);
});


test('reconciles a short extracted name with an imported full name when source evidence names the full identity', () => {
    const document = documentWith([
        entity('chat-celeste', 'Celeste', {
            excerpt: 'Celeste Rothwell unlocks the archive and speaks to the guard.',
            messageId: 'chat-message-14',
        }),
        entity('import-celeste', 'Celeste Rothwell', {
            excerpt: 'Celeste Rothwell is the keeper of the northern archive.',
            messageId: 'scenario-entry-7',
        }),
    ]);
    const resolver = new EntityIdentityResolver({ now: () => 1400 });
    const result = resolver.reconcileDuplicates(document);
    assert.equal(result.merged.length, 1);
    assert.equal(result.merged[0].canonicalId, 'import-celeste');
    assert.equal(result.merged[0].duplicateId, 'chat-celeste');
    const canonical = result.document.records.find(record => record.id === 'import-celeste');
    assert.ok(canonical.sourceEvidence.some(item => item.messageId === 'chat-message-14'));
    assert.ok(canonical.metadata.aliases.includes('Celeste'));
});

test('does not merge short/full first-name matches without corroborating identity evidence', () => {
    const document = documentWith([
        entity('short-celeste', 'Celeste', { excerpt: 'Celeste enters the archive.' }),
        entity('full-celeste', 'Celeste Rothwell', { excerpt: 'Celeste Rothwell keeps the archive.' }),
    ]);
    const resolver = new EntityIdentityResolver();
    assert.deepEqual(resolver.findUnambiguousDuplicates(document), []);
    assert.equal(resolver.reconcileDuplicates(document).merged.length, 0);
});

test('does not merge entities when multiple characters share the same first name', () => {
    const document = documentWith([
        entity('short-celeste', 'Celeste', { excerpt: 'Celeste Rothwell unlocks the archive.' }),
        entity('rothwell', 'Celeste Rothwell'),
        entity('vale', 'Celeste Vale'),
    ]);
    const resolver = new EntityIdentityResolver();
    assert.deepEqual(resolver.findUnambiguousDuplicates(document), []);
    assert.equal(resolver.reconcileDuplicates(document).merged.length, 0);
});

test('keeps identity candidates isolated to their own story scope', () => {
    const storyA = { kind: 'chat', id: 'story-a' };
    const storyB = { kind: 'chat', id: 'story-b' };
    const shortEntity = entity('short-celeste', 'Celeste', {
        scope: storyA, excerpt: 'Celeste Rothwell unlocks the archive.',
    });
    const fullEntity = entity('full-celeste', 'Celeste Rothwell', { scope: storyB });
    const storyADocument = documentWith([shortEntity], storyA);
    const storyBDocument = documentWith([fullEntity], storyB);
    const resolver = new EntityIdentityResolver();
    assert.deepEqual(resolver.findUnambiguousDuplicates(storyADocument), []);
    assert.deepEqual(resolver.findUnambiguousDuplicates(storyBDocument), []);
    assert.throws(() => resolver.merge(
        documentWith([shortEntity, fullEntity], storyA), 'short-celeste', 'full-celeste', { confirmed: true },
    ), /scope does not match/);
});


test('reconciles NIF imported Celeste with empty aliases and source_key only', () => {
 const imported=entity('nif-celeste','Celeste Rothwell',{excerpt:'Celeste Rothwell is the younger daughter.',messageId:'nif-entry'});
 imported.metadata={...imported.metadata,aliases:[],sourceKeys:['celeste'],sourceScope:'Lunmere Magic Academy'};
 imported.extensions={scenarioImporter:{originalNifRecord:{id:'nif-celeste',type:'entity',title:'Celeste Rothwell',aliases:[],source_key:'celeste',entity_references:[],participants:[],scope:'Lunmere Magic Academy'}}};
 const short=entity('chat-celeste','Celeste',{excerpt:'Celeste speaks with the librarian.',messageId:'chat-14'});
 const result=new EntityIdentityResolver().reconcileDuplicates(documentWith([imported,short]));
 assert.equal(result.merged.length,1); assert.equal(result.merged[0].canonicalId,'nif-celeste');
 assert.equal(result.merged[0].duplicateId,'chat-celeste');
 assert.ok(result.document.records.find(x=>x.id==='nif-celeste').metadata.aliases.includes('Celeste'));
});
test('does not merge ambiguous surname Rothwell across Celeste and Seraphine',()=>{
 const result=new EntityIdentityResolver().reconcileDuplicates(documentWith([
  entity('celeste','Celeste Rothwell'),entity('seraphine','Seraphine Rothwell'),entity('surname','Rothwell')]));
 assert.equal(result.merged.length,0);
});
