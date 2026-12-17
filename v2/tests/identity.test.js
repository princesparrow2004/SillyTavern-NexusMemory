import test from 'node:test';
import assert from 'node:assert/strict';
import { NexusKernel } from '../core/kernel.js';
import { createLogger } from '../core/logger.js';
import { ErrorCodes } from '../core/errors.js';
import {
    createCanonicalDocument,
    createCanonicalModelModule,
    getRecordById,
    validateCanonicalDocument,
} from '../domain/canonical/index.js';
import {
    ENTITY_TYPES,
    createEntity,
    createEntityIdentityModule,
    normalizeEntityType,
    classifyEntity,
    updateEntityClassification,
    getEntityIdentityProfile,
    normalizeMention,
    buildEntityIndex,
    resolveMention,
    resolveMentionForCharacter,
    detectDuplicateEntities,
    resolveEntityDuplicates,
    resolveScenePresence,
    isPhysicallyPresent,
    recordKnownName,
    getKnownNamesForCharacter,
    getKnownNamesForEntity,
    mergeEntities,
    unmergeEntity,
    resolveEntityId,
    getEntity,
    listEntityRedirects,
    getMergeHistory,
} from '../domain/identity/index.js';

const NOW = Date.UTC(2026, 0, 1, 0, 0, 0);
const silentLogger = () => createLogger({ name: 'identity-test', level: 'silent' });

test('entity types include all nine explicit classifications and preserve custom labels', () => {
    assert.deepEqual([...ENTITY_TYPES], [
        'character',
        'location',
        'organisation',
        'item',
        'creature',
        'concept',
        'event',
        'system',
        'custom',
    ]);
    assert.equal(normalizeEntityType('Location').entityType, 'location');
    assert.equal(normalizeEntityType('organization').entityType, 'organisation');
    assert.equal(normalizeEntityType('Organisation').entityType, 'organisation');
    const custom = normalizeEntityType('Deity');
    assert.equal(custom.entityType, 'custom');
    assert.equal(custom.classification.label, 'Deity');
    assert.equal(custom.classification.metadata.originalEntityType, 'Deity');
    assert.equal(normalizeMention('The North Gate!'), 'north gate');
    assert.equal(normalizeMention("North Gate's entrance"), 'north gate entrance');
});

test('acceptance: North Gate is classified as a Location, not Character or generic entity', () => {
    const inferred = classifyEntity({ name: 'North Gate' });
    assert.equal(inferred.entityType, 'location');
    assert.equal(inferred.classification.source, 'inferred');
    assert.equal(inferred.classification.confidence >= 0.5, true);
    assert.notEqual(inferred.entityType, 'character');
    assert.notEqual(inferred.entityType, 'custom');

    const entity = createEntity({ name: 'North Gate' }, { now: NOW });
    assert.equal(entity.type, 'entity');
    assert.equal(entity.entityType, 'location');
    assert.equal(entity.classification.label, 'Location');
    assert.equal(validateCanonicalDocument(createCanonicalDocument({ records: [entity] }, { now: NOW })).ok, true);

    const described = createEntity({ name: 'North Gate', description: 'A fortified gate on the northern wall' }, { now: NOW });
    assert.equal(described.entityType, 'location');
});

test('classification infers the remaining explicit entity types and preserves user overrides', () => {
    assert.equal(createEntity({ name: 'Alice', description: 'A young woman and knight' }, { now: NOW }).entityType, 'character');
    assert.equal(createEntity({ name: 'Thieves Guild' }, { now: NOW }).entityType, 'organisation');
    assert.equal(createEntity({ name: 'Sun Blade' }, { now: NOW }).entityType, 'item');
    assert.equal(createEntity({ name: 'Shadow Dragon' }, { now: NOW }).entityType, 'creature');
    assert.equal(createEntity({ name: 'Prophecy of Ash' }, { now: NOW }).entityType, 'concept');
    assert.equal(createEntity({ name: 'The Great War' }, { now: NOW }).entityType, 'event');
    assert.equal(createEntity({ name: 'Arcane System' }, { now: NOW }).entityType, 'system');

    const custom = createEntity({ name: 'The Veil', entityType: 'Deity' }, { now: NOW });
    assert.equal(custom.entityType, 'custom');
    assert.equal(custom.classification.label, 'Deity');
    assert.equal(custom.classification.source, 'explicit');

    const userClassified = updateEntityClassification(custom, 'Location', { source: 'user', label: 'Sacred Place', now: NOW + 1000 });
    assert.equal(userClassified.entityType, 'location');
    assert.equal(userClassified.classification.source, 'user');
    assert.equal(userClassified.classification.label, 'Sacred Place');
    assert.equal(classifyEntity(userClassified, { force: false }).entityType, 'location');
    assert.equal(classifyEntity(userClassified, { force: false }).classification.source, 'user');

    const preserved = createEntity({ name: 'The Veil', entityType: 'Fortification', classification: { source: 'user' } }, { now: NOW });
    assert.equal(preserved.entityType, 'custom');
    assert.equal(preserved.classification.label, 'Fortification');
    assert.equal(classifyEntity(preserved).classification.label, 'Fortification');
});

test('aliases, titles, pronouns and references resolve without merging unrelated entities', () => {
    const northGate = createEntity({
        name: 'North Gate',
        aliases: ['The Northern Gate', 'Old Gate'],
        titles: ['Gate of the North'],
        pronouns: ['it'],
        references: ['the old entrance'],
    }, { now: NOW });
    const alice = createEntity({
        name: 'Alice',
        description: 'A young woman and knight',
        aliases: ['Ali'],
        titles: ['Lady of Ash'],
        pronouns: ['she/her', 'her'],
        references: ['the knight'],
    }, { now: NOW });
    const bob = createEntity({ name: 'Bob', description: 'A man and merchant', pronouns: ['he/him'] }, { now: NOW });
    const carol = createEntity({ name: 'Carol', description: 'A woman and healer', pronouns: ['she/her'] }, { now: NOW });
    const index = buildEntityIndex([northGate, alice, bob, carol]);

    const byName = resolveMention(index, 'North Gate');
    assert.equal(byName.status, 'resolved');
    assert.equal(byName.entityId, northGate.id);
    assert.equal(byName.matchedKind, 'name');
    assert.equal(byName.presenceProof, false);

    const byAlias = resolveMention(index, 'the northern gate');
    assert.equal(byAlias.status, 'resolved');
    assert.equal(byAlias.entityId, northGate.id);
    assert.equal(byAlias.matchedKind, 'alias');

    const byTitle = resolveMention(index, 'Gate of the North');
    assert.equal(byTitle.status, 'resolved');
    assert.equal(byTitle.entityId, northGate.id);
    assert.equal(byTitle.matchedKind, 'title');

    const byReference = resolveMention(index, 'the old entrance');
    assert.equal(byReference.status, 'resolved');
    assert.equal(byReference.entityId, northGate.id);
    assert.equal(byReference.matchedKind, 'reference');

    const pronoun = resolveMention(index, 'she', { contextEntityIds: [alice.id] });
    assert.equal(pronoun.status, 'resolved');
    assert.equal(pronoun.entityId, alice.id);
    assert.equal(pronoun.matchedKind, 'pronoun');
    assert.equal(pronoun.confidence < 0.5, true);

    const ambiguousPronoun = resolveMention(index, 'she', { contextEntityIds: [alice.id, carol.id] });
    assert.equal(ambiguousPronoun.status, 'ambiguous');
    assert.equal(ambiguousPronoun.candidates.length, 2);

    const contextOnly = resolveMention(index, 'they', { contextEntityIds: [bob.id] });
    assert.equal(contextOnly.status, 'resolved');
    assert.equal(contextOnly.entityId, bob.id);
    assert.equal(contextOnly.matchedKind, 'pronoun_context');

    const unresolved = resolveMention(index, 'the unknown stranger');
    assert.equal(unresolved.status, 'unresolved');
    assert.equal(unresolved.entityId, null);

    const twinA = createEntity({ name: 'Twin' }, { now: NOW });
    const twinB = createEntity({ name: 'Twin' }, { now: NOW });
    const ambiguousName = resolveMention([twinA, twinB], 'Twin');
    assert.equal(ambiguousName.status, 'ambiguous');
    assert.equal(ambiguousName.candidates.length, 2);
    assert.equal(ambiguousName.entityId, null);
});

test('character-known names are distinct from canonical identity and do not leak to other characters', () => {
    const northGate = createEntity({ name: 'North Gate' }, { now: NOW });
    const alice = createEntity({ name: 'Alice', description: 'A young woman and knight' }, { now: NOW });
    const bob = createEntity({ name: 'Bob', description: 'A man and merchant' }, { now: NOW });
    let doc = createCanonicalDocument({ records: [northGate, alice, bob] }, { now: NOW });
    doc = recordKnownName(doc, { characterId: alice.id, entityId: northGate.id, name: 'The Black Arch', now: NOW + 1000 });
    assert.equal(validateCanonicalDocument(doc).ok, true);

    const aliceNames = getKnownNamesForCharacter(doc, alice.id);
    assert.equal(aliceNames.length, 1);
    assert.equal(aliceNames[0].name, 'The Black Arch');
    assert.equal(aliceNames[0].entityId, northGate.id);
    assert.equal(getKnownNamesForEntity(doc, northGate.id).length, 1);
    assert.equal(getKnownNamesForCharacter(doc, bob.id).length, 0);

    const aliceResolved = resolveMentionForCharacter(doc, 'The Black Arch', alice.id);
    assert.equal(aliceResolved.status, 'resolved');
    assert.equal(aliceResolved.entityId, northGate.id);
    assert.equal(aliceResolved.matchedKind, 'known_name');
    assert.equal(aliceResolved.resolvedBy, 'character_knowledge');
    assert.equal(aliceResolved.characterKnowsName, true);

    const bobResolved = resolveMentionForCharacter(doc, 'The Black Arch', bob.id);
    assert.equal(bobResolved.status, 'unresolved');
    assert.equal(bobResolved.entityId, null);

    const bobCanonical = resolveMentionForCharacter(doc, 'North Gate', bob.id);
    assert.equal(bobCanonical.status, 'resolved');
    assert.equal(bobCanonical.entityId, northGate.id);
    assert.equal(bobCanonical.resolvedBy, 'canonical');
    assert.equal(bobCanonical.characterKnowsName, false);

    const aliceCanonical = resolveMentionForCharacter(doc, 'North Gate', alice.id);
    assert.equal(aliceCanonical.status, 'resolved');
    assert.equal(aliceCanonical.characterKnowsName, true);
});

test('duplicate detection and confidence-based resolution separate auto-merges from review candidates', () => {
    const northGateA = createEntity({ name: 'North Gate', aliases: ['Northern Gate'] }, { now: NOW });
    const northGateB = createEntity({ name: 'The North Gate', aliases: ['North Gate'] }, { now: NOW });
    const bob = createEntity({ name: 'Bob', description: 'A man and merchant' }, { now: NOW });
    const candidates = detectDuplicateEntities([northGateA, northGateB, bob], { threshold: 0.75 });
    const pair = candidates.find(candidate => [candidate.aId, candidate.bId].includes(northGateA.id) && [candidate.aId, candidate.bId].includes(northGateB.id));
    assert.ok(pair);
    assert.equal(pair.score >= 0.9, true);
    assert.equal(pair.sameType, true);
    assert.equal(pair.typeConflict, false);
    assert.equal(pair.reasons.some(reason => reason.startsWith('exact-name-match')), true);

    const resolution = resolveEntityDuplicates([northGateA, northGateB, bob], { manualThreshold: 0.75, autoMergeThreshold: 0.9 });
    assert.equal(resolution.autoMerges.length, 1);
    assert.equal(resolution.reviewCandidates.length, 0);

    const northGateItem = createEntity({ name: 'North Gate', entityType: 'Item' }, { now: NOW });
    const conflictCandidates = detectDuplicateEntities([northGateA, northGateItem], { threshold: 0.7 });
    assert.equal(conflictCandidates.length, 1);
    assert.equal(conflictCandidates[0].typeConflict, true);
    const conflictResolution = resolveEntityDuplicates([northGateA, northGateItem], { manualThreshold: 0.7, autoMergeThreshold: 0.9 });
    assert.equal(conflictResolution.autoMerges.length, 0);
    assert.equal(conflictResolution.reviewCandidates.length, 1);
});

test('merging preserves stable IDs, custom data, user classification, redirects and merge history', () => {
    const source = createEntity({
        name: 'North Gate',
        aliases: ['Old Gate'],
        attributes: { defenses: 'strong', shared: 'source' },
        extensions: { custom: 'source' },
        classification: { source: 'inferred', confidence: 0.8, label: 'Location' },
    }, { now: NOW });
    const target = createEntity({
        name: 'The Northern Gate',
        entityType: 'Location',
        aliases: ['North Gate'],
        attributes: { region: 'north', shared: 'target' },
        extensions: { custom: 'target' },
        classification: { source: 'user', confidence: 1, label: 'Fortified Gate' },
    }, { now: NOW });
    const doc = createCanonicalDocument({ records: [source, target] }, { now: NOW });
    const merged = mergeEntities(doc, source.id, target.id, { now: NOW + 1000, reason: 'duplicate', mergedBy: 'user', confidence: 0.95 });
    assert.equal(validateCanonicalDocument(merged).ok, true);
    assert.equal(resolveEntityId(merged, source.id), target.id);
    const targetAfter = getEntity(merged, target.id);
    assert.equal(targetAfter.id, target.id);
    assert.equal(targetAfter.name, 'The Northern Gate');
    assert.equal(targetAfter.aliases.includes('North Gate'), true);
    assert.equal(targetAfter.aliases.includes('Old Gate'), true);
    assert.equal(targetAfter.attributes.defenses, 'strong');
    assert.equal(targetAfter.attributes.region, 'north');
    assert.equal(targetAfter.attributes.shared, 'target');
    assert.equal(targetAfter.extensions.custom, 'target');
    assert.equal(targetAfter.classification.source, 'user');
    assert.equal(targetAfter.classification.label, 'Fortified Gate');
    const sourceRecord = getRecordById(merged, source.id);
    assert.equal(sourceRecord.lifecycle.status, 'superseded');
    assert.equal(sourceRecord.lifecycle.supersededBy, target.id);
    assert.equal(listEntityRedirects(merged).length, 1);
    assert.equal(listEntityRedirects(merged)[0].sourceId, source.id);
    assert.equal(listEntityRedirects(merged)[0].targetId, target.id);
    const history = getMergeHistory(merged, source.id);
    assert.equal(history.length, 1);
    assert.equal(history[0].sourceSnapshot.id, source.id);
    assert.equal(history[0].targetBefore.id, target.id);

    const unmerged = unmergeEntity(merged, source.id, { now: NOW + 2000, reason: 'mistake', restoredBy: 'user' });
    assert.equal(validateCanonicalDocument(unmerged).ok, true);
    assert.equal(resolveEntityId(unmerged, source.id), source.id);
    assert.equal(getEntity(unmerged, source.id).name, 'North Gate');
    assert.equal(getEntity(unmerged, source.id).attributes.shared, 'source');
    assert.equal(getEntity(unmerged, source.id).extensions.custom, 'source');
    assert.equal(getEntity(unmerged, target.id).name, 'The Northern Gate');
    assert.equal(getEntity(unmerged, target.id).aliases.includes('Old Gate'), false);
    assert.equal(getEntity(unmerged, target.id).attributes.shared, 'target');
    assert.equal(listEntityRedirects(unmerged).length, 0);
    assert.equal(getMergeHistory(unmerged, source.id)[0].revertedAt !== undefined, true);

    const defaultTarget = createEntity({ name: 'Mystery' }, { now: NOW });
    const customSource = createEntity({ name: 'The Veil', entityType: 'Deity', classification: { source: 'user' } }, { now: NOW });
    const customDoc = createCanonicalDocument({ records: [defaultTarget, customSource] }, { now: NOW });
    const customMerged = mergeEntities(customDoc, customSource.id, defaultTarget.id, { now: NOW + 1000, reason: 'same entity' });
    const adopted = getEntity(customMerged, defaultTarget.id);
    assert.equal(adopted.entityType, 'custom');
    assert.equal(adopted.classification.label, 'Deity');
    assert.equal(adopted.classification.source, 'user');
});

test('a mere name mention never proves physical presence', () => {
    const northGate = createEntity({ name: 'North Gate' }, { now: NOW });
    const alice = createEntity({ name: 'Alice', description: 'A young woman and knight' }, { now: NOW });
    const doc = createCanonicalDocument({ records: [northGate, alice] }, { now: NOW });
    const mention = resolveMention(doc, 'North Gate');
    assert.equal(mention.status, 'resolved');
    assert.equal(mention.entityId, northGate.id);
    assert.equal(mention.presenceProof, false);
    const scene = resolveScenePresence(doc, { mentions: ['North Gate'], explicitPresenceIds: [alice.id] });
    assert.deepEqual(scene.presentEntityIds, [alice.id]);
    assert.deepEqual(scene.mentionedEntityIds, [northGate.id]);
    assert.equal(scene.presenceInferredFromMentions, false);
    assert.equal(scene.mentions[0].presenceProof, false);
    assert.equal(isPhysicallyPresent(northGate.id, { explicitPresenceIds: [alice.id] }), false);
    assert.equal(isPhysicallyPresent(alice.id, { explicitPresenceIds: [alice.id] }), true);
});

test('entity identity module registers its service in the kernel', async () => {
    const kernel = new NexusKernel({ logger: silentLogger() });
    kernel.register(createCanonicalModelModule());
    kernel.register(createEntityIdentityModule());
    await kernel.boot();
    const service = kernel.getService('domain.identity');
    assert.equal(service.ENTITY_TYPES.length, 9);
    assert.equal(typeof service.createEntity, 'function');
    assert.equal(typeof service.resolveMention, 'function');
    assert.equal(typeof service.mergeEntities, 'function');
    const entity = service.createEntity({ name: 'North Gate' }, { now: NOW });
    assert.equal(entity.entityType, 'location');
    await kernel.dispose();
});
