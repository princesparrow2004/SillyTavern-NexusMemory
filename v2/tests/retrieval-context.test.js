import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { NexusKernel } from '../core/kernel.js';
import { createLogger } from '../core/logger.js';
import { createMemoryDomainModule } from '../domain/memory.js';
import { createCanonicalDocument, createCanonicalModelModule, createRecord } from '../domain/canonical/index.js';
import { createEntityIdentityModule } from '../domain/identity/index.js';
import { createRetrievalModule } from '../retrieval/retrieval-service.js';

const NOW = Date.UTC(2026, 0, 1, 0, 0, 0);
const silentLogger = () => createLogger({ name: 'retrieval-context-test', level: 'silent' });

function storyScope(storyId = 'story-a') {
    return { kind: 'story', id: storyId, label: storyId, metadata: { owner: storyId, shared: false } };
}

function globalScope() {
    return { kind: 'global', id: null, label: 'Global', metadata: { owner: 'global', shared: true } };
}

function evidence(id, text, confidence = 0.8, kind = 'direct_statement') {
    return { kind, ref: `message:${id}`, messageId: id, excerpt: text, confidence };
}

function makeEntity(id, name, entityType = 'character', storyId = 'story-a', extra = {}) {
    return createRecord('entity', {
        id,
        name,
        entityType,
        scope: storyScope(storyId),
        sourceEvidence: [evidence(id, name)],
        confidence: 0.9,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: {},
        ...extra,
    }, { now: NOW });
}

function makeFact(id, statement, subjectId = '', storyId = 'story-a', extra = {}) {
    return createRecord('fact', {
        id,
        statement,
        subjectId,
        predicate: extra.predicate || 'is',
        value: extra.value ?? statement,
        scope: storyScope(storyId),
        sourceEvidence: [evidence(id, statement, extra.confidence ?? 0.8, extra.evidenceKind || 'direct_statement')],
        confidence: extra.confidence ?? 0.8,
        lifecycle: extra.lifecycle || { status: 'active' },
        protection: extra.protection || { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: extra.metadata || {},
        extensions: extra.extensions || { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
        temporalValidity: extra.temporalValidity || {},
    }, { now: NOW });
}

function makeRule(id, name, description, storyId = 'story-a', extra = {}) {
    return createRecord('rule', {
        id,
        name,
        description,
        ruleType: 'world_rule',
        scope: storyScope(storyId),
        sourceEvidence: [evidence(id, description)],
        confidence: 0.9,
        lifecycle: { status: 'active' },
        protection: extra.protection || { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
    }, { now: NOW });
}

function makeEvent(id, title, description, participants = [], locationId = '', storyId = 'story-a', extra = {}) {
    return createRecord('event', {
        id,
        title,
        description,
        participants,
        locationId,
        occurredAt: extra.occurredAt ?? null,
        scope: storyScope(storyId),
        sourceEvidence: [evidence(id, description)],
        confidence: 0.8,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: extra.metadata || {},
        extensions: extra.extensions || { epistemic: { kind: 'observed_event', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['observed_event'] } },
    }, { now: NOW });
}

function makeState(id, subjectId, stateType, value, storyId = 'story-a', extra = {}) {
    return createRecord('state', {
        id,
        subjectId,
        stateType,
        value,
        description: extra.description || `${stateType}: ${value}`,
        scope: storyScope(storyId),
        sourceEvidence: [evidence(id, `${stateType}: ${value}`)],
        confidence: 0.8,
        lifecycle: extra.lifecycle || { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: extra.extensions || { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
    }, { now: NOW });
}

function makeKnowledge(id, fact, { storyId = 'story-a', knownBy = [], unknownTo = [], characterStates = {}, truthStatus = 'true', confidence = 0.8, protection = { level: 'none', locked: false }, lifecycle = { status: 'active' }, extra = {} } = {}) {
    return createRecord('knowledge_claim', {
        id,
        claim: fact,
        holderId: '',
        knowledgeState: knownBy.length ? 'known' : 'unknown',
        truthStatus,
        scope: storyScope(storyId),
        sourceEvidence: [evidence(id, fact, confidence)],
        confidence,
        lifecycle,
        protection,
        revision: { number: 1 },
        metadata: {},
        extensions: {
            wkw: {
                fact,
                normalizedFact: fact.toLowerCase(),
                knownBy,
                unknownTo,
                characterStates,
                disclosureHistory: [],
            },
            epistemic: { kind: 'direct_statement', establishedTruth: truthStatus === 'true', requiresConfirmation: truthStatus !== 'true', evidenceKinds: ['direct_statement'] },
            ...extra,
        },
    }, { now: NOW });
}

function makeScene(id, { chatId = 'story-a', locationId = '', locationName = 'Hall', participants = {}, status = 'active' } = {}) {
    return createRecord('event', {
        id,
        title: `Scene: ${locationName}`,
        description: `Scene at ${locationName}`,
        participants: Object.values(participants).filter(p => p.present).map(p => p.characterId).filter(Boolean),
        locationId,
        scope: storyScope(chatId),
        sourceEvidence: [evidence(id, `Scene at ${locationName}`)],
        confidence: 0.9,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: {
            scene: {
                sceneId: id,
                chatId,
                locationId,
                locationName,
                status,
                participants,
                activities: [],
                transitions: [],
                boundaries: { complete: true, uncertain: false, reason: '' },
            },
            epistemic: { kind: 'observed_event', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['observed_event'] },
        },
    }, { now: NOW });
}

function makeDoc(records, { chatId = 'story-a', sceneId = null } = {}) {
    return createCanonicalDocument({
        records,
        metadata: { chatId },
        extensions: sceneId ? { sceneState: { chatId, currentSceneId: sceneId } } : {},
    }, { now: NOW });
}

async function createRetrieval() {
    const kernel = new NexusKernel({ logger: silentLogger() });
    kernel.register(createMemoryDomainModule());
    kernel.register(createCanonicalModelModule());
    kernel.register(createEntityIdentityModule());
    kernel.register(createRetrievalModule());
    await kernel.boot();
    return { kernel, retrieval: kernel.getService('retrieval.service') };
}

test('retrieval ranks relevant records, separates static/dynamic context and explains results', async () => {
    const { kernel, retrieval } = await createRetrieval();
    const alice = makeEntity('ent_alice', 'Alice');
    const bob = makeEntity('ent_bob', 'Bob');
    const gate = makeEntity('ent_gate', 'North Gate', 'location');
    const doc = makeDoc([
        alice,
        bob,
        gate,
        makeFact('fact_gate', 'Alice guards the North Gate', alice.id, 'story-a', { predicate: 'guards', value: 'North Gate' }),
        makeFact('fact_apples', 'Bob likes apples', bob.id, 'story-a', { predicate: 'likes', value: 'apples' }),
        makeRule('rule_magic', 'Line of Sight', 'Magic requires line of sight.'),
    ]);
    const context = retrieval.buildContext(doc, {
        storyId: 'story-a',
        query: 'North Gate guard',
        characters: ['Alice'],
        now: NOW,
    });
    assert.equal(context.static.text.startsWith('Static context:'), true);
    assert.equal(context.static.text.includes('Magic requires line of sight.'), true);
    assert.equal(context.static.text.includes('Alice guards the North Gate'), true);
    assert.equal(context.text.includes('Bob likes apples'), false);
    assert.equal(context.metadata.excluded.some(item => item.recordId === 'fact_apples' && item.reason === 'not_relevant'), true);
    const gateEntry = context.metadata.explanations.find(entry => entry.recordId === 'fact_gate');
    assert.ok(gateEntry);
    assert.equal(gateEntry.reasons.some(reason => reason.startsWith('query_match:')), true);
    assert.equal(gateEntry.reasons.includes('character_or_entity_match'), true);
    assert.equal(typeof gateEntry.explanation, 'string');
    assert.equal(context.metadata.tokens.total, context.tokens);
    assert.equal(context.metadata.budgets.maxTokens > 0, true);
    await kernel.dispose();
});

test('retrieval separates static world canon from dynamic scene, state, event and knowledge context', async () => {
    const { kernel, retrieval } = await createRetrieval();
    const alice = makeEntity('ent_alice', 'Alice');
    const scene = makeScene('evt_scene', {
        chatId: 'story-a',
        locationName: 'North Gate',
        participants: {
            alice: { characterId: alice.id, characterName: 'Alice', presence: 'physically_present', present: true },
        },
    });
    const doc = makeDoc([
        alice,
        makeRule('rule_1', 'Gate Rule', 'Only guards may open the North Gate.'),
        makeFact('fact_1', 'The North Gate is made of iron', alice.id),
        scene,
        makeState('state_1', alice.id, 'mood', 'alert'),
        makeEvent('evt_1', 'Gate alarm', 'The North Gate alarm rang', [alice.id], '', 'story-a'),
        makeKnowledge('kc_1', 'The North Gate key is hidden', {
            knownBy: ['Alice'],
            characterStates: { [alice.id]: { characterId: alice.id, characterName: 'Alice', knows: true } },
        }),
    ], { sceneId: scene.id });
    const context = retrieval.buildContext(doc, {
        storyId: 'story-a',
        query: 'North Gate Alice',
        characters: ['Alice'],
        now: NOW,
    });
    assert.equal(context.static.entries.every(entry => entry.context === 'static'), true);
    assert.equal(context.dynamic.entries.every(entry => entry.context === 'dynamic'), true);
    assert.equal(context.static.text.includes('Only guards may open the North Gate.'), true);
    assert.equal(context.dynamic.text.includes('Scene:'), true);
    assert.equal(context.dynamic.text.includes('alert'), true);
    assert.equal(context.dynamic.text.includes('Gate alarm'), true);
    assert.equal(context.dynamic.text.includes('Alice knows: The North Gate key is hidden'), true);
    await kernel.dispose();
});

test('retrieval enforces static, dynamic and total context budgets without fabricating content', async () => {
    const { kernel, retrieval } = await createRetrieval();
    const records = [];
    for (let i = 0; i < 40; i++) {
        records.push(makeFact(`fact_${i}`, `North Gate detail number ${i} with extra words to consume budget`, '', 'story-a'));
    }
    const doc = makeDoc(records);
    const context = retrieval.buildContext(doc, {
        storyId: 'story-a',
        query: 'North Gate detail',
        budgets: { maxTokens: 80, staticTokens: 40, dynamicTokens: 40, maxRecords: 40, maxStaticRecords: 40, maxDynamicRecords: 40 },
        now: NOW,
    });
    assert.equal(context.tokens <= 80, true);
    assert.equal(context.static.tokens <= 40, true);
    assert.equal(context.dynamic.tokens <= 40, true);
    assert.equal(context.metadata.tokens.total <= 80, true);
    assert.equal(context.metadata.excluded.some(item => item.reason === 'budget'), true);
    assert.equal(context.text.includes('undefined'), false);
    await kernel.dispose();
});

test('retrieval deduplicates identical facts and preserves conflicting facts explicitly', async () => {
    const { kernel, retrieval } = await createRetrieval();
    const alice = makeEntity('ent_alice', 'Alice');
    const doc = makeDoc([
        alice,
        makeFact('fact_dup_a', 'Alice guards the North Gate', alice.id, 'story-a', { predicate: 'guards', value: 'North Gate' }),
        makeFact('fact_dup_b', 'Alice guards the North Gate', alice.id, 'story-a', { predicate: 'guards', value: 'North Gate' }),
        makeFact('fact_conflict_a', 'Alice guards the South Gate', alice.id, 'story-a', { predicate: 'guards', value: 'South Gate' }),
    ]);
    const context = retrieval.buildContext(doc, {
        storyId: 'story-a',
        query: 'Alice guards gate',
        characters: ['Alice'],
        now: NOW,
    });
    const gateEntries = context.metadata.explanations.filter(entry => entry.recordId.startsWith('fact_dup'));
    assert.equal(gateEntries.length, 1);
    assert.equal(gateEntries[0].duplicateRecordIds.length, 1);
    assert.equal(gateEntries[0].reasons.includes('deduplicated'), true);
    assert.equal(context.metadata.duplicates.length, 1);
    const conflictEntries = context.metadata.explanations.filter(entry => entry.recordId.startsWith('fact_conflict') || entry.recordId.startsWith('fact_dup'));
    assert.equal(conflictEntries.length, 2);
    assert.equal(conflictEntries.every(entry => entry.conflict === true), true);
    assert.equal(context.metadata.conflicts.length, 1);
    assert.equal(context.metadata.conflicts[0].type, 'fact_conflict');
    await kernel.dispose();
});

test('retrieval excludes invalid temporal, lifecycle and expired state records', async () => {
    const { kernel, retrieval } = await createRetrieval();
    const alice = makeEntity('ent_alice', 'Alice');
    const doc = makeDoc([
        alice,
        makeFact('fact_active', 'Alice is at the North Gate', alice.id, 'story-a'),
        makeFact('fact_future', 'Alice will be at the North Gate tomorrow', alice.id, 'story-a', {
            temporalValidity: { from: new Date(NOW + 86400000).toISOString(), to: null },
        }),
        makeFact('fact_expired', 'Alice was at the North Gate yesterday', alice.id, 'story-a', {
            temporalValidity: { from: null, to: new Date(NOW - 86400000).toISOString() },
        }),
        makeFact('fact_superseded', 'Alice is at the South Gate', alice.id, 'story-a', {
            lifecycle: { status: 'superseded' },
        }),
        makeState('state_expired', alice.id, 'mood', 'angry', 'story-a', {
            extensions: {
                temporal: { statePersistence: { expired: true } },
                epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] },
            },
        }),
    ]);
    const context = retrieval.buildContext(doc, {
        storyId: 'story-a',
        query: 'Alice North Gate',
        characters: ['Alice'],
        now: NOW,
    });
    assert.equal(context.text.includes('Alice is at the North Gate'), true);
    assert.equal(context.text.includes('tomorrow'), false);
    assert.equal(context.text.includes('yesterday'), false);
    assert.equal(context.text.includes('South Gate'), false);
    assert.equal(context.text.includes('angry'), false);
    assert.equal(context.metadata.excluded.some(item => item.recordId === 'fact_future' && item.reason === 'temporal_invalid'), true);
    assert.equal(context.metadata.excluded.some(item => item.recordId === 'fact_expired' && item.reason === 'temporal_invalid'), true);
    assert.equal(context.metadata.excluded.some(item => item.recordId === 'fact_superseded' && item.reason === 'lifecycle:superseded'), true);
    assert.equal(context.metadata.excluded.some(item => item.recordId === 'state_expired' && item.reason === 'state_expired'), true);
    await kernel.dispose();
});

test('retrieval respects protection semantics and evidence confidence', async () => {
    const { kernel, retrieval } = await createRetrieval();
    const alice = makeEntity('ent_alice', 'Alice');
    const doc = makeDoc([
        alice,
        makeFact('fact_pinned', 'Alice is the captain of the North Gate', alice.id, 'story-a', {
            protection: { level: 'canon', locked: false },
        }),
        makeFact('fact_locked', 'Alice carries the North Gate key', alice.id, 'story-a', {
            protection: { level: 'locked', locked: true },
        }),
        makeFact('fact_low', 'Alice maybe likes the North Gate', alice.id, 'story-a', {
            confidence: 0.05,
            evidenceKind: 'speculation',
            extensions: { epistemic: { kind: 'speculation', establishedTruth: false, requiresConfirmation: true, evidenceKinds: ['speculation'] } },
        }),
        makeFact('fact_uncertain', 'Alice might be at the North Gate', alice.id, 'story-a', {
            confidence: 0.4,
            evidenceKind: 'speculation',
            extensions: { epistemic: { kind: 'speculation', establishedTruth: false, requiresConfirmation: true, evidenceKinds: ['speculation'] } },
        }),
    ]);
    const context = retrieval.buildContext(doc, {
        storyId: 'story-a',
        query: 'Alice North Gate',
        characters: ['Alice'],
        now: NOW,
    });
    const pinned = context.metadata.explanations.find(entry => entry.recordId === 'fact_pinned');
    const locked = context.metadata.explanations.find(entry => entry.recordId === 'fact_locked');
    const uncertain = context.metadata.explanations.find(entry => entry.recordId === 'fact_uncertain');
    assert.equal(pinned.protection.pinned, true);
    assert.equal(pinned.reasons.includes('pinned_protection'), true);
    assert.equal(locked.protection.locked, true);
    assert.equal(locked.reasons.includes('manual_or_locked_protection'), true);
    assert.equal(uncertain.certainty, 'uncertain');
    assert.equal(context.metadata.excluded.some(item => item.recordId === 'fact_low' && item.reason === 'low_confidence'), true);
    assert.equal(pinned.score > uncertain.score, true);
    await kernel.dispose();
});

test('retrieval enforces character-specific knowledge boundaries and keeps objective canon distinct', async () => {
    const { kernel, retrieval } = await createRetrieval();
    const alice = makeEntity('ent_alice', 'Alice');
    const bob = makeEntity('ent_bob', 'Bob');
    const doc = makeDoc([
        alice,
        bob,
        makeFact('fact_public', 'The North Gate is closed', alice.id, 'story-a'),
        makeKnowledge('kc_secret', 'The North Gate key is under the altar', {
            knownBy: ['Alice'],
            unknownTo: ['Bob'],
            characterStates: {
                [alice.id]: { characterId: alice.id, characterName: 'Alice', knows: true },
                [bob.id]: { characterId: bob.id, characterName: 'Bob', knows: false, doesNotKnow: true },
            },
        }),
    ]);
    const bobContext = retrieval.buildContext(doc, {
        storyId: 'story-a',
        query: 'North Gate key altar',
        characters: ['Bob'],
        now: NOW,
    });
    assert.equal(bobContext.text.includes('under the altar'), false);
    assert.equal(bobContext.metadata.excluded.some(item => item.recordId === 'kc_secret' && item.reason === 'character_knowledge_boundary'), true);
    assert.equal(bobContext.text.includes('The North Gate is closed'), true);
    const publicEntry = bobContext.metadata.explanations.find(entry => entry.recordId === 'fact_public');
    assert.equal(publicEntry.awareness, 'objective_canon');

    const aliceContext = retrieval.buildContext(doc, {
        storyId: 'story-a',
        query: 'North Gate key altar',
        characters: ['Alice'],
        now: NOW,
    });
    assert.equal(aliceContext.text.includes('Alice knows: The North Gate key is under the altar'), true);
    const secretEntry = aliceContext.metadata.explanations.find(entry => entry.recordId === 'kc_secret');
    assert.equal(secretEntry.awareness, 'character_knowledge');

    const bothContext = retrieval.buildContext(doc, {
        storyId: 'story-a',
        query: 'North Gate key altar',
        characters: ['Alice', 'Bob'],
        now: NOW,
    });
    assert.equal(bothContext.text.includes('Alice knows: The North Gate key is under the altar'), true);
    assert.equal(bothContext.text.includes('Not known to: Bob'), true);
    await kernel.dispose();
});

test('retrieval handles multi-character scenes without inferring presence from mentions', async () => {
    const { kernel, retrieval } = await createRetrieval();
    const alice = makeEntity('ent_alice', 'Alice');
    const bob = makeEntity('ent_bob', 'Bob');
    const carol = makeEntity('ent_carol', 'Carol');
    const scene = makeScene('evt_scene', {
        chatId: 'story-a',
        locationName: 'North Gate',
        participants: {
            alice: { characterId: alice.id, characterName: 'Alice', presence: 'physically_present', present: true },
            bob: { characterId: bob.id, characterName: 'Bob', presence: 'mentioned', present: false },
            carol: { characterId: carol.id, characterName: 'Carol', presence: 'departed', present: false },
        },
    });
    const doc = makeDoc([
        alice,
        bob,
        carol,
        scene,
        makeKnowledge('kc_carol', 'Carol knows the North Gate password', {
            knownBy: ['Carol'],
            characterStates: { [carol.id]: { characterId: carol.id, characterName: 'Carol', knows: true } },
        }),
    ], { sceneId: scene.id });
    const context = retrieval.buildContext(doc, {
        storyId: 'story-a',
        query: 'North Gate password',
        characters: ['Alice', 'Bob'],
        now: NOW,
    });
    assert.equal(context.text.includes('Alice (physically_present)'), true);
    assert.equal(context.text.includes('Bob (mentioned)'), true);
    assert.equal(context.text.includes('Carol (departed)'), true);
    assert.equal(context.text.includes('Carol knows the North Gate password'), false);
    assert.equal(context.metadata.excluded.some(item => item.recordId === 'kc_carol' && item.reason === 'character_knowledge_boundary'), true);
    await kernel.dispose();
});

test('retrieval enforces story isolation and explicit global sharing', async () => {
    const { kernel, retrieval } = await createRetrieval();
    const doc = makeDoc([
        makeFact('fact_story_a', 'Story A North Gate fact', '', 'story-a'),
        makeFact('fact_story_b', 'Story B North Gate fact', '', 'story-b'),
        createRecord('fact', {
            id: 'fact_global',
            statement: 'Global North Gate rule fact',
            scope: globalScope(),
            sourceEvidence: [evidence('fact_global', 'Global North Gate rule fact')],
            confidence: 0.9,
            lifecycle: { status: 'active' },
            protection: { level: 'none', locked: false },
            revision: { number: 1 },
            metadata: {},
            extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
        }, { now: NOW }),
    ]);
    const storyOnly = retrieval.buildContext(doc, { storyId: 'story-a', query: 'North Gate fact', now: NOW });
    assert.equal(storyOnly.text.includes('Story A North Gate fact'), true);
    assert.equal(storyOnly.text.includes('Story B North Gate fact'), false);
    assert.equal(storyOnly.text.includes('Global North Gate rule fact'), false);
    const withGlobal = retrieval.buildContext(doc, { storyId: 'story-a', query: 'North Gate fact', includeGlobal: true, now: NOW });
    assert.equal(withGlobal.text.includes('Global North Gate rule fact'), true);
    assert.equal(withGlobal.text.includes('Story B North Gate fact'), false);
    await kernel.dispose();
});

test('retrieval returns empty context without fabricating missing information', async () => {
    const { kernel, retrieval } = await createRetrieval();
    const doc = makeDoc([makeFact('fact_1', 'Alice guards the North Gate', '', 'story-a')]);
    const context = retrieval.buildContext(doc, {
        storyId: 'story-a',
        query: 'Dragon treasure in the moon',
        characters: ['Nobody'],
        now: NOW,
    });
    assert.equal(context.text, '');
    assert.equal(context.tokens, 0);
    assert.equal(context.static.entries.length, 0);
    assert.equal(context.dynamic.entries.length, 0);
    assert.equal(context.metadata.includedCount, 0);
    await kernel.dispose();
});

test('retrieval remains bounded and performant for large multi-character worlds', async () => {
    const { kernel, retrieval } = await createRetrieval();
    const records = [];
    const characters = [];
    for (let i = 0; i < 50; i++) {
        const id = `ent_char_${i}`;
        characters.push(id);
        records.push(makeEntity(id, `Character ${i}`));
    }
    for (let i = 0; i < 950; i++) {
        const subject = characters[i % characters.length];
        records.push(makeFact(`fact_${i}`, `Character ${i % characters.length} has world detail ${i} about the North Gate`, subject, 'story-a'));
    }
    const doc = makeDoc(records);
    const started = performance.now();
    const context = retrieval.buildContext(doc, {
        storyId: 'story-a',
        query: 'Character 7 North Gate detail',
        characters: ['Character 7'],
        budgets: { maxTokens: 300, staticTokens: 150, dynamicTokens: 150, maxRecords: 20, maxStaticRecords: 10, maxDynamicRecords: 10 },
        now: NOW,
    });
    const elapsed = performance.now() - started;
    assert.equal(context.metadata.candidateCount, 1000);
    assert.equal(context.metadata.includedCount <= 20, true);
    assert.equal(context.tokens <= 300, true);
    assert.equal(context.text.includes('Character 7'), true);
    assert.equal(elapsed < 2000, true);
    const second = retrieval.buildContext(doc, {
        storyId: 'story-a',
        query: 'Character 7 North Gate detail',
        characters: ['Character 7'],
        budgets: { maxTokens: 300, staticTokens: 150, dynamicTokens: 150, maxRecords: 20, maxStaticRecords: 10, maxDynamicRecords: 10 },
        now: NOW,
    });
    assert.equal(second.metadata.includedCount <= 20, true);
    await kernel.dispose();
});
