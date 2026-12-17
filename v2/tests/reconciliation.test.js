import test from 'node:test';
import assert from 'node:assert/strict';
import { NexusKernel } from '../core/kernel.js';
import { createLogger } from '../core/logger.js';
import { ErrorCodes } from '../core/errors.js';
import {
    createCanonicalDocument,
    createCanonicalModelModule,
    createRecord,
    getRecordById,
    validateCanonicalDocument,
} from '../domain/canonical/index.js';
import { createMemoryDomainModule } from '../domain/memory.js';
import { createEntityIdentityModule } from '../domain/identity/index.js';
import { createIngestionModule } from '../ingestion/index.js';
import { buildEvidence } from '../ingestion/evidence.js';
import { createWkwModule } from '../wkw/index.js';
import { createEpistemicModule } from '../epistemic/index.js';
import { createTemporalModule } from '../temporal/index.js';
import { createSceneModule } from '../scene/index.js';
import { createReconciliationModule } from '../reconciliation/reconciliation-service.js';

const NOW = Date.UTC(2026, 0, 1, 0, 0, 0);
const silentLogger = () => createLogger({ name: 'reconciliation-test', level: 'silent' });

async function createServices() {
    const kernel = new NexusKernel({ logger: silentLogger() });
    kernel.register(createMemoryDomainModule());
    kernel.register(createCanonicalModelModule());
    kernel.register(createEntityIdentityModule());
    kernel.register(createIngestionModule());
    kernel.register(createWkwModule());
    kernel.register(createEpistemicModule());
    kernel.register(createTemporalModule());
    kernel.register(createSceneModule());
    kernel.register(createReconciliationModule());
    await kernel.boot();
    return {
        kernel,
        canonical: kernel.getService('domain.canonical'),
        identity: kernel.getService('domain.identity'),
        epistemic: kernel.getService('epistemic.service'),
        temporal: kernel.getService('temporal.service'),
        scene: kernel.getService('scene.service'),
        reconciliation: kernel.getService('reconciliation.service'),
    };
}

function storyScope(storyId = 'story-a') {
    return { kind: 'story', id: storyId, label: storyId, metadata: { owner: storyId, shared: false } };
}

function globalScope() {
    return { kind: 'global', id: null, label: 'Global', metadata: { owner: 'global', shared: true } };
}

function makeEvidence(messageId, excerpt, { kind = 'direct_statement', confidence = 0.8 } = {}) {
    return buildEvidence({
        kind,
        messageId,
        messageIndex: 0,
        chatId: 'recon-chat',
        speaker: 'Narrator',
        timestamp: null,
        excerpt,
        confidence,
        messageRevision: 1,
        contentHash: '',
        swipeId: null,
        isUser: false,
        isSystem: false,
    });
}

function makeFact(canonical, { id, statement, scope = storyScope(), confidence = 0.8, evidence, protection = { level: 'none', locked: false }, extensions = {} }) {
    return createRecord('fact', {
        id,
        statement,
        scope,
        sourceEvidence: [evidence],
        confidence,
        lifecycle: { status: 'active' },
        protection,
        revision: { number: 1 },
        metadata: {},
        extensions: {
            epistemic: {
                kind: evidence.kind,
                establishedTruth: true,
                requiresConfirmation: false,
                evidenceKinds: [evidence.kind],
            },
            ...extensions,
        },
    }, { now: NOW });
}

function makeSecret(canonical, { id, fact, scope = storyScope(), knownBy = ['Elena'], unknownTo = ['Seraphine', 'Third'], aspects = ['identity', 'location', 'plan'], evidence }) {
    return createRecord('knowledge_claim', {
        id,
        claim: fact,
        scope,
        knowledgeState: 'known',
        truthStatus: 'unknown',
        sourceEvidence: [evidence],
        confidence: 0.8,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: {
            wkw: {
                fact,
                normalizedFact: fact.toLowerCase(),
                knownBy,
                unknownTo,
                knownByIds: [],
                unknownToIds: [],
                aspects,
                characterStates: {},
                disclosureHistory: [],
            },
            epistemic: {
                kind: evidence.kind,
                establishedTruth: true,
                requiresConfirmation: false,
                evidenceKinds: [evidence.kind],
            },
        },
    }, { now: NOW });
}

test('conflicting evidence reconciles unprotected canon and preserves unresolved conflicts', async () => {
    const { kernel, canonical, reconciliation } = await createServices();
    const fact = makeFact(canonical, {
        id: 'fact_gate',
        statement: 'The gate is open',
        evidence: makeEvidence('m1', 'The gate is open', { confidence: 0.8 }),
    });
    let doc = createCanonicalDocument({ records: [fact] }, { now: NOW });
    const stronger = reconciliation.reconcileRecord(doc, {
        recordId: fact.id,
        operation: 'update',
        proposed: { statement: 'The gate is closed' },
        evidence: makeEvidence('m2', 'The gate is closed', { confidence: 0.95 }),
        reason: 'new observation',
        actor: 'system',
        now: NOW + 1000,
    });
    doc = stronger.doc;
    assert.equal(stronger.result.decision, 'superseded');
    assert.equal(stronger.result.applied, true);
    assert.equal(stronger.result.previousValues.statement, 'The gate is open');
    assert.equal(stronger.result.proposedValues.statement, 'The gate is closed');
    assert.equal(stronger.result.conflicts.some(conflict => conflict.type === 'contradiction' && conflict.resolved === true), true);
    assert.equal(stronger.result.revisionHistory.length, 1);
    assert.equal(stronger.result.revisionHistory[0].before, 1);
    assert.equal(stronger.result.revisionHistory[0].after, 2);
    assert.equal(getRecordById(doc, fact.id).statement, 'The gate is closed');
    assert.equal(getRecordById(doc, fact.id).extensions.reconciliation.decisions.length, 1);
    assert.equal(validateCanonicalDocument(doc).ok, true);

    const weaker = reconciliation.reconcileRecord(doc, {
        recordId: fact.id,
        operation: 'update',
        proposed: { statement: 'The gate is open' },
        evidence: makeEvidence('m3', 'The gate is open', { confidence: 0.85 }),
        reason: 'weaker conflicting report',
        actor: 'system',
        now: NOW + 2000,
    });
    assert.equal(weaker.result.decision, 'conflict_unresolved');
    assert.equal(weaker.result.applied, false);
    assert.equal(weaker.result.unresolvedQuestions.length > 0, true);
    assert.equal(getRecordById(weaker.doc, fact.id).statement, 'The gate is closed');
    assert.equal(getRecordById(weaker.doc, fact.id).extensions.reconciliation.conflicts.some(conflict => conflict.type === 'contradiction' && conflict.resolved === false), true);

    const unconfirmed = reconciliation.reconcileRecord(weaker.doc, {
        recordId: fact.id,
        operation: 'update',
        proposed: { statement: 'The gate is blue' },
        evidence: makeEvidence('m4', 'Maybe the gate is blue', { kind: 'speculation', confidence: 0.3 }),
        reason: 'speculation',
        actor: 'system',
        now: NOW + 3000,
    });
    assert.equal(unconfirmed.result.decision, 'insufficient_evidence');
    assert.equal(unconfirmed.result.applied, false);
    assert.equal(unconfirmed.result.establishedTruth, false);
    assert.equal(getRecordById(unconfirmed.doc, fact.id).statement, 'The gate is closed');
    await kernel.dispose();
});

test('manual protection and pinned protection prevent automatic overwrite and preserve conflicts', async () => {
    const { kernel, canonical, reconciliation } = await createServices();
    const manual = makeFact(canonical, {
        id: 'fact_manual',
        statement: 'The king is human',
        protection: { level: 'manual', manual: true, locked: false },
        evidence: makeEvidence('m1', 'The king is human'),
    });
    const pinned = makeFact(canonical, {
        id: 'fact_pinned',
        statement: 'The sky is green',
        protection: { level: 'canon', pinned: true, locked: false },
        evidence: makeEvidence('m2', 'The sky is green'),
    });
    let doc = createCanonicalDocument({ records: [manual, pinned] }, { now: NOW });
    const manualResult = reconciliation.reconcileRecord(doc, {
        recordId: manual.id,
        operation: 'update',
        proposed: { statement: 'The king is a dragon' },
        evidence: makeEvidence('m3', 'The king is a dragon', { confidence: 0.99 }),
        reason: 'conflicting evidence',
        actor: 'system',
        now: NOW + 1000,
    });
    doc = manualResult.doc;
    assert.equal(manualResult.result.decision, 'conflict_preserved');
    assert.equal(manualResult.result.applied, false);
    assert.deepEqual(manualResult.result.protectionRulesApplied, ['manual_protection']);
    assert.equal(getRecordById(doc, manual.id).statement, 'The king is human');
    assert.equal(getRecordById(doc, manual.id).extensions.reconciliation.conflicts.some(conflict => conflict.type === 'manual_protection'), true);
    assert.match(manualResult.result.explanation, /manual_protection/);

    const pinnedResult = reconciliation.reconcileRecord(doc, {
        recordId: pinned.id,
        operation: 'update',
        proposed: { statement: 'The sky is blue' },
        evidence: makeEvidence('m4', 'The sky is blue', { confidence: 0.99 }),
        reason: 'conflicting evidence',
        actor: 'system',
        now: NOW + 2000,
    });
    doc = pinnedResult.doc;
    assert.equal(pinnedResult.result.decision, 'conflict_preserved');
    assert.equal(pinnedResult.result.applied, false);
    assert.deepEqual(pinnedResult.result.protectionRulesApplied, ['pinned_protection']);
    assert.equal(getRecordById(doc, pinned.id).statement, 'The sky is green');
    assert.equal(getRecordById(doc, pinned.id).extensions.reconciliation.conflicts.some(conflict => conflict.type === 'pinned_protection'), true);
    await kernel.dispose();
});

test('user field locks outrank manual and pinned protection and allow partial updates', async () => {
    const { kernel, canonical, reconciliation } = await createServices();
    const locked = makeFact(canonical, {
        id: 'fact_locked',
        statement: 'The gate is open',
        protection: { level: 'none', locked: false },
        extensions: {
            reconciliation: {
                fieldLocks: {
                    statement: { locked: true, lockedBy: 'user', reason: 'user lock' },
                },
            },
        },
        evidence: makeEvidence('m1', 'The gate is open'),
    });
    const lockedPinned = makeFact(canonical, {
        id: 'fact_locked_pinned',
        statement: 'The bridge is stone',
        protection: { level: 'canon', pinned: true, locked: false },
        extensions: {
            reconciliation: {
                fieldLocks: {
                    statement: { locked: true, lockedBy: 'user', reason: 'user lock' },
                },
            },
        },
        evidence: makeEvidence('m1b', 'The bridge is stone'),
    });
    const manualAndPinned = makeFact(canonical, {
        id: 'fact_manual_pinned',
        statement: 'The wall is stone',
        protection: { level: 'manual', manual: true, pinned: true, locked: false },
        evidence: makeEvidence('m2', 'The wall is stone'),
    });
    let doc = createCanonicalDocument({ records: [locked, lockedPinned, manualAndPinned] }, { now: NOW });
    const partial = reconciliation.reconcileRecord(doc, {
        recordId: locked.id,
        operation: 'update',
        proposed: { statement: 'The gate is closed', value: 'closed' },
        evidence: makeEvidence('m3', 'The gate is closed', { confidence: 0.99 }),
        reason: 'conflicting evidence',
        actor: 'system',
        now: NOW + 1000,
    });
    doc = partial.doc;
    assert.equal(partial.result.applied, true);
    assert.equal(partial.result.decision, 'superseded');
    assert.equal(partial.result.protectionRulesApplied.includes('user_field_lock'), true);
    assert.equal(partial.result.conflicts.some(conflict => conflict.type === 'user_field_lock' && conflict.field === 'statement'), true);
    assert.equal(getRecordById(doc, locked.id).statement, 'The gate is open');
    assert.equal(getRecordById(doc, locked.id).value, 'closed');
    assert.equal(partial.result.affectedRecords[0].appliedFields.includes('value'), true);
    assert.equal(partial.result.affectedRecords[0].appliedFields.includes('statement'), false);

    const precedenceLocked = reconciliation.reconcileRecord(doc, {
        recordId: lockedPinned.id,
        operation: 'update',
        proposed: { statement: 'The bridge is wood', value: 'wood' },
        evidence: makeEvidence('m3b', 'The bridge is wood', { confidence: 0.99 }),
        reason: 'conflicting evidence',
        actor: 'system',
        now: NOW + 1500,
    });
    assert.equal(precedenceLocked.result.decision, 'conflict_preserved');
    assert.equal(precedenceLocked.result.applied, false);
    assert.equal(precedenceLocked.result.protectionRulesApplied.includes('user_field_lock'), true);
    assert.equal(precedenceLocked.result.protectionRulesApplied.includes('pinned_protection'), true);
    assert.equal(getRecordById(precedenceLocked.doc, lockedPinned.id).statement, 'The bridge is stone');

    const precedence = reconciliation.reconcileRecord(doc, {
        recordId: manualAndPinned.id,
        operation: 'update',
        proposed: { statement: 'The wall is wood' },
        evidence: makeEvidence('m4', 'The wall is wood', { confidence: 0.99 }),
        reason: 'conflicting evidence',
        actor: 'system',
        now: NOW + 2000,
    });
    assert.equal(precedence.result.decision, 'conflict_preserved');
    assert.deepEqual(precedence.result.protectionRulesApplied, ['manual_protection']);
    assert.equal(getRecordById(precedence.doc, manualAndPinned.id).statement, 'The wall is stone');
    await kernel.dispose();
});

test('corrections, retcons, disproved claims and relationship changes preserve history', async () => {
    const { kernel, canonical, identity, reconciliation } = await createServices();
    const fact = makeFact(canonical, {
        id: 'fact_king',
        statement: 'The king is human',
        evidence: makeEvidence('m1', 'The king is human'),
    });
    const alice = identity.createEntity({ name: 'Alice', description: 'A woman and knight', scope: storyScope() }, { now: NOW });
    const bob = identity.createEntity({ name: 'Bob', description: 'A man and merchant', scope: storyScope() }, { now: NOW });
    const relationship = createRecord('relationship', {
        id: 'rel_1',
        fromId: alice.id,
        toId: bob.id,
        relationshipType: 'ally',
        scope: storyScope(),
        sourceEvidence: [makeEvidence('m_rel', 'Alice and Bob are allies')],
        confidence: 0.8,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
    }, { now: NOW });
    let doc = createCanonicalDocument({ records: [fact, alice, bob, relationship] }, { now: NOW });
    const correction = reconciliation.reconcileRecord(doc, {
        recordId: fact.id,
        operation: 'correction',
        proposed: { statement: 'The king is a dragon' },
        evidence: makeEvidence('m2', 'The king is a dragon', { confidence: 0.9 }),
        reason: 'corrected canon',
        actor: 'system',
        now: NOW + 1000,
    });
    doc = correction.doc;
    assert.equal(correction.result.decision, 'correction_applied');
    assert.equal(correction.result.applied, true);
    assert.equal(getRecordById(doc, fact.id).statement, 'The king is a dragon');
    assert.equal(correction.result.previousValues.statement, 'The king is human');

    const rejectedRetcon = reconciliation.reconcileRecord(doc, {
        recordId: fact.id,
        operation: 'retcon',
        proposed: { statement: 'The king is an elf' },
        evidence: makeEvidence('m3', 'The king is an elf', { confidence: 0.9 }),
        reason: 'not deliberate',
        actor: 'system',
        deliberate: false,
        now: NOW + 2000,
    });
    assert.equal(rejectedRetcon.result.decision, 'unresolved_contradiction');
    assert.equal(rejectedRetcon.result.applied, false);
    assert.equal(getRecordById(rejectedRetcon.doc, fact.id).statement, 'The king is a dragon');

    const retcon = reconciliation.reconcileRecord(rejectedRetcon.doc, {
        recordId: fact.id,
        operation: 'retcon',
        proposed: { statement: 'The king is an elf' },
        evidence: makeEvidence('m4', 'The king is an elf', { confidence: 0.9 }),
        reason: 'deliberate retcon',
        actor: 'user',
        deliberate: true,
        now: NOW + 3000,
    });
    doc = retcon.doc;
    assert.equal(retcon.result.decision, 'retcon_applied');
    assert.equal(retcon.result.applied, true);
    assert.equal(getRecordById(doc, fact.id).statement, 'The king is an elf');
    assert.equal(retcon.result.previousValues.statement, 'The king is a dragon');

    const disproved = reconciliation.reconcileRecord(doc, {
        recordId: fact.id,
        operation: 'disprove',
        proposed: {},
        evidence: makeEvidence('m5', 'The king is not an elf', { confidence: 0.95 }),
        reason: 'disproved',
        actor: 'system',
        now: NOW + 4000,
    });
    doc = disproved.doc;
    assert.equal(disproved.result.decision, 'disproved');
    assert.equal(disproved.result.applied, true);
    assert.equal(getRecordById(doc, fact.id).lifecycle.status, 'disproved');
    assert.equal(disproved.result.establishedTruth, false);

    const relationshipChange = reconciliation.reconcileRecord(doc, {
        recordId: relationship.id,
        operation: 'correction',
        proposed: { relationshipType: 'enemy' },
        evidence: makeEvidence('m6', 'Alice and Bob are enemies', { confidence: 0.9 }),
        reason: 'relationship changed',
        actor: 'system',
        now: NOW + 5000,
    });
    doc = relationshipChange.doc;
    assert.equal(relationshipChange.result.decision, 'correction_applied');
    assert.equal(getRecordById(doc, relationship.id).relationshipType, 'enemy');
    assert.equal(relationshipChange.result.previousValues.relationshipType, 'ally');
    assert.equal(validateCanonicalDocument(doc).ok, true);
    await kernel.dispose();
});

test('duplicate entities merge only within the same story and uncertain matches are not forced', async () => {
    const { kernel, identity, reconciliation } = await createServices();
    const gateA = identity.createEntity({ name: 'North Gate', entityType: 'Location', scope: storyScope('story-a') }, { now: NOW });
    const gateB = identity.createEntity({ name: 'The North Gate', entityType: 'Location', aliases: ['North Gate'], scope: storyScope('story-a') }, { now: NOW });
    const gateOther = identity.createEntity({ name: 'North Gate', entityType: 'Location', scope: storyScope('story-b') }, { now: NOW });
    const alice = identity.createEntity({ name: 'Alice', description: 'A woman and knight', scope: storyScope('story-a') }, { now: NOW });
    const alicia = identity.createEntity({ name: 'Alicia', description: 'A woman and knight', scope: storyScope('story-a') }, { now: NOW });
    let doc = createCanonicalDocument({ records: [gateA, gateB, gateOther, alice, alicia] }, { now: NOW });
    const merged = reconciliation.reconcileDuplicateEntities(doc, {
        storyId: 'story-a',
        threshold: 0.75,
        autoMergeThreshold: 0.9,
        reason: 'duplicate gate',
        actor: 'system',
        now: NOW + 1000,
    });
    doc = merged.doc;
    assert.equal(merged.result.decision, 'duplicates_reconciled');
    assert.equal(merged.result.applied, true);
    assert.equal(merged.result.merged.length, 1);
    const mergedPair = merged.result.merged[0];
    assert.equal(identity.resolveEntityId(doc, mergedPair.sourceId), mergedPair.targetId);
    assert.equal(identity.resolveEntityId(doc, gateOther.id), gateOther.id);
    assert.equal(validateCanonicalDocument(doc).ok, true);

    const review = reconciliation.reconcileDuplicateEntities(doc, {
        storyId: 'story-a',
        threshold: 0.6,
        autoMergeThreshold: 0.99,
        reason: 'review similar names',
        actor: 'system',
        now: NOW + 2000,
    });
    assert.equal(review.result.decision, 'review_required');
    assert.equal(review.result.applied, false);
    assert.equal(review.result.reviewCandidates.length >= 1, true);
    assert.equal(review.result.unresolvedQuestions.length >= 1, true);

    const twinA = identity.createEntity({ name: 'Twin', description: 'A man and guard', scope: storyScope('story-a') }, { now: NOW });
    const twinB = identity.createEntity({ name: 'Twin', description: 'A woman and spy', scope: storyScope('story-a') }, { now: NOW });
    const third = identity.createEntity({ name: 'Third', description: 'A man and merchant', scope: storyScope('story-a') }, { now: NOW });
    doc = createCanonicalDocument({ records: [...doc.records, twinA, twinB, third] }, { now: NOW });
    const ambiguousAlias = reconciliation.reconcileAlias(doc, {
        recordId: third.id,
        alias: 'Twin',
        evidence: makeEvidence('m_alias', 'Third is called Twin'),
        actor: 'system',
        now: NOW + 3000,
    });
    assert.equal(ambiguousAlias.result.decision, 'unresolved_identity');
    assert.equal(ambiguousAlias.result.applied, false);
    assert.equal(getRecordById(ambiguousAlias.doc, third.id).aliases.includes('Twin'), false);

    const alias = reconciliation.reconcileAlias(ambiguousAlias.doc, {
        recordId: alice.id,
        alias: 'Ali',
        evidence: makeEvidence('m_alias2', 'Alice is called Ali'),
        actor: 'system',
        now: NOW + 4000,
    });
    assert.equal(alias.result.applied, true);
    assert.equal(getRecordById(alias.doc, alice.id).aliases.includes('Ali'), true);
    assert.equal(getRecordById(alias.doc, alice.id).id, alice.id);
    await kernel.dispose();
});

test('secret disclosure and partial knowledge reconcile through the epistemic engine', async () => {
    const { kernel, canonical, identity, epistemic, reconciliation } = await createServices();
    const elena = identity.createEntity({ name: 'Elena', description: 'A woman and mage', scope: storyScope() }, { now: NOW });
    const seraphine = identity.createEntity({ name: 'Seraphine', description: 'A woman and priestess', scope: storyScope() }, { now: NOW });
    const third = identity.createEntity({ name: 'Third', description: 'A man and merchant', scope: storyScope() }, { now: NOW });
    const secret = makeSecret(canonical, {
        id: 'kc_secret',
        fact: 'The king is a doppelganger',
        evidence: makeEvidence('m_secret', 'Elena knows the king is a doppelganger'),
    });
    let doc = createCanonicalDocument({ records: [elena, seraphine, third, secret] }, { now: NOW });
    const disclosure = reconciliation.reconcileDisclosure(doc, {
        secretRecordId: secret.id,
        disclosureType: 'private',
        exposedCharacterIds: [seraphine.id],
        aspects: ['identity'],
        evidence: makeEvidence('m_disclose', 'Elena tells Seraphine only who the king really is'),
        reason: 'partial disclosure',
        actor: 'system',
        now: NOW + 1000,
    });
    doc = disclosure.doc;
    assert.equal(disclosure.result.decision, 'disclosure_applied');
    assert.equal(disclosure.result.applied, true);
    assert.equal(disclosure.result.exposedCharacterIds.includes(seraphine.id), true);
    const secretAfter = getRecordById(doc, secret.id);
    const seraphineState = epistemic.getCharacterKnowledge(secretAfter, seraphine.id, doc);
    assert.equal(seraphineState.knows, true);
    assert.equal(seraphineState.partial, true);
    assert.deepEqual(seraphineState.knownAspects, ['identity']);
    assert.deepEqual(seraphineState.unknownAspects, ['location', 'plan']);
    assert.equal(epistemic.getCharacterKnowledge(secretAfter, third.id, doc).knows, false);
    assert.equal(epistemic.getCharacterKnowledge(secretAfter, elena.id, doc).knows, true);
    assert.equal(secretAfter.extensions.reconciliation.decisions.length, 1);

    const publicDisclosure = reconciliation.reconcileDisclosure(doc, {
        secretRecordId: secret.id,
        disclosureType: 'public',
        publicReveal: true,
        exposedCharacterIds: [seraphine.id],
        evidence: makeEvidence('m_public', 'The herald announces the king is a doppelganger'),
        reason: 'public reveal',
        actor: 'system',
        now: NOW + 2000,
    });
    doc = publicDisclosure.doc;
    const publicSecret = getRecordById(doc, secret.id);
    assert.equal(publicSecret.extensions.wkw.publicStatus, 'public');
    assert.equal(epistemic.getCharacterKnowledge(publicSecret, third.id, doc).knows, false);

    const retraction = reconciliation.reconcileKnowledgeCorrection(doc, {
        secretRecordId: secret.id,
        operation: 'retraction',
        character: seraphine.id,
        reason: 'witness recanted',
        evidence: makeEvidence('m_retract', 'The witness recants the claim'),
        actor: 'system',
        now: NOW + 3000,
    });
    doc = retraction.doc;
    assert.equal(retraction.result.decision, 'knowledge_retraction_applied');
    const retractedState = epistemic.getCharacterKnowledge(getRecordById(doc, secret.id), seraphine.id, doc);
    assert.equal(retractedState.knows, false);
    assert.equal(retractedState.history.length >= 2, true);
    assert.equal(getRecordById(doc, secret.id).extensions.wkw.disclosureHistory.length >= 1, true);

    const discovery = reconciliation.reconcileKnowledgeCorrection(doc, {
        secretRecordId: secret.id,
        operation: 'later_discovery',
        character: seraphine.id,
        acquisitionMethod: 'investigation',
        evidence: makeEvidence('m_discover', 'Seraphine investigates and discovers the truth'),
        actor: 'system',
        now: NOW + 4000,
    });
    doc = discovery.doc;
    const discoveredState = epistemic.getCharacterKnowledge(getRecordById(doc, secret.id), seraphine.id, doc);
    assert.equal(discoveredState.knows, true);
    assert.equal(discoveredState.acquisition.method, 'investigation');
    assert.equal(discoveredState.history.length >= 3, true);
    assert.equal(validateCanonicalDocument(doc).ok, true);
    await kernel.dispose();
});

test('conflicting and uncertain chronology is preserved through reconciliation', async () => {
    const { kernel, canonical, temporal, reconciliation } = await createServices();
    const event = createRecord('event', {
        id: 'evt_chrono',
        title: 'The battle',
        occurredAt: '2020-01-01',
        scope: storyScope(),
        sourceEvidence: [makeEvidence('m1', 'The battle happened')],
        confidence: 0.8,
        lifecycle: { status: 'active' },
        protection: { level: 'none', locked: false },
        revision: { number: 1 },
        metadata: {},
        extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
    }, { now: NOW });
    let doc = createCanonicalDocument({ records: [event] }, { now: NOW });
    const evidence = reconciliation.reconcileTemporal(doc, {
        recordId: event.id,
        operation: 'evidence',
        dimension: 'event_time',
        value: '2020-02-01',
        source: 'chronicle B',
        evidence: makeEvidence('m2', 'Chronicle B dates the battle to February'),
        reason: 'conflicting chronicle',
        actor: 'system',
        now: NOW + 1000,
    });
    doc = evidence.doc;
    assert.equal(evidence.result.decision, 'temporal_evidence_applied');
    assert.equal(evidence.result.applied, true);
    const conflicts = temporal.getTemporalConflicts(doc, event.id);
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].status, 'unresolved');
    assert.equal(temporal.getTemporalEvidence(getRecordById(doc, event.id)).length, 2);

    const resolved = reconciliation.reconcileTemporal(doc, {
        recordId: event.id,
        operation: 'conflict_resolution',
        dimension: 'event_time',
        chosenValue: '2020-01-01',
        reason: 'older chronicle preferred',
        evidence: makeEvidence('m3', 'The older chronicle is preferred'),
        actor: 'system',
        now: NOW + 2000,
    });
    doc = resolved.doc;
    assert.equal(resolved.result.decision, 'temporal_conflict_resolution_applied');
    assert.equal(temporal.getTemporalConflicts(doc, event.id)[0].status, 'resolved');
    assert.equal(temporal.getTemporalCorrections(getRecordById(doc, event.id)).length, 1);
    assert.equal(temporal.getTemporalDimensions(getRecordById(doc, event.id)).eventTime.value, '2020-01-01');
    assert.throws(() => reconciliation.reconcileTemporal(doc, {
        recordId: event.id,
        operation: 'correction',
        dimension: 'event_time',
        value: 'not a date',
        evidence: makeEvidence('m4', 'Invalid date'),
        actor: 'system',
        now: NOW + 3000,
    }), error => error.code === ErrorCodes.VALIDATION_ERROR);
    await kernel.dispose();
});

test('story isolation blocks cross-story matching and exposes global canon only when explicitly shared', async () => {
    const { kernel, identity, canonical, reconciliation } = await createServices();
    const gateA = identity.createEntity({ name: 'North Gate', entityType: 'Location', scope: storyScope('story-a') }, { now: NOW });
    const gateB = identity.createEntity({ name: 'North Gate', entityType: 'Location', scope: storyScope('story-b') }, { now: NOW });
    const factA = makeFact(canonical, { id: 'fact_a', statement: 'The North Gate is open', scope: storyScope('story-a'), evidence: makeEvidence('m_a', 'The North Gate is open') });
    const factB = makeFact(canonical, { id: 'fact_b', statement: 'The North Gate is closed', scope: storyScope('story-b'), evidence: makeEvidence('m_b', 'The North Gate is closed') });
    const globalFact = makeFact(canonical, { id: 'fact_global', statement: 'The world has two moons', scope: globalScope(), evidence: makeEvidence('m_g', 'The world has two moons') });
    const invalidScope = makeFact(canonical, { id: 'fact_invalid', statement: 'Unscoped fact', scope: { kind: 'chat', id: null, label: '', metadata: {} }, evidence: makeEvidence('m_i', 'Unscoped fact') });
    let doc = createCanonicalDocument({ records: [gateA, gateB, factA, factB, globalFact, invalidScope] }, { now: NOW });
    assert.deepEqual(reconciliation.filterRecordsByStory(doc, 'story-a').map(record => record.id).sort(), [factA.id, gateA.id].sort());
    assert.deepEqual(reconciliation.filterRecordsByStory(doc, 'story-b').map(record => record.id).sort(), [factB.id, gateB.id].sort());
    assert.equal(reconciliation.filterRecordsByStory(doc, 'story-a', { includeGlobal: true }).some(record => record.id === globalFact.id), true);
    assert.equal(reconciliation.filterRecordsByStory(doc, 'story-a', { includeGlobal: false }).some(record => record.id === globalFact.id), false);
    assert.equal(reconciliation.searchStoryRecords(doc, 'story-a', 'North Gate').some(record => record.id === factB.id), false);
    assert.equal(reconciliation.getStoryWkwRecords(doc, 'story-a').some(record => record.id === factB.id), false);
    assert.equal(reconciliation.getStoryScenes(doc, 'story-a').some(record => record.id === factB.id), false);
    assert.equal(reconciliation.getStoryTimeline(doc, 'story-a').entries.some(entry => entry.recordId === factB.id), false);
    const context = reconciliation.buildStoryCharacterContext(doc, 'story-a', { id: null, name: 'Probe' }, { includeGlobal: false, includeObjectiveCanon: true });
    assert.equal(context.objectiveCanon.some(entry => entry.recordId === factB.id), false);
    assert.equal(context.objectiveCanon.some(entry => entry.recordId === globalFact.id), false);
    const report = reconciliation.verifyStoryIsolation(doc, 'story-a', { otherStoryIds: ['story-b'] });
    assert.equal(report.ok, true);
    assert.equal(report.leaks.length, 0);
    assert.equal(report.invalidScopeRecordIds.includes(invalidScope.id), true);

    const invalidReconcile = reconciliation.reconcileRecord(doc, {
        recordId: invalidScope.id,
        operation: 'update',
        proposed: { statement: 'Changed' },
        evidence: makeEvidence('m_invalid', 'Changed'),
        actor: 'system',
        now: NOW + 1000,
    });
    assert.equal(invalidReconcile.result.decision, 'invalid_story_scope');
    assert.equal(invalidReconcile.result.applied, false);
    assert.equal(getRecordById(invalidReconcile.doc, invalidScope.id).statement, 'Unscoped fact');

    const blockedShare = reconciliation.shareRecordToGlobal(doc, {
        recordId: factA.id,
        actor: 'system',
        reason: 'automatic promotion attempt',
        now: NOW + 2000,
    });
    assert.equal(blockedShare.result.decision, 'explicit_user_action_required');
    assert.equal(blockedShare.result.applied, false);
    assert.equal(reconciliation.getRecordStoryScope(getRecordById(blockedShare.doc, factA.id)).visibility, 'story');

    const shared = reconciliation.shareRecordToGlobal(doc, {
        recordId: factA.id,
        actor: 'user',
        reason: 'explicitly shared',
        now: NOW + 3000,
    });
    doc = shared.doc;
    assert.equal(shared.result.applied, true);
    assert.equal(reconciliation.getRecordStoryScope(getRecordById(doc, factA.id)).visibility, 'global');
    assert.equal(reconciliation.filterRecordsByStory(doc, 'story-b', { includeGlobal: true }).some(record => record.id === factA.id), true);

    const blockedCopy = reconciliation.copyRecordToStory(doc, {
        recordId: factB.id,
        targetStoryId: 'story-a',
        actor: 'system',
        now: NOW + 4000,
    });
    assert.equal(blockedCopy.result.decision, 'explicit_user_action_required');
    assert.equal(blockedCopy.result.applied, false);

    const copied = reconciliation.copyRecordToStory(doc, {
        recordId: factB.id,
        targetStoryId: 'story-a',
        actor: 'user',
        reason: 'explicit copy',
        now: NOW + 5000,
    });
    doc = copied.doc;
    assert.equal(copied.result.decision, 'copied_to_story');
    assert.equal(copied.result.applied, true);
    const copyId = copied.result.affectedRecords.find(record => record.recordId !== factB.id).recordId;
    const copy = getRecordById(doc, copyId);
    assert.equal(copy.id !== factB.id, true);
    assert.equal(reconciliation.getRecordStoryScope(copy).storyId, 'story-a');
    assert.equal(getRecordById(doc, factB.id).scope.id, 'story-b');
    assert.equal(validateCanonicalDocument(doc).ok, true);
    await kernel.dispose();
});

test('reconciliation retries are idempotent and do not duplicate records or revisions', async () => {
    const { kernel, canonical, reconciliation } = await createServices();
    const fact = makeFact(canonical, {
        id: 'fact_retry',
        statement: 'The gate is open',
        evidence: makeEvidence('m1', 'The gate is open'),
    });
    const doc = createCanonicalDocument({ records: [fact] }, { now: NOW });
    const params = {
        recordId: fact.id,
        operation: 'update',
        proposed: { statement: 'The gate is closed' },
        evidence: makeEvidence('m2', 'The gate is closed', { confidence: 0.95 }),
        reason: 'retry test',
        actor: 'system',
        now: NOW + 1000,
    };
    const first = reconciliation.reconcileRecord(doc, params);
    const second = reconciliation.reconcileRecord(first.doc, params);
    assert.equal(first.result.applied, true);
    assert.equal(second.result.retried, true);
    assert.equal(second.result.applied, false);
    assert.equal(second.result.decisionId, first.result.decisionId);
    assert.equal(getRecordById(second.doc, fact.id).revision.number, 2);
    assert.equal(getRecordById(second.doc, fact.id).extensions.reconciliation.decisions.length, 1);
    assert.equal(getRecordById(second.doc, fact.id).statement, 'The gate is closed');
    assert.equal(validateCanonicalDocument(second.doc).ok, true);
    await kernel.dispose();
});

test('reconciliation module preserves pipeline API and exposes canonical reconciliation methods', async () => {
    const { kernel, reconciliation } = await createServices();
    assert.equal(typeof reconciliation.registerStrategy, 'function');
    assert.equal(typeof reconciliation.reconcile, 'function');
    assert.equal(typeof reconciliation.reconcileRecord, 'function');
    assert.equal(typeof reconciliation.reconcileDisclosure, 'function');
    assert.equal(typeof reconciliation.reconcileDuplicateEntities, 'function');
    assert.equal(typeof reconciliation.verifyStoryIsolation, 'function');
    assert.equal(typeof reconciliation.shareRecordToGlobal, 'function');
    await kernel.dispose();
});
