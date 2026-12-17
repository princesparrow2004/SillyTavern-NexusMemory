import { ErrorCodes, NexusError } from '../../core/errors.js';
import { deepClone, deepMerge, isPlainObject } from '../../core/validation.js';
import { getRecordById, normalizeCanonicalDocument, updateRecord } from '../canonical/model.js';
import { normalizeMention } from './classification.js';

function isoNow(now) {
    const value = Number.isFinite(now) ? now : Date.now();
    return new Date(value).toISOString();
}

function uniqueNames(values) {
    const seen = new Set();
    const out = [];
    for (const value of values) {
        const text = String(value ?? '').trim();
        if (!text) continue;
        const key = normalizeMention(text);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push(text);
    }
    return out;
}

function getIdentityState(doc) {
    const extensions = isPlainObject(doc?.extensions) ? doc.extensions : {};
    const identity = isPlainObject(extensions.identity) ? extensions.identity : {};
    return {
        redirects: isPlainObject(identity.redirects) ? identity.redirects : {},
        mergeHistory: Array.isArray(identity.mergeHistory) ? identity.mergeHistory : [],
    };
}

function chooseClassification(target, source) {
    const targetClass = isPlainObject(target.classification) ? target.classification : {};
    const sourceClass = isPlainObject(source.classification) ? source.classification : {};
    if (['user', 'explicit'].includes(targetClass.source)) {
        return { entityType: target.entityType, classification: targetClass };
    }
    if (['user', 'explicit'].includes(sourceClass.source)) {
        return { entityType: source.entityType, classification: sourceClass };
    }
    if ((!target.entityType || target.entityType === 'custom') && source.entityType && source.entityType !== 'custom') {
        return { entityType: source.entityType, classification: sourceClass };
    }
    return { entityType: target.entityType, classification: targetClass };
}

export function resolveEntityId(doc, id, { maxHops = 20 } = {}) {
    if (typeof id !== 'string' || !id) return id;
    const { redirects } = getIdentityState(doc);
    let current = id;
    const seen = new Set();
    for (let hop = 0; hop < maxHops; hop++) {
        if (seen.has(current)) {
            throw new NexusError(`Entity redirect cycle detected at "${current}"`, {
                code: ErrorCodes.LIFECYCLE_ERROR,
                details: { entityId: current },
            });
        }
        seen.add(current);
        const entry = redirects[current];
        const target = typeof entry === 'string' ? entry : entry?.targetId;
        if (!target) return current;
        current = target;
    }
    throw new NexusError(`Entity redirect chain for "${id}" exceeded ${maxHops} hops`, {
        code: ErrorCodes.LIFECYCLE_ERROR,
        details: { entityId: id },
    });
}

export function getEntity(doc, id) {
    const targetId = resolveEntityId(doc, id);
    const record = getRecordById(doc, targetId);
    return record && record.type === 'entity' ? record : null;
}

export function listEntityRedirects(doc) {
    const { redirects } = getIdentityState(doc);
    return Object.entries(redirects).map(([sourceId, entry]) => ({
        sourceId,
        targetId: typeof entry === 'string' ? entry : entry?.targetId,
        mergedAt: typeof entry === 'object' ? entry?.mergedAt ?? null : null,
        mergedBy: typeof entry === 'object' ? entry?.mergedBy ?? null : null,
        reason: typeof entry === 'object' ? entry?.reason ?? '' : '',
        confidence: typeof entry === 'object' && Number.isFinite(entry?.confidence) ? entry.confidence : null,
    }));
}

export function getMergeHistory(doc, entityId = null) {
    const { mergeHistory } = getIdentityState(doc);
    const entries = entityId
        ? mergeHistory.filter(entry => entry?.sourceId === entityId || entry?.targetId === entityId)
        : mergeHistory;
    return deepClone(entries);
}

export function mergeEntities(doc, sourceId, targetId, { now = Date.now(), reason = '', mergedBy = 'user', confidence = 1, preserveSourceAsRedirect = true } = {}) {
    const normalizedDoc = normalizeCanonicalDocument(doc, { now });
    const sourceResolved = resolveEntityId(normalizedDoc, sourceId);
    const targetResolved = resolveEntityId(normalizedDoc, targetId);
    if (sourceResolved === targetResolved) {
        throw new NexusError('Cannot merge an entity into itself', { code: ErrorCodes.VALIDATION_ERROR, details: { entityId: sourceResolved } });
    }
    const source = getRecordById(normalizedDoc, sourceResolved);
    const target = getRecordById(normalizedDoc, targetResolved);
    if (!source || source.type !== 'entity') {
        throw new NexusError(`Source entity "${sourceId}" was not found`, { code: ErrorCodes.VALIDATION_ERROR, details: { entityId: sourceId } });
    }
    if (!target || target.type !== 'entity') {
        throw new NexusError(`Target entity "${targetId}" was not found`, { code: ErrorCodes.VALIDATION_ERROR, details: { entityId: targetId } });
    }
    const timestamp = isoNow(now);
    const sourceSnapshot = deepClone(source);
    const targetBefore = deepClone(target);
    const classification = chooseClassification(target, source);
    const mergedAliases = uniqueNames([...(target.aliases || []), ...(source.aliases || []), source.name]);
    const mergedTitles = uniqueNames([...(target.titles || []), ...(source.titles || [])]);
    const mergedPronouns = uniqueNames([...(target.pronouns || []), ...(source.pronouns || [])]);
    const mergedReferences = uniqueNames([...(target.references || []), ...(source.references || [])]);
    const mergedAttributes = deepMerge(isPlainObject(source.attributes) ? source.attributes : {}, isPlainObject(target.attributes) ? target.attributes : {});
    const mergedMetadata = deepMerge(isPlainObject(source.metadata) ? source.metadata : {}, isPlainObject(target.metadata) ? target.metadata : {});
    const mergedExtensions = deepMerge(isPlainObject(source.extensions) ? source.extensions : {}, isPlainObject(target.extensions) ? target.extensions : {});
    const targetIdentity = isPlainObject(mergedExtensions.identity) ? mergedExtensions.identity : {};
    const targetHistory = Array.isArray(targetIdentity.mergeHistory) ? [...targetIdentity.mergeHistory] : [];
    targetHistory.push({
        sourceId: sourceResolved,
        sourceName: source.name,
        mergedAt: timestamp,
        mergedBy,
        reason,
        confidence,
    });
    mergedExtensions.identity = { ...targetIdentity, mergeHistory: targetHistory };
    const commitmentMap = new Map();
    for (const commitment of [...(target.commitments || []), ...(source.commitments || [])]) {
        if (isPlainObject(commitment) && typeof commitment.id === 'string' && !commitmentMap.has(commitment.id)) {
            commitmentMap.set(commitment.id, deepClone(commitment));
        }
    }
    const mergedCommitments = [...commitmentMap.values()];
    const mergedSourceEvidence = [...(target.sourceEvidence || []), ...(source.sourceEvidence || [])];
    const updatedTarget = updateRecord(target, {
        aliases: mergedAliases,
        titles: mergedTitles,
        pronouns: mergedPronouns,
        references: mergedReferences,
        entityType: classification.entityType,
        classification: classification.classification,
        description: target.description || source.description || '',
        attributes: mergedAttributes,
        metadata: mergedMetadata,
        extensions: mergedExtensions,
        commitments: mergedCommitments,
        sourceEvidence: mergedSourceEvidence,
    }, { now, reason: reason || 'merge entities', changedBy: mergedBy });
    const updatedSource = updateRecord(source, {
        lifecycle: {
            ...(isPlainObject(source.lifecycle) ? source.lifecycle : {}),
            status: 'superseded',
            supersededBy: targetResolved,
            changedAt: timestamp,
            changedBy: mergedBy,
            reason: reason || 'merged into another entity',
        },
    }, { now, reason: reason || 'merge entities', changedBy: mergedBy });

    normalizedDoc.records = normalizedDoc.records
        .map(record => {
            if (record.id === targetResolved) return updatedTarget;
            if (record.id === sourceResolved) return preserveSourceAsRedirect ? updatedSource : null;
            return record;
        })
        .filter(Boolean);

    const identity = isPlainObject(normalizedDoc.extensions.identity) ? normalizedDoc.extensions.identity : {};
    const redirects = isPlainObject(identity.redirects) ? { ...identity.redirects } : {};
    redirects[sourceResolved] = {
        targetId: targetResolved,
        mergedAt: timestamp,
        mergedBy,
        reason,
        confidence,
    };
    const mergeHistory = Array.isArray(identity.mergeHistory) ? [...identity.mergeHistory] : [];
    mergeHistory.push({
        sourceId: sourceResolved,
        targetId: targetResolved,
        mergedAt: timestamp,
        mergedBy,
        reason,
        confidence,
        sourceSnapshot,
        targetBefore,
    });
    normalizedDoc.extensions.identity = { ...identity, redirects, mergeHistory };
    return normalizeCanonicalDocument(normalizedDoc, { now });
}

export function unmergeEntity(doc, sourceId, { now = Date.now(), reason = '', restoredBy = 'user' } = {}) {
    const normalizedDoc = normalizeCanonicalDocument(doc, { now });
    const identity = isPlainObject(normalizedDoc.extensions.identity) ? normalizedDoc.extensions.identity : {};
    const mergeHistory = Array.isArray(identity.mergeHistory) ? [...identity.mergeHistory] : [];
    let index = -1;
    for (let i = mergeHistory.length - 1; i >= 0; i--) {
        if (mergeHistory[i]?.sourceId === sourceId && !mergeHistory[i]?.revertedAt) {
            index = i;
            break;
        }
    }
    if (index < 0) {
        throw new NexusError(`No active merge history found for entity "${sourceId}"`, {
            code: ErrorCodes.VALIDATION_ERROR,
            details: { entityId: sourceId },
        });
    }
    const entry = mergeHistory[index];
    if (!isPlainObject(entry.sourceSnapshot) || !isPlainObject(entry.targetBefore)) {
        throw new NexusError(`Merge history for entity "${sourceId}" cannot be restored`, {
            code: ErrorCodes.VALIDATION_ERROR,
            details: { entityId: sourceId },
        });
    }
    const sourceSnapshot = deepClone(entry.sourceSnapshot);
    const targetBefore = deepClone(entry.targetBefore);
    normalizedDoc.records = normalizedDoc.records.filter(record => record.id !== sourceSnapshot.id && record.id !== targetBefore.id);
    normalizedDoc.records.push(sourceSnapshot, targetBefore);
    const redirects = isPlainObject(identity.redirects) ? { ...identity.redirects } : {};
    delete redirects[sourceId];
    mergeHistory[index] = {
        ...entry,
        revertedAt: isoNow(now),
        revertedBy: restoredBy,
        revertReason: reason,
    };
    normalizedDoc.extensions.identity = { ...identity, redirects, mergeHistory };
    return normalizeCanonicalDocument(normalizedDoc, { now });
}
