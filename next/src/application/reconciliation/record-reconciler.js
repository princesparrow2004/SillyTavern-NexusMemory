import { validateMemoryDocument, validateMemoryRecord } from '../../domain/memory-document.js';
import { TemporalReconciler, normalizeTemporalValidity } from './temporal-reconciler.js';

function clone(value) {
    return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
}

function normalize(value) {
    return String(value ?? '').normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ').trim();
}

function stableContent(record) {
    return normalize(typeof record.content === 'string' ? record.content : JSON.stringify(record.content ?? {}));
}

function identityNames(record) {
    return [...new Set([record.title, ...(Array.isArray(record.metadata?.aliases) ? record.metadata.aliases : [])]
        .map(value => normalize(value).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()).filter(Boolean))];
}

function sharesUnambiguousNamePart(left, right) {
    const a = normalize(left).replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(/\s+/).filter(Boolean);
    const b = normalize(right).replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(/\s+/).filter(Boolean);
    if (!a.length || !b.length) return false;
    if (a.join(' ') === b.join(' ')) return true;
    return (a.length === 1 && b.length > 1 && a[0] === b[0])
        || (b.length === 1 && a.length > 1 && b[0] === a[0]);
}

function sameKnowledgeBoundary(a, b) {
    const left = a.knowledge || {};
    const right = b.knowledge || {};
    if (left.visibility !== right.visibility) return false;
    const leftKnown = [...(left.knownBy || [])].map(String).sort().join('|');
    const rightKnown = [...(right.knownBy || [])].map(String).sort().join('|');
    const leftDenied = [...(left.notKnownBy || [])].map(String).sort().join('|');
    const rightDenied = [...(right.notKnownBy || [])].map(String).sort().join('|');
    return leftKnown === rightKnown && leftDenied === rightDenied;
}

function exactDuplicate(a, b) {
    return a.type === b.type
        && normalize(a.title) === normalize(b.title)
        && stableContent(a) === stableContent(b)
        && sameKnowledgeBoundary(a, b);
}

function claimKey(record) {
    const explicit = record.metadata?.claimKey;
    if (explicit) return normalize(explicit);
    const subject = record.metadata?.subjectId || record.metadata?.subject;
    const property = record.metadata?.property || record.metadata?.attribute;
    if (subject && property) return [record.type, normalize(subject), normalize(property)].join(':');
    return '';
}

function mergeEvidence(existing, incoming) {
    const merged = [...(existing || [])];
    const seen = new Set(merged.map(item => JSON.stringify(item)));
    for (const item of incoming || []) {
        const key = JSON.stringify(item);
        if (!seen.has(key)) {
            seen.add(key);
            merged.push(clone(item));
        }
    }
    return merged;
}

function stableHash(value) {
    let hash = 2166136261;
    const text = String(value);
    for (let index = 0; index < text.length; index += 1) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16);
}

function canUpdateField(existing, field, settings) {
    if (settings.preserveManualEdits !== false && existing.protection?.manual) return false;
    if (settings.protectPinnedCanon !== false && existing.protection?.pinned) return false;
    if (existing.protection?.lockedFields?.includes(field)) return false;
    return true;
}

export class RecordReconciler {
    constructor({ now = () => Date.now(), temporalReconciler = new TemporalReconciler() } = {}) {
        this.now = now;
        this.temporalReconciler = temporalReconciler;
    }

    reconcile(document, candidates, settings = {}) {
        validateMemoryDocument(document);
        const result = clone(document);
        const config = settings.reconciliation || settings;
        const stats = { created: 0, merged: 0, unchanged: 0, conflicts: 0, rejected: 0 };
        const conflicts = [];
        if (config.automatic === false) {
            return { document: result, stats, conflicts, pending: clone(candidates || []) };
        }

        for (const rawCandidate of Array.isArray(candidates) ? candidates : []) {
            let candidate;
            try {
                candidate = clone(rawCandidate);
                candidate.temporalValidity = normalizeTemporalValidity(candidate.temporalValidity);
                validateMemoryRecord(candidate, result.scope);
            } catch {
                stats.rejected += 1;
                continue;
            }
            const existingById = result.records.find(record => record.id === candidate.id);
            if (existingById) {
                if (exactDuplicate(existingById, candidate)) {
                    const mergedEvidence = mergeEvidence(existingById.sourceEvidence, candidate.sourceEvidence);
                    const confidence = Math.max(existingById.confidence, candidate.confidence);
                    const changed = mergedEvidence.length !== existingById.sourceEvidence.length
                        || confidence !== existingById.confidence;
                    if (changed) {
                        existingById.sourceEvidence = mergedEvidence;
                        existingById.confidence = confidence;
                        existingById.updatedAt = this.now();
                        existingById.revision += 1;
                        stats.merged += 1;
                    } else stats.unchanged += 1;
                } else {
                    this._addConflict(result, conflicts, existingById, candidate, 'record-id-collision', stats);
                }
                continue;
            }

            const duplicate = result.records.find(record => exactDuplicate(record, candidate));
            if (duplicate) {
                const mergedEvidence = mergeEvidence(duplicate.sourceEvidence, candidate.sourceEvidence);
                const confidence = Math.max(duplicate.confidence, candidate.confidence);
                const changed = mergedEvidence.length !== duplicate.sourceEvidence.length
                    || confidence !== duplicate.confidence;
                if (changed) {
                    duplicate.sourceEvidence = mergedEvidence;
                    duplicate.confidence = confidence;
                    duplicate.updatedAt = this.now();
                    duplicate.revision += 1;
                    stats.merged += 1;
                } else stats.unchanged += 1;
                continue;
            }

            const key = claimKey(candidate);
            const conflicting = key
                ? result.records.find(record => claimKey(record) === key && !exactDuplicate(record, candidate)
                    && sameKnowledgeBoundary(record, candidate) && record.lifecycle === 'active')
                : null;
            if (conflicting) {
                let temporalDecision;
                try {
                    temporalDecision = this.temporalReconciler.compare(conflicting, candidate, config);
                } catch {
                    stats.rejected += 1;
                    continue;
                }
                if (temporalDecision.action === 'coexist') {
                    result.records.push(candidate);
                    stats.created += 1;
                    continue;
                }
                if (temporalDecision.action === 'close-existing') {
                    conflicting.temporalValidity = {
                        ...(conflicting.temporalValidity || {}),
                        validTo: temporalDecision.validTo,
                    };
                    conflicting.updatedAt = this.now();
                    conflicting.revision += 1;
                    stats.merged += 1;
                    result.records.push(candidate);
                    stats.created += 1;
                    continue;
                }
                this._addConflict(result, conflicts, conflicting, candidate, 'claim-value-conflict', stats);
                if (config.requireConfirmationForConflicts !== false) continue;
                if (!canUpdateField(conflicting, 'content', config)) continue;
                conflicting.lifecycle = 'superseded';
                conflicting.updatedAt = this.now();
                conflicting.revision += 1;
            }

            if (candidate.type === 'entity') {
                const matches = result.records.filter(record => record.type === 'entity'
                    && record.lifecycle === 'active'
                    && sameKnowledgeBoundary(record, candidate)
                    && identityNames(record).some(left => identityNames(candidate).some(right => sharesUnambiguousNamePart(left, right))));
                if (matches.length > 1) {
                    const fingerprint = ['ambiguous-entity-identity', candidate.id, ...matches.map(item => item.id).sort()].join('|');
                    const conflictId = 'conflict:' + stableHash(fingerprint);
                    const conflict = {
                        id: conflictId,
                        reason: 'ambiguous-entity-identity',
                        existingRecordId: matches[0].id,
                        incomingRecordId: candidate.id,
                        existingValue: clone(matches.map(item => ({ id: item.id, title: item.title }))),
                        incomingValue: clone(candidate.content),
                        candidateEntity: clone(candidate),
                        possibleEntityIds: matches.map(item => item.id),
                        createdAt: this.now(),
                        status: 'pending-review',
                    };
                    if (!(result.metadata.conflicts || []).some(item => item.id === conflictId)
                        && !conflicts.some(item => item.id === conflictId)) {
                        conflicts.push(conflict);
                        stats.conflicts += 1;
                    } else stats.unchanged += 1;
                    continue;
                }
                if (matches.length === 1 && canUpdateField(matches[0], 'metadata.aliases', config)) {
                    const canonical = matches[0];
                    const names = [...new Set([canonical.title, ...(canonical.metadata?.aliases || []), candidate.title, ...(candidate.metadata?.aliases || [])].filter(Boolean))];
                    const evidence = mergeEvidence(canonical.sourceEvidence, candidate.sourceEvidence);
                    const preferredTitle = String(candidate.title || '').trim().split(/\s+/).length
                        > String(canonical.title || '').trim().split(/\\s+/).length ? candidate.title : canonical.title;
                    const aliases = [...new Set(names.filter(name => normalize(name) !== normalize(preferredTitle)))];
                    const changed = evidence.length !== canonical.sourceEvidence.length
                        || JSON.stringify(aliases) !== JSON.stringify(canonical.metadata?.aliases || [])
                        || preferredTitle !== canonical.title;
                    if (changed) {
                        canonical.title = preferredTitle;
                        canonical.sourceEvidence = evidence;
                        canonical.metadata = { ...(canonical.metadata || {}), aliases };
                        canonical.updatedAt = this.now();
                        canonical.revision += 1;
                        stats.merged += 1;
                    } else stats.unchanged += 1;
                    continue;
                }
            }

            if (candidate.type === 'entity' && config.autoMergeEntities === true) {
                const rawThreshold = Number(config.duplicateThreshold);
                const threshold = Math.max(0, Math.min(1, Number.isFinite(rawThreshold) ? rawThreshold : 0.92));
                const entity = result.records.find(record => record.type === 'entity'
                    && sameKnowledgeBoundary(record, candidate)
                    && this._entitySimilarity(record, candidate) >= threshold);
                if (entity && canUpdateField(entity, 'metadata.aliases', config)) {
                    const mergedEvidence = mergeEvidence(entity.sourceEvidence, candidate.sourceEvidence);
                    const aliases = [...new Set([
                        ...(Array.isArray(entity.metadata?.aliases) ? entity.metadata.aliases : []),
                        candidate.title,
                        ...(Array.isArray(candidate.metadata?.aliases) ? candidate.metadata.aliases : []),
                    ])];
                    const aliasesChanged = JSON.stringify(aliases) !== JSON.stringify(entity.metadata?.aliases || []);
                    const evidenceChanged = mergedEvidence.length !== entity.sourceEvidence.length;
                    if (aliasesChanged || evidenceChanged) {
                        entity.sourceEvidence = mergedEvidence;
                        entity.metadata = { ...entity.metadata, aliases };
                        entity.updatedAt = this.now();
                        entity.revision += 1;
                        stats.merged += 1;
                    } else stats.unchanged += 1;
                    continue;
                }
            }

            result.records.push(clone(candidate));
            stats.created += 1;
        }

        if (conflicts.length) {
            result.metadata.conflicts = [
                ...(Array.isArray(result.metadata.conflicts) ? result.metadata.conflicts : []),
                ...conflicts.filter(conflict => !(result.metadata.conflicts || []).some(item => item.id === conflict.id)),
            ];
        }
        result.revision += stats.created + stats.merged + conflicts.length;
        result.updatedAt = this.now();
        validateMemoryDocument(result);
        return { document: result, stats, conflicts, pending: [] };
    }

    _addConflict(document, conflicts, existing, incoming, reason, stats) {
        const fingerprint = [existing.id, reason, stableContent(incoming), JSON.stringify(incoming.knowledge || {})].join('|');
        const conflict = this._conflict(existing, incoming, reason, 'conflict:' + stableHash(fingerprint));
        const alreadyExists = (document.metadata.conflicts || []).some(item => item.id === conflict.id);
        const alreadyAdded = conflicts.some(item => item.id === conflict.id);
        if (!alreadyExists && !alreadyAdded) {
            conflicts.push(conflict);
            stats.conflicts += 1;
        } else {
            stats.unchanged += 1;
        }
    }

    _entitySimilarity(a, b) {
        const left = new Set([a.title, ...(a.metadata?.aliases || [])].map(normalize).filter(Boolean));
        const right = new Set([b.title, ...(b.metadata?.aliases || [])].map(normalize).filter(Boolean));
        if (!left.size || !right.size) return 0;
        let intersection = 0;
        for (const item of left) if (right.has(item)) intersection += 1;
        return intersection / (left.size + right.size - intersection);
    }

    _conflict(existing, incoming, reason, id) {
        return {
            id: id || ('conflict:' + stableHash([existing.id, reason, stableContent(incoming)].join('|'))),
            reason,
            existingRecordId: existing.id,
            incomingRecordId: incoming.id,
            existingValue: clone(existing.content),
            incomingValue: clone(incoming.content),
            createdAt: this.now(),
            status: 'pending-review',
        };
    }
}
