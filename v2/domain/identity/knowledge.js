import { ErrorCodes, NexusError } from '../../core/errors.js';
import { isPlainObject } from '../../core/validation.js';
import { createRecord, getRecordById, normalizeCanonicalDocument, stableId, upsertRecord } from '../canonical/model.js';
import { normalizeMention } from './classification.js';
import { resolveEntityId } from './merge.js';

export function recordKnownName(doc, { characterId, entityId, name, confidence = 1, sourceEvidence = [], now = Date.now(), metadata = {} } = {}) {
    if (!isPlainObject(doc)) throw new NexusError('Document must be a plain object', { code: ErrorCodes.VALIDATION_ERROR });
    if (typeof characterId !== 'string' || !characterId.trim()) throw new NexusError('characterId is required', { code: ErrorCodes.VALIDATION_ERROR });
    if (typeof entityId !== 'string' || !entityId.trim()) throw new NexusError('entityId is required', { code: ErrorCodes.VALIDATION_ERROR });
    if (typeof name !== 'string' || !name.trim()) throw new NexusError('Known name is required', { code: ErrorCodes.VALIDATION_ERROR });
    const normalizedDoc = normalizeCanonicalDocument(doc, { now });
    const resolvedCharacter = resolveEntityId(normalizedDoc, characterId);
    const resolvedEntity = resolveEntityId(normalizedDoc, entityId);
    const character = getRecordById(normalizedDoc, resolvedCharacter);
    const entity = getRecordById(normalizedDoc, resolvedEntity);
    if (!character || character.type !== 'entity') {
        throw new NexusError(`Character entity "${characterId}" was not found`, { code: ErrorCodes.VALIDATION_ERROR, details: { characterId } });
    }
    if (!entity || entity.type !== 'entity') {
        throw new NexusError(`Target entity "${entityId}" was not found`, { code: ErrorCodes.VALIDATION_ERROR, details: { entityId } });
    }
    const normalizedName = normalizeMention(name);
    const claimId = stableId('knowledge_claim', `known_name:${resolvedCharacter}:${resolvedEntity}:${normalizedName}`);
    const record = createRecord('knowledge_claim', {
        id: claimId,
        claim: name.trim(),
        subjectId: resolvedEntity,
        holderId: resolvedCharacter,
        knowledgeState: 'known',
        truthStatus: 'true',
        confidence,
        sourceEvidence,
        metadata,
        extensions: {
            knowledgeKind: 'entity_name',
            entityId: resolvedEntity,
            name: name.trim(),
            normalizedName,
        },
    }, { now });
    return upsertRecord(normalizedDoc, record, { now });
}

export function getKnownNamesForCharacter(doc, characterId, entityId = null) {
    if (!isPlainObject(doc) || !Array.isArray(doc.records)) return [];
    const resolvedCharacter = resolveEntityId(doc, characterId);
    const resolvedEntity = entityId ? resolveEntityId(doc, entityId) : null;
    return doc.records
        .filter(record => record?.type === 'knowledge_claim'
            && record.holderId === resolvedCharacter
            && record.extensions?.knowledgeKind === 'entity_name'
            && (!resolvedEntity || resolveEntityId(doc, record.subjectId) === resolvedEntity))
        .map(record => {
            const name = record.extensions?.name || record.claim;
            return {
                entityId: resolveEntityId(doc, record.subjectId),
                name,
                claimId: record.id,
                confidence: record.confidence,
                knowledgeState: record.knowledgeState,
                normalizedName: record.extensions?.normalizedName || normalizeMention(name),
            };
        });
}

export function getKnownNamesForEntity(doc, entityId) {
    if (!isPlainObject(doc) || !Array.isArray(doc.records)) return [];
    const resolvedEntity = resolveEntityId(doc, entityId);
    return doc.records
        .filter(record => record?.type === 'knowledge_claim'
            && resolveEntityId(doc, record.subjectId) === resolvedEntity
            && record.extensions?.knowledgeKind === 'entity_name')
        .map(record => {
            const name = record.extensions?.name || record.claim;
            return {
                characterId: resolveEntityId(doc, record.holderId),
                name,
                claimId: record.id,
                confidence: record.confidence,
                knowledgeState: record.knowledgeState,
                normalizedName: record.extensions?.normalizedName || normalizeMention(name),
            };
        });
}
