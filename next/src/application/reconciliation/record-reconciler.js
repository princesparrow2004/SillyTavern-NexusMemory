import { validateMemoryDocument, validateMemoryRecord } from '../../domain/memory-document.js';

function clone(value) {
    return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
}

function normalize(value) {
    return String(value ?? '').normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ').trim();
}

function stableContent(record) {
    return normalize(typeof record.content === 'string' ? record.content : JSON.stringify(record.content ?? {}));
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

function canUpdateField(existing, field, settings) {
    if (settings.preserveManualEdits !== false && existing.protection?.manual) return false;
    if (settings.protectPinnedCanon !== false && existing.protection?.pinned) return false;
    if (existing.protection?.lockedFields?.includes(field)) return false;
    return true;
}

export class RecordReconciler {
    constructor({ now = () => Date.now() } = {}) {
        this.now = now;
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

        for (const candidate of Array.isArray(candidates) ? candidates : []) {
            try {
                validateMemoryRecord(candidate, result.scope);
            } catch {
                stats.rejected += 1;
                continue;
            }
            const existingById = result.records.find(record => record.id === candidate.id);
            if (existingById) {
                if (exactDuplicate(existingById, candidate)) {
                    existingById.sourceEvidence = mergeEvidence(existingById.sourceEvidence, candidate.sourceEvidence);
                    existingById.confidence = Math.max(existingById.confidence, candidate.confidence);
                    existingById.updatedAt = this.now();
                    existingById.revision += 1;
                    stats.merged += 1;
                } else {
                    conflicts.push(this._conflict(existingById, candidate, 'record-id-collision'));
                    stats.conflicts += 1;
                }
                continue;
            }

            const duplicate = result.records.find(record => exactDuplicate(record, candidate));
            if (duplicate) {
                duplicate.sourceEvidence = mergeEvidence(duplicate.sourceEvidence, candidate.sourceEvidence);
                duplicate.confidence = Math.max(duplicate.confidence, candidate.confidence);
                duplicate.updatedAt = this.now();
                duplicate.revision += 1;
                stats.merged += 1;
                continue;
            }

            const key = claimKey(candidate);
            const conflicting = key
                ? result.records.find(record => claimKey(record) === key && !exactDuplicate(record, candidate)
                    && sameKnowledgeBoundary(record, candidate) && record.lifecycle === 'active')
                : null;
            if (conflicting) {
                conflicts.push(this._conflict(conflicting, candidate, 'claim-value-conflict'));
                stats.conflicts += 1;
                if (config.requireConfirmationForConflicts !== false) continue;
                if (!canUpdateField(conflicting, 'content', config)) continue;
                conflicting.lifecycle = 'superseded';
                conflicting.updatedAt = this.now();
                conflicting.revision += 1;
            }

            if (candidate.type === 'entity' && config.autoMergeEntities === true) {
                const threshold = Math.max(0, Math.min(1, Number(config.duplicateThreshold) || 0.92));
                const entity = result.records.find(record => record.type === 'entity'
                    && sameKnowledgeBoundary(record, candidate)
                    && this._entitySimilarity(record, candidate) >= threshold);
                if (entity) {
                    entity.sourceEvidence = mergeEvidence(entity.sourceEvidence, candidate.sourceEvidence);
                    entity.metadata = { ...entity.metadata, aliases: [...new Set([
                        ...(Array.isArray(entity.metadata?.aliases) ? entity.metadata.aliases : []),
                        candidate.title,
                        ...(Array.isArray(candidate.metadata?.aliases) ? candidate.metadata.aliases : []),
                    ])] };
                    entity.updatedAt = this.now();
                    entity.revision += 1;
                    stats.merged += 1;
                    continue;
                }
            }

            result.records.push(clone(candidate));
            stats.created += 1;
        }

        if (conflicts.length) {
            result.metadata.conflicts = [
                ...(Array.isArray(result.metadata.conflicts) ? result.metadata.conflicts : []),
                ...conflicts,
            ];
        }
        result.revision += stats.created + stats.merged;
        result.updatedAt = this.now();
        validateMemoryDocument(result);
        return { document: result, stats, conflicts, pending: [] };
    }

    _entitySimilarity(a, b) {
        const left = new Set([a.title, ...(a.metadata?.aliases || [])].map(normalize).filter(Boolean));
        const right = new Set([b.title, ...(b.metadata?.aliases || [])].map(normalize).filter(Boolean));
        if (!left.size || !right.size) return 0;
        let intersection = 0;
        for (const item of left) if (right.has(item)) intersection += 1;
        return intersection / (left.size + right.size - intersection);
    }

    _conflict(existing, incoming, reason) {
        return {
            id: 'conflict:' + normalize(existing.id) + ':' + normalize(incoming.id),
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
