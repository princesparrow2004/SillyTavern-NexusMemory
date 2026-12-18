import { validateMemoryDocument } from '../../domain/memory-document.js';

function clone(value) {
    return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
}

function normalize(value) {
    return String(value ?? '').normalize('NFKC').toLocaleLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function boundaryKey(record) {
    const knowledge = record?.knowledge || {};
    return [
        knowledge.visibility || 'unknown',
        [...(knowledge.knownBy || [])].map(String).sort().join(','),
        [...(knowledge.notKnownBy || [])].map(String).sort().join(','),
    ].join('|');
}

function aliases(record) {
    const imported = record.extensions?.scenarioImporter?.originalNifRecord || {};
    return [...new Set([
        record.title,
        ...(Array.isArray(record.metadata?.aliases) ? record.metadata.aliases : []),
        ...(Array.isArray(imported.aliases) ? imported.aliases : []),
        ...(Array.isArray(imported.metadata?.aliases) ? imported.metadata.aliases : []),
        ...(Array.isArray(record.metadata?.sourceKeys) ? record.metadata.sourceKeys : []),
        record.metadata?.source_key, record.metadata?.sourceKey, imported.source_key, imported.sourceKey,
    ].map(normalize).filter(Boolean))];
}

function evidenceMentions(record, phrase) {
    const target = normalize(phrase);
    if (!target) return false;
    return (record.sourceEvidence || []).some(item => {
        const text = normalize([item?.excerpt, item?.metadata?.context, item?.metadata?.sourceText]
            .filter(Boolean).join(' '));
        return (' ' + text + ' ').includes(' ' + target + ' ');
    });
}

function hasIdentityEvidence(shortEntity, fullEntity, shortName, fullName) {
    const shortAliases = aliases(shortEntity);
    const fullAliases = aliases(fullEntity);
    if (shortAliases.includes(fullName) || fullAliases.includes(shortName)) return true;
    const imported = fullEntity.extensions?.scenarioImporter?.originalNifRecord || {};
    const keys = [...(Array.isArray(fullEntity.metadata?.sourceKeys) ? fullEntity.metadata.sourceKeys : []),
        fullEntity.metadata?.source_key, fullEntity.metadata?.sourceKey, imported.source_key, imported.sourceKey]
        .map(normalize).filter(Boolean);
    return keys.includes(normalize(shortName)) || evidenceMentions(shortEntity, fullName);
}

function displayAliases(record) {
    const values = [record.title, ...(Array.isArray(record.metadata?.aliases) ? record.metadata.aliases : [])]
        .map(value => String(value ?? '').trim()).filter(Boolean);
    const seen = new Set();
    return values.filter(value => {
        const key = normalize(value);
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

function similarity(left, right) {
    const a = new Set(normalize(left).split(' ').filter(Boolean));
    const b = new Set(normalize(right).split(' ').filter(Boolean));
    if (!a.size || !b.size) return 0;
    let common = 0;
    for (const token of a) if (b.has(token)) common += 1;
    return common / (a.size + b.size - common);
}

function mergeEvidence(left, right) {
    const result = clone(left || []);
    const seen = new Set(result.map(item => JSON.stringify(item)));
    for (const item of right || []) {
        const key = JSON.stringify(item);
        if (!seen.has(key)) {
            seen.add(key);
            result.push(clone(item));
        }
    }
    return result;
}

export class EntityIdentityResolver {
    constructor({ now = () => Date.now() } = {}) {
        this.now = now;
    }

    suggest(document, entityId, { threshold = 0.35, limit = 10 } = {}) {
        validateMemoryDocument(document);
        const source = document.records.find(record => record.id === String(entityId) && record.type === 'entity');
        if (!source) throw new Error('Entity was not found in this story');
        const sourceAliases = aliases(source);
        const rawThreshold = Number(threshold);
        const minimum = Math.max(0, Math.min(1, Number.isFinite(rawThreshold) ? rawThreshold : 0.35));
        return document.records.filter(record => record.type === 'entity'
            && record.id !== source.id
            && record.lifecycle === 'active'
            && boundaryKey(record) === boundaryKey(source))
            .map(record => {
                const candidateAliases = aliases(record);
                const exact = sourceAliases.some(alias => candidateAliases.includes(alias));
                const score = exact ? 1 : Math.max(...sourceAliases.flatMap(left => candidateAliases.map(right => similarity(left, right))));
                return { entityId: record.id, title: record.title, score, exact };
            })
            .filter(item => item.score >= minimum)
            .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
            .slice(0, Math.max(1, Math.min(100, Math.trunc(Number(limit) || 10))));
    }

    findUnambiguousDuplicates(document) {
        validateMemoryDocument(document);
        const entities = document.records.filter(record => record.type === 'entity' && record.lifecycle === 'active');
        const pairs = [];
        const claimed = new Set();
        for (const shortEntity of entities) {
            const shortNames = aliases(shortEntity).filter(name => name.split(' ').length === 1);
            if (!shortNames.length) continue;
            const candidates = entities.filter(other => other.id !== shortEntity.id
                && boundaryKey(other) === boundaryKey(shortEntity)
                && aliases(other).some(name => name.split(' ').length > 1
                    && shortNames.some(shortName => name.split(' ').includes(shortName))));
            if (candidates.length !== 1) continue;
            const fullEntity = candidates[0];
            const identityPairs = aliases(fullEntity).filter(name => name.split(' ').length > 1
                && shortNames.some(shortName => name.split(' ').includes(shortName)))
                .filter(fullName => shortNames.some(shortName =>
                    hasIdentityEvidence(shortEntity, fullEntity, shortName, fullName)));
            if (!identityPairs.length) continue;
            const key = [shortEntity.id, fullEntity.id].sort().join('|');
            if (claimed.has(key)) continue;
            claimed.add(key);
            pairs.push({
                canonicalId: fullEntity.id,
                duplicateId: shortEntity.id,
                canonicalTitle: fullEntity.title,
                duplicateTitle: shortEntity.title,
            });
        }
        return pairs;
    }

    reconcileDuplicates(document) {
        let next = clone(document);
        const merged = [];
        for (const pair of this.findUnambiguousDuplicates(next)) {
            try {
                const result = this.merge(next, pair.canonicalId, pair.duplicateId, { confirmed: true });
                next = result.document;
                merged.push(pair);
            } catch {
                // Protected, changed, or otherwise unsafe pairs remain untouched.
            }
        }
        return { document: next, merged };
    }

    resolveId(document, entityId) {
        const redirects = document?.metadata?.identityRedirects || {};
        let current = String(entityId);
        const visited = new Set();
        while (redirects[current] && !visited.has(current)) {
            visited.add(current);
            current = String(redirects[current]);
        }
        return current;
    }

    merge(document, canonicalId, duplicateId, { confirmed = false, allowProtected = false } = {}) {
        validateMemoryDocument(document);
        if (confirmed !== true) throw new Error('Entity merges require explicit confirmation');
        const next = clone(document);
        const canonical = next.records.find(record => record.id === String(canonicalId) && record.type === 'entity');
        const duplicate = next.records.find(record => record.id === String(duplicateId) && record.type === 'entity');
        if (!canonical || !duplicate || canonical.id === duplicate.id) throw new Error('Both distinct entities must exist in this story');
        if (canonical.lifecycle !== 'active' || duplicate.lifecycle !== 'active') throw new Error('Only active entities can be merged');
        if (boundaryKey(canonical) !== boundaryKey(duplicate)) throw new Error('Entities with different knowledge boundaries cannot be merged');
        if (!allowProtected && (canonical.protection?.manual || canonical.protection?.pinned
            || duplicate.protection?.manual || duplicate.protection?.pinned)) {
            throw new Error('Manually protected or pinned entities cannot be merged');
        }
        const redirects = { ...(next.metadata.identityRedirects || {}) };
        const resolvedCanonical = this.resolveId(next, canonical.id);
        const resolvedDuplicate = this.resolveId(next, duplicate.id);
        if (resolvedCanonical === resolvedDuplicate) throw new Error('Entities are already linked');
        const historyId = 'identity-merge:' + canonical.id + ':' + duplicate.id + ':r' + canonical.revision;
        const history = {
            id: historyId,
            canonicalId: canonical.id,
            duplicateId: duplicate.id,
            canonicalAliases: clone(canonical.metadata?.aliases || []),
            canonicalEvidence: clone(canonical.sourceEvidence || []),
            duplicateLifecycle: duplicate.lifecycle,
            duplicateMetadata: clone(duplicate.metadata || {}),
            canonicalRevisionAfter: canonical.revision + 1,
            duplicateRevisionAfter: duplicate.revision + 1,
            createdAt: this.now(),
        };
        canonical.metadata = {
            ...(canonical.metadata || {}),
            aliases: displayAliases({ title: canonical.title, metadata: canonical.metadata })
                .concat(displayAliases(duplicate))
                .filter((value, index, values) => values.findIndex(item => normalize(item) === normalize(value)) === index),
        };
        canonical.sourceEvidence = mergeEvidence(canonical.sourceEvidence, duplicate.sourceEvidence);
        canonical.updatedAt = this.now();
        canonical.revision += 1;
        duplicate.lifecycle = 'superseded';
        duplicate.metadata = { ...(duplicate.metadata || {}), mergedInto: canonical.id };
        duplicate.updatedAt = this.now();
        duplicate.revision += 1;
        redirects[duplicate.id] = canonical.id;
        next.metadata = {
            ...next.metadata,
            identityRedirects: redirects,
            identityMerges: [...(next.metadata.identityMerges || []), history],
        };
        next.revision += 1;
        next.updatedAt = this.now();
        validateMemoryDocument(next);
        return { document: next, historyId, canonicalId: canonical.id, duplicateId: duplicate.id };
    }

    undoMerge(document, historyId) {
        validateMemoryDocument(document);
        const next = clone(document);
        const historyIndex = (next.metadata.identityMerges || []).findIndex(item => item.id === historyId);
        if (historyIndex < 0) throw new Error('Identity merge history was not found');
        const history = next.metadata.identityMerges[historyIndex];
        const canonical = next.records.find(record => record.id === history.canonicalId);
        const duplicate = next.records.find(record => record.id === history.duplicateId);
        if (!canonical || !duplicate
            || canonical.revision !== history.canonicalRevisionAfter
            || duplicate.revision !== history.duplicateRevisionAfter) {
            throw new Error('Identity merge changed after it was applied; safe undo is unavailable');
        }
        canonical.metadata = { ...(canonical.metadata || {}), aliases: clone(history.canonicalAliases) };
        canonical.sourceEvidence = clone(history.canonicalEvidence);
        canonical.revision += 1;
        canonical.updatedAt = this.now();
        duplicate.lifecycle = history.duplicateLifecycle;
        duplicate.metadata = clone(history.duplicateMetadata);
        duplicate.revision += 1;
        duplicate.updatedAt = this.now();
        const redirects = { ...(next.metadata.identityRedirects || {}) };
        delete redirects[duplicate.id];
        const merges = [...next.metadata.identityMerges];
        merges.splice(historyIndex, 1);
        next.metadata = { ...next.metadata, identityRedirects: redirects, identityMerges: merges };
        next.revision += 1;
        next.updatedAt = this.now();
        validateMemoryDocument(next);
        return next;
    }
}

export const entityIdentityInternals = Object.freeze({ normalize, similarity, boundaryKey, aliases });
