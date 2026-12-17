import { isPlainObject } from '../../core/validation.js';
import { ENTITY_TYPES, PRONOUN_SET } from './constants.js';
import { getEntityIdentityProfile, normalizeMention, tokenizeMention } from './classification.js';
import { getKnownNamesForCharacter } from './knowledge.js';

export function getEntityRecords(input, { includeInactive = false } = {}) {
    let records = [];
    if (Array.isArray(input)) records = input;
    else if (isPlainObject(input) && Array.isArray(input.records)) records = input.records;
    return records.filter(record => {
        if (!isPlainObject(record) || record.type !== 'entity') return false;
        if (includeInactive) return true;
        const status = record.lifecycle?.status;
        return !status || status === 'active';
    });
}

function addIndexEntry(map, key, entry) {
    if (!key) return;
    const list = map.get(key) || [];
    list.push(entry);
    map.set(key, list);
}

export function buildEntityIndex(input, { includeInactive = false } = {}) {
    const entities = getEntityRecords(input, { includeInactive });
    const byNormalized = new Map();
    const pronouns = new Map();
    const entitiesById = new Map();
    for (const entity of entities) {
        entitiesById.set(entity.id, entity);
        const profile = getEntityIdentityProfile(entity);
        for (const nameEntry of profile.names) {
            if (nameEntry.kind === 'pronoun') {
                const tokens = String(nameEntry.text || '').split(/[,/;]+/).map(normalizeMention).filter(Boolean);
                for (const token of tokens) {
                    if (!PRONOUN_SET.has(token)) continue;
                    addIndexEntry(pronouns, token, {
                        entityId: entity.id,
                        text: token,
                        kind: 'pronoun',
                        confidence: 0.35,
                    });
                }
                continue;
            }
            if (!nameEntry.normalized) continue;
            addIndexEntry(byNormalized, nameEntry.normalized, {
                entityId: entity.id,
                text: nameEntry.text,
                kind: nameEntry.kind,
                confidence: nameEntry.confidence,
            });
        }
    }
    return { byNormalized, pronouns, entitiesById, entities };
}

function groupCandidates(entries) {
    const map = new Map();
    for (const entry of entries) {
        const existing = map.get(entry.entityId);
        if (!existing || entry.confidence > existing.confidence) {
            map.set(entry.entityId, {
                entityId: entry.entityId,
                confidence: entry.confidence,
                matchedKind: entry.kind,
                matchedText: entry.text,
                kinds: [...new Set([...(existing?.kinds || []), entry.kind])],
            });
        } else if (existing) {
            existing.kinds = [...new Set([...existing.kinds, entry.kind])];
        }
    }
    return [...map.values()].sort((a, b) => b.confidence - a.confidence || a.entityId.localeCompare(b.entityId));
}

export function resolveMention(input, mention, { contextEntityIds = [], allowPronouns = true, includeInactive = false } = {}) {
    const index = input && input.byNormalized instanceof Map ? input : buildEntityIndex(input, { includeInactive });
    const normalized = normalizeMention(mention);
    const base = {
        mention: String(mention ?? ''),
        normalized,
        status: 'unresolved',
        entityId: null,
        confidence: 0,
        matchedKind: null,
        matchedText: null,
        candidates: [],
        presenceProof: false,
    };
    if (!normalized) return base;
    const exact = index.byNormalized.get(normalized) || [];
    if (exact.length) {
        const candidates = groupCandidates(exact);
        if (candidates.length === 1) {
            return {
                ...base,
                status: 'resolved',
                entityId: candidates[0].entityId,
                confidence: candidates[0].confidence,
                matchedKind: candidates[0].matchedKind,
                matchedText: candidates[0].matchedText,
                candidates,
            };
        }
        return {
            ...base,
            status: 'ambiguous',
            confidence: candidates[0]?.confidence || 0,
            candidates,
        };
    }
    if (allowPronouns && PRONOUN_SET.has(normalized)) {
        const pronounMatches = index.pronouns.get(normalized) || [];
        const contextIds = Array.isArray(contextEntityIds) ? contextEntityIds.filter(id => typeof id === 'string' && id) : [];
        let entries = [];
        if (contextIds.length) {
            const contextSet = new Set(contextIds);
            entries = pronounMatches.filter(entry => contextSet.has(entry.entityId));
            if (!entries.length && contextIds.length === 1 && index.entitiesById.has(contextIds[0])) {
                entries = [{ entityId: contextIds[0], text: normalized, kind: 'pronoun_context', confidence: 0.3 }];
            }
        } else {
            entries = pronounMatches;
        }
        if (entries.length) {
            const candidates = groupCandidates(entries);
            if (candidates.length === 1) {
                return {
                    ...base,
                    status: 'resolved',
                    entityId: candidates[0].entityId,
                    confidence: candidates[0].confidence,
                    matchedKind: candidates[0].matchedKind,
                    matchedText: candidates[0].matchedText,
                    candidates,
                };
            }
            return {
                ...base,
                status: 'ambiguous',
                confidence: candidates[0]?.confidence || 0,
                candidates,
            };
        }
    }
    return base;
}

export function resolveMentionForCharacter(doc, mention, characterId, options = {}) {
    const normalized = normalizeMention(mention);
    const base = {
        mention: String(mention ?? ''),
        normalized,
        status: 'unresolved',
        entityId: null,
        confidence: 0,
        matchedKind: null,
        matchedText: null,
        candidates: [],
        presenceProof: false,
        resolvedBy: null,
        characterKnowsName: false,
    };
    if (!normalized) return base;
    const knownNames = getKnownNamesForCharacter(doc, characterId);
    const knownMatches = knownNames.filter(item => item.normalizedName === normalized);
    if (knownMatches.length) {
        const candidates = groupCandidates(knownMatches.map(item => ({
            entityId: item.entityId,
            text: item.name,
            kind: 'known_name',
            confidence: item.confidence ?? 1,
        })));
        if (candidates.length === 1) {
            return {
                ...base,
                status: 'resolved',
                entityId: candidates[0].entityId,
                confidence: candidates[0].confidence,
                matchedKind: 'known_name',
                matchedText: candidates[0].matchedText,
                candidates,
                resolvedBy: 'character_knowledge',
                characterKnowsName: true,
            };
        }
        return {
            ...base,
            status: 'ambiguous',
            confidence: candidates[0]?.confidence || 0,
            candidates,
            resolvedBy: 'character_knowledge',
            characterKnowsName: true,
        };
    }
    const canonical = resolveMention(doc, mention, options);
    if (canonical.status === 'resolved') {
        return {
            ...canonical,
            resolvedBy: 'canonical',
            characterKnowsName: knownNames.some(item => item.entityId === canonical.entityId),
        };
    }
    return {
        ...canonical,
        resolvedBy: canonical.status === 'ambiguous' ? 'canonical' : null,
        characterKnowsName: false,
    };
}

function levenshtein(a, b) {
    const left = String(a);
    const right = String(b);
    if (left === right) return 0;
    if (!left.length) return right.length;
    if (!right.length) return left.length;
    const previous = Array.from({ length: right.length + 1 }, (_, i) => i);
    for (let i = 1; i <= left.length; i++) {
        let diagonal = previous[0];
        previous[0] = i;
        for (let j = 1; j <= right.length; j++) {
            const temp = previous[j];
            const cost = left[i - 1] === right[j - 1] ? 0 : 1;
            previous[j] = Math.min(previous[j] + 1, previous[j - 1] + 1, diagonal + cost);
            diagonal = temp;
        }
    }
    return previous[right.length];
}

export function nameSimilarity(a, b) {
    const left = normalizeMention(a);
    const right = normalizeMention(b);
    if (!left || !right) return 0;
    if (left === right) return 1;
    const tokensLeft = new Set(tokenizeMention(left));
    const tokensRight = new Set(tokenizeMention(right));
    let intersection = 0;
    for (const token of tokensLeft) if (tokensRight.has(token)) intersection++;
    const union = new Set([...tokensLeft, ...tokensRight]).size;
    const jaccard = union ? intersection / union : 0;
    const maxLength = Math.max(left.length, right.length);
    const levRatio = maxLength ? 1 - levenshtein(left, right) / maxLength : 0;
    let containment = 0;
    if (left.includes(right) || right.includes(left)) {
        const shorter = Math.min(left.length, right.length);
        containment = shorter >= 4 ? 0.85 : 0.5;
    }
    return Math.max(jaccard, levRatio, containment);
}

export function detectDuplicateEntities(input, { threshold = 0.75, includeInactive = false } = {}) {
    const entities = getEntityRecords(input, { includeInactive });
    const profiles = entities.map(entity => {
        const profile = getEntityIdentityProfile(entity);
        return {
            entity,
            names: profile.names.filter(name => name.kind !== 'pronoun' && name.normalized),
        };
    });
    const candidates = [];
    for (let i = 0; i < profiles.length; i++) {
        for (let j = i + 1; j < profiles.length; j++) {
            const left = profiles[i];
            const right = profiles[j];
            let exactMatch = null;
            let bestSimilarity = 0;
            let bestPair = null;
            for (const nameA of left.names) {
                for (const nameB of right.names) {
                    if (nameA.normalized === nameB.normalized) {
                        exactMatch = { a: nameA.text, b: nameB.text, normalized: nameA.normalized };
                        break;
                    }
                    const similarity = nameSimilarity(nameA.normalized, nameB.normalized);
                    if (similarity > bestSimilarity) {
                        bestSimilarity = similarity;
                        bestPair = { a: nameA.text, b: nameB.text, similarity };
                    }
                }
                if (exactMatch) break;
            }
            const reasons = [];
            let baseScore = 0;
            if (exactMatch) {
                baseScore = 1;
                reasons.push(`exact-name-match:${exactMatch.normalized}`);
            } else if (bestSimilarity > 0) {
                baseScore = bestSimilarity;
                reasons.push(`name-similarity:${bestSimilarity.toFixed(2)}`);
            }
            if (baseScore <= 0) continue;
            const typeA = String(left.entity.entityType || '').toLowerCase();
            const typeB = String(right.entity.entityType || '').toLowerCase();
            const knownA = ENTITY_TYPES.includes(typeA) && typeA !== 'custom';
            const knownB = ENTITY_TYPES.includes(typeB) && typeB !== 'custom';
            const sameType = knownA && knownB && typeA === typeB;
            const typeConflict = knownA && knownB && typeA !== typeB;
            const typeAdjust = sameType ? 0.05 : (typeConflict ? -0.25 : 0);
            const score = Math.min(1, Math.max(0, baseScore + typeAdjust));
            if (score < threshold) continue;
            candidates.push({
                aId: left.entity.id,
                bId: right.entity.id,
                aName: left.entity.name,
                bName: right.entity.name,
                score,
                confidence: score,
                reasons,
                sameType,
                typeConflict,
                bestPair,
            });
        }
    }
    candidates.sort((a, b) => b.score - a.score || a.aId.localeCompare(b.aId) || a.bId.localeCompare(b.bId));
    return candidates;
}

export function resolveEntityDuplicates(input, { manualThreshold = 0.75, autoMergeThreshold = 0.9, includeInactive = false } = {}) {
    const candidates = detectDuplicateEntities(input, { threshold: manualThreshold, includeInactive });
    const autoMerges = candidates.filter(candidate => candidate.score >= autoMergeThreshold && !candidate.typeConflict);
    const reviewCandidates = candidates.filter(candidate => !autoMerges.includes(candidate));
    return { autoMerges, reviewCandidates, candidates };
}

export function resolveScenePresence(doc, { mentions = [], explicitPresenceIds = [], contextEntityIds = [] } = {}) {
    const present = new Set(Array.isArray(explicitPresenceIds) ? explicitPresenceIds.filter(id => typeof id === 'string' && id) : []);
    const resolvedMentions = [];
    for (const mention of Array.isArray(mentions) ? mentions : []) {
        const result = resolveMention(doc, mention, { contextEntityIds });
        resolvedMentions.push({
            mention: result.mention,
            status: result.status,
            entityId: result.entityId,
            confidence: result.confidence,
            matchedKind: result.matchedKind,
            presenceProof: false,
        });
    }
    const mentionedEntityIds = [...new Set(resolvedMentions.map(item => item.entityId).filter(Boolean))];
    return {
        presentEntityIds: [...present],
        mentionedEntityIds,
        mentions: resolvedMentions,
        presenceInferredFromMentions: false,
    };
}

export function isPhysicallyPresent(entityId, { explicitPresenceIds = [] } = {}) {
    return Array.isArray(explicitPresenceIds) && explicitPresenceIds.includes(entityId);
}
