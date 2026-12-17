import { ErrorCodes, NexusError, isAbortError, toNexusError } from '../core/errors.js';
import { defineModule } from '../core/module.js';
import { createLogger } from '../core/logger.js';
import { createEventBus } from '../core/events.js';
import { AsyncOperationManager } from '../core/async.js';
import { assertFunction, assertNonEmptyString, assertPlainObject, deepClone, isPlainObject } from '../core/validation.js';
import { getEvidenceProfile } from '../ingestion/evidence.js';
import { getCharacterKnowledge, resolveCharacter } from '../epistemic/state.js';
import { getWkwFact } from '../wkw/knowledge-index.js';
import { getRecordStoryScope } from '../reconciliation/story-isolation.js';
import { isRecordProtected, isTemporallyValid } from '../domain/canonical/model.js';

export function estimateTokens(text) {
    const value = String(text ?? '');
    if (!value) return 0;
    return Math.ceil(value.length / 4);
}

export const RETRIEVAL_DEFAULTS = Object.freeze({
    maxTokens: 1200,
    staticTokens: 500,
    dynamicTokens: 700,
    maxRecords: 40,
    maxStaticRecords: 15,
    maxDynamicRecords: 25,
    minConfidence: 0.15,
    includeGlobal: false,
    includeUncertain: true,
    includeObjectiveCanon: true,
    recentMessageLimit: 10,
});

export const RETRIEVAL_CONFIG_SCHEMA = Object.freeze({
    type: 'object',
    properties: {
        maxTokens: { type: 'integer', min: 64, max: 200000 },
        staticTokens: { type: 'integer', min: 0, max: 200000 },
        dynamicTokens: { type: 'integer', min: 0, max: 200000 },
        maxRecords: { type: 'integer', min: 1, max: 1000 },
        maxStaticRecords: { type: 'integer', min: 0, max: 1000 },
        maxDynamicRecords: { type: 'integer', min: 0, max: 1000 },
        minConfidence: { type: 'number', min: 0, max: 1 },
        includeGlobal: { type: 'boolean' },
        includeUncertain: { type: 'boolean' },
        includeObjectiveCanon: { type: 'boolean' },
        recentMessageLimit: { type: 'integer', min: 0, max: 1000 },
    },
    required: [
        'maxTokens',
        'staticTokens',
        'dynamicTokens',
        'maxRecords',
        'maxStaticRecords',
        'maxDynamicRecords',
        'minConfidence',
        'includeGlobal',
        'includeUncertain',
        'includeObjectiveCanon',
        'recentMessageLimit',
    ],
});

const STOPWORDS = new Set([
    'the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'of', 'to',
    'in', 'on', 'at', 'for', 'and', 'or', 'but', 'with', 'as', 'by', 'from', 'that',
    'this', 'it', 'its', 'he', 'she', 'they', 'them', 'their', 'his', 'her', 'you',
    'i', 'we', 'our', 'your', 'my', 'me', 'not', 'no', 'yes', 'do', 'does', 'did',
    'can', 'could', 'should', 'would', 'will', 'may', 'might', 'must', 'have', 'has',
    'had', 'about', 'into', 'over', 'under', 'after', 'before', 'between', 'than',
    'who', 'what', 'where', 'when', 'why', 'how', 'there', 'here', 'then', 'also',
]);

const STATIC_TYPES = new Set(['rule', 'entity', 'fact', 'relationship', 'chapter']);
const DYNAMIC_TYPES = new Set(['event', 'state', 'knowledge_claim', 'recap']);

function normalizeText(text) {
    return String(text ?? '')
        .toLowerCase()
        .normalize('NFKC')
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function tokenize(text) {
    const normalized = normalizeText(text);
    if (!normalized) return [];
    return normalized.split(' ').filter(token => token.length >= 2 && !STOPWORDS.has(token));
}

function uniqueStrings(values) {
    const seen = new Set();
    const out = [];
    for (const value of values) {
        const text = String(value ?? '').trim();
        if (!text) continue;
        const key = text.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(text);
    }
    return out;
}

function recordText(record, names = new Map()) {
    if (!isPlainObject(record)) return '';
    switch (record.type) {
        case 'entity':
            return [record.name, record.description].filter(Boolean).join(' — ');
        case 'fact':
            return record.statement || '';
        case 'event':
            return [record.title, record.description].filter(Boolean).join(' — ');
        case 'relationship': {
            const from = names.get(record.fromId) || record.fromId || 'Unknown';
            const to = names.get(record.toId) || record.toId || 'Unknown';
            return `${from} ${record.relationshipType || 'related to'} ${to}${record.description ? ` — ${record.description}` : ''}`;
        }
        case 'knowledge_claim':
            return getWkwFact(record) || record.claim || '';
        case 'state': {
            const subject = names.get(record.subjectId) || record.subjectId || 'Unknown';
            const value = typeof record.value === 'string' ? record.value : JSON.stringify(record.value ?? '');
            return `${subject} ${record.stateType || 'state'} = ${value}${record.description ? ` — ${record.description}` : ''}`;
        }
        case 'rule':
            return [record.name, record.description].filter(Boolean).join(' — ');
        case 'recap':
            return [record.title, record.summary].filter(Boolean).join(' — ');
        case 'chapter':
            return [record.title, record.summary].filter(Boolean).join(' — ');
        default:
            return record.description || record.title || record.name || record.claim || record.statement || record.summary || '';
    }
}

function recordSearchText(record, names = new Map()) {
    const parts = [
        recordText(record, names),
        record?.name,
        record?.title,
        record?.statement,
        record?.summary,
        record?.claim,
        record?.description,
        record?.extensions?.wkw?.fact,
        ...(Array.isArray(record?.aliases) ? record.aliases : []),
        ...(Array.isArray(record?.titles) ? record.titles : []),
        ...(Array.isArray(record?.references) ? record.references : []),
    ];
    return parts.filter(value => typeof value === 'string').join(' ');
}

function recordEntityIds(record) {
    const ids = [];
    if (!isPlainObject(record)) return ids;
    if (record.type === 'entity') ids.push(record.id);
    if (record.subjectId) ids.push(record.subjectId);
    if (record.holderId) ids.push(record.holderId);
    if (record.fromId) ids.push(record.fromId);
    if (record.toId) ids.push(record.toId);
    if (record.locationId) ids.push(record.locationId);
    if (Array.isArray(record.participants)) ids.push(...record.participants);
    if (Array.isArray(record.actorIds)) ids.push(...record.actorIds);
    if (Array.isArray(record.appliesToIds)) ids.push(...record.appliesToIds);
    return uniqueStrings(ids);
}

function recordMessageIndex(record) {
    const candidates = [
        record?.metadata?.messageIndex,
        record?.metadata?.msgIndex,
        record?.extensions?.ingestion?.messageIndex,
        ...(Array.isArray(record?.sourceEvidence) ? record.sourceEvidence.map(item => item?.messageIndex) : []),
    ];
    const values = candidates.filter(value => Number.isInteger(value));
    return values.length ? Math.max(...values) : null;
}

function recordTimestamp(record) {
    const candidates = [
        record?.occurredAt,
        record?.extensions?.temporal?.eventTime?.value,
        record?.extensions?.temporal?.eventTime?.from,
        record?.temporalValidity?.from,
        ...(Array.isArray(record?.sourceEvidence) ? record.sourceEvidence.map(item => item?.timestamp) : []),
        record?.revision?.updatedAt,
    ];
    for (const candidate of candidates) {
        if (typeof candidate === 'number' && Number.isFinite(candidate)) return candidate;
        if (typeof candidate === 'string' && candidate.trim()) {
            const parsed = Date.parse(candidate);
            if (Number.isFinite(parsed)) return parsed;
        }
    }
    return null;
}

function protectionInfo(record) {
    const protection = isPlainObject(record?.protection) ? record.protection : {};
    const reconciliation = isPlainObject(record?.extensions?.reconciliation) ? record.extensions.reconciliation : {};
    const level = String(protection.level || 'none');
    const pinned = protection.pinned === true || level === 'canon' || level === 'pinned' || reconciliation.pinned === true;
    const locked = protection.locked === true || level === 'locked' || (isPlainObject(reconciliation.fieldLocks) && Object.keys(reconciliation.fieldLocks).length > 0);
    const manual = protection.manual === true || level === 'manual' || reconciliation.manualProtected === true;
    const protectedRecord = isRecordProtected(record);
    const precedence = [];
    if (locked) precedence.push('user_field_lock');
    if (manual) precedence.push('manual_protection');
    if (pinned) precedence.push('pinned_protection');
    if (protectedRecord && !precedence.length) precedence.push('protected');
    return { level, pinned, locked, manual, protected: protectedRecord, precedence };
}

function certaintyFor(record, profile) {
    const conflicts = Array.isArray(record?.extensions?.reconciliation?.conflicts) ? record.extensions.reconciliation.conflicts : [];
    if (conflicts.some(conflict => conflict?.status === 'unresolved' || conflict?.resolved === false)) return 'disputed';
    if (record?.type === 'knowledge_claim') {
        if (record.truthStatus === 'disputed') return 'disputed';
        if (record.truthStatus === 'true') return 'confirmed';
        if (record.truthStatus === 'false') return 'disproved';
        return profile.establishedTruth ? 'confirmed' : 'uncertain';
    }
    return profile.establishedTruth ? 'confirmed' : 'uncertain';
}

function buildRetrievalIndex(doc, { storyId, includeGlobal }) {
    const index = {
        storyId,
        includeGlobal,
        records: [],
        byId: new Map(),
        byType: new Map(),
        entityNames: new Map(),
        entityAliases: new Map(),
        tokenIndex: new Map(),
        normalizedText: new Map(),
    };
    if (!isPlainObject(doc) || !Array.isArray(doc.records)) return index;
    for (const record of doc.records) {
        if (!isPlainObject(record)) continue;
        const scope = getRecordStoryScope(record);
        if (!scope.valid) continue;
        if (scope.visibility === 'global' && !includeGlobal) continue;
        if (scope.visibility === 'story' && scope.storyId !== storyId) continue;
        index.records.push(record);
        index.byId.set(record.id, record);
        if (!index.byType.has(record.type)) index.byType.set(record.type, []);
        index.byType.get(record.type).push(record);
        if (record.type === 'entity') {
            index.entityNames.set(record.id, record.name || record.id);
            index.entityAliases.set(record.id, uniqueStrings([record.name, ...(Array.isArray(record.aliases) ? record.aliases : []), ...(Array.isArray(record.titles) ? record.titles : [])]));
        }
    }
    for (const record of index.records) {
        const text = recordSearchText(record, index.entityNames);
        const normalized = normalizeText(text);
        if (normalized) index.normalizedText.set(record.id, normalized);
        for (const token of tokenize(text)) {
            let postings = index.tokenIndex.get(token);
            if (!postings) {
                postings = new Set();
                index.tokenIndex.set(token, postings);
            }
            postings.add(record.id);
        }
    }
    return index;
}

function resolveRequestedCharacters(doc, identity, characters) {
    const out = [];
    const seen = new Set();
    for (const input of Array.isArray(characters) ? characters : (characters ? [characters] : [])) {
        if (input === null || input === undefined) continue;
        let resolved;
        try {
            resolved = resolveCharacter(doc, identity, input);
        } catch {
            continue;
        }
        if (!resolved || seen.has(resolved.key)) continue;
        seen.add(resolved.key);
        const entity = resolved.id && Array.isArray(doc?.records) ? doc.records.find(record => record?.id === resolved.id) : null;
        out.push({
            ...resolved,
            aliases: entity ? uniqueStrings([entity.name, ...(Array.isArray(entity.aliases) ? entity.aliases : []), ...(Array.isArray(entity.titles) ? entity.titles : [])]) : [resolved.name],
        });
    }
    return out;
}

function getSceneInfo(doc, storyId, sceneId, index) {
    const empty = {
        scene: null,
        sceneId: null,
        locationId: '',
        locationName: '',
        participants: [],
        presentNames: [],
        mentionedNames: [],
        participantNames: [],
        text: '',
    };
    if (!isPlainObject(doc) || !Array.isArray(doc.records)) return empty;
    let scene = null;
    const pointer = sceneId || doc.extensions?.sceneState?.currentSceneId || null;
    if (pointer) {
        scene = doc.records.find(record => record?.id === pointer && record?.type === 'event' && isPlainObject(record.extensions?.scene)) || null;
    }
    if (!scene) {
        const scenes = doc.records.filter(record => record?.type === 'event'
            && isPlainObject(record.extensions?.scene)
            && record.extensions.scene.status === 'active'
            && (!storyId || record.extensions.scene.chatId === storyId));
        scene = scenes.length ? scenes[scenes.length - 1] : null;
    }
    if (!scene) return empty;
    const sceneExt = scene.extensions.scene;
    const participants = Object.values(isPlainObject(sceneExt.participants) ? sceneExt.participants : {})
        .filter(isPlainObject)
        .map(participant => ({
            characterId: participant.characterId || null,
            characterName: participant.characterName || participant.characterId || 'Unknown',
            presence: participant.presence || 'unknown',
            present: Boolean(participant.present) || participant.presence === 'physically_present',
            observation: isPlainObject(participant.observation) ? deepClone(participant.observation) : null,
        }));
    const presentNames = uniqueStrings(participants.filter(item => item.present).map(item => item.characterName));
    const mentionedNames = uniqueStrings(participants.filter(item => item.presence === 'mentioned').map(item => item.characterName));
    const participantNames = uniqueStrings(participants.map(item => item.characterName));
    const locationName = sceneExt.locationName || (sceneExt.locationId ? (index?.entityNames?.get(sceneExt.locationId) || sceneExt.locationId) : '');
    const presenceSummary = participants.length
        ? participants.map(item => `${item.characterName} (${item.presence})`).join(', ')
        : 'none recorded';
    const text = `Scene: ${scene.title || 'Current scene'}${locationName ? ` at ${locationName}` : ''}. Participants: ${presenceSummary}.`;
    return {
        scene,
        sceneId: scene.id,
        locationId: sceneExt.locationId || '',
        locationName,
        participants,
        presentNames,
        mentionedNames,
        participantNames,
        text,
    };
}

function getLatestMessageIndex(doc) {
    const order = doc?.extensions?.ingestion?.order;
    if (Array.isArray(order) && order.length) return order.length - 1;
    let max = -1;
    for (const record of Array.isArray(doc?.records) ? doc.records : []) {
        const idx = recordMessageIndex(record);
        if (idx !== null && idx > max) max = idx;
    }
    return max;
}

function formatKnowledgeEntry(record, { requestedCharacters, includeObjectiveCanon, includeUncertain }) {
    const fact = getWkwFact(record) || record.claim || '';
    if (!fact) return { include: false, reason: 'empty_claim' };
    if (requestedCharacters.length) {
        const states = requestedCharacters.map(character => {
            const state = getCharacterKnowledge(record, character);
            return { character, state };
        });
        const aware = states.filter(({ state }) => state.knows || state.believes || state.suspects || state.conceals || state.partial);
        if (!aware.length) return { include: false, reason: 'character_knowledge_boundary' };
        const lines = aware.map(({ character, state }) => {
            const label = state.knows ? 'knows' : state.believes ? 'believes' : state.suspects ? 'suspects' : state.conceals ? 'conceals' : 'partially knows';
            const aspects = state.partial && state.knownAspects.length ? ` [known aspects: ${state.knownAspects.join(', ')}]` : '';
            return `${character.name} ${label}: ${fact}${aspects}`;
        });
        const unknown = states.filter(({ state }) => !(state.knows || state.believes || state.suspects || state.conceals || state.partial)).map(({ character }) => character.name);
        if (unknown.length) lines.push(`Not known to: ${unknown.join(', ')}`);
        return {
            include: true,
            text: lines.join('; '),
            awareness: 'character_knowledge',
            characterStates: Object.fromEntries(states.map(({ character, state }) => [character.key, {
                characterId: character.id || null,
                characterName: character.name,
                knows: Boolean(state.knows),
                believes: Boolean(state.believes),
                suspects: Boolean(state.suspects),
                conceals: Boolean(state.conceals),
                partial: Boolean(state.partial),
                knownAspects: state.knownAspects || [],
                unknownAspects: state.unknownAspects || [],
            }])),
            certainty: states.some(({ state }) => state.knows) ? 'confirmed' : 'uncertain',
        };
    }
    const profile = getEvidenceProfile(record);
    const established = record.truthStatus === 'true' || profile.establishedTruth;
    if (!established && !includeUncertain) return { include: false, reason: 'unconfirmed' };
    if (!includeObjectiveCanon) return { include: false, reason: 'objective_canon_disabled' };
    return {
        include: true,
        text: fact,
        awareness: 'objective_canon',
        characterStates: {},
        certainty: established ? 'confirmed' : 'uncertain',
    };
}

function evaluateRecord(record, context) {
    const {
        index,
        requestedCharacters,
        sceneInfo,
        queryTokens,
        now,
        config,
        latestMessageIndex,
        includeObjectiveCanon,
        includeUncertain,
    } = context;
    const lifecycle = record.lifecycle?.status || 'active';
    if (lifecycle !== 'active') return { include: false, reason: `lifecycle:${lifecycle}` };
    if (!isTemporallyValid(record, now)) return { include: false, reason: 'temporal_invalid' };
    if (record.extensions?.temporal?.statePersistence?.expired === true) return { include: false, reason: 'state_expired' };
    const profile = getEvidenceProfile(record);
    const confidence = Number.isFinite(profile.confidence) ? profile.confidence : (Number.isFinite(record.confidence) ? record.confidence : 0);
    if (confidence < config.minConfidence) return { include: false, reason: 'low_confidence' };

    const protection = protectionInfo(record);
    const names = index.entityNames;
    const baseText = recordText(record, names);
    if (!baseText) return { include: false, reason: 'empty_text' };

    let text = baseText;
    let awareness = 'objective_canon';
    let characterStates = {};
    let certainty = certaintyFor(record, profile);
    if (record.type === 'knowledge_claim' && isPlainObject(record.extensions?.wkw)) {
        const formatted = formatKnowledgeEntry(record, { requestedCharacters, includeObjectiveCanon, includeUncertain });
        if (!formatted.include) return { include: false, reason: formatted.reason };
        text = formatted.text;
        awareness = formatted.awareness;
        characterStates = formatted.characterStates;
        certainty = formatted.certainty;
    } else if (!includeObjectiveCanon) {
        return { include: false, reason: 'objective_canon_disabled' };
    }
    if (sceneInfo.sceneId && record.id === sceneInfo.sceneId && sceneInfo.text) {
        text = sceneInfo.text;
    }

    const searchText = recordSearchText(record, names);
    const recordTokens = new Set(tokenize(searchText));
    const reasons = [];
    let score = 0;
    let relevanceSignals = 0;

    let queryMatches = 0;
    for (const token of queryTokens) {
        if (recordTokens.has(token)) queryMatches++;
    }
    if (queryMatches) {
        score += queryMatches * 2;
        reasons.push(`query_match:${queryMatches}`);
        relevanceSignals++;
    }

    const entityIds = recordEntityIds(record);
    const entityNames = uniqueStrings(entityIds.flatMap(id => index.entityAliases.get(id) || [index.entityNames.get(id) || id]));
    const requestedNames = requestedCharacters.flatMap(character => character.aliases || [character.name]);
    const requestedLower = new Set(requestedNames.map(name => String(name).toLowerCase()));
    const entityMatch = entityNames.some(name => requestedLower.has(String(name).toLowerCase()));
    if (entityMatch) {
        score += 3;
        reasons.push('character_or_entity_match');
        relevanceSignals++;
    }
    const knowledgeCharacterMatch = record.type === 'knowledge_claim'
        && Object.values(characterStates).some(state => state.knows || state.believes || state.suspects || state.conceals || state.partial);
    if (knowledgeCharacterMatch) {
        score += 3;
        reasons.push('character_knowledge_match');
        relevanceSignals++;
    }

    const sceneNames = new Set([...sceneInfo.presentNames, ...sceneInfo.participantNames, sceneInfo.locationName].filter(Boolean).map(name => String(name).toLowerCase()));
    const sceneMatch = entityNames.some(name => sceneNames.has(String(name).toLowerCase()));
    if (sceneMatch) {
        score += 2;
        reasons.push('scene_match');
        relevanceSignals++;
    }

    if (record.type === 'event' && sceneInfo.sceneId && record.id === sceneInfo.sceneId) {
        score += 4;
        reasons.push('current_scene');
        relevanceSignals++;
    }

    const messageIndex = recordMessageIndex(record);
    if (messageIndex !== null && latestMessageIndex >= 0) {
        const age = Math.max(0, latestMessageIndex - messageIndex);
        if (age <= config.recentMessageLimit) {
            score += Math.max(0.5, 2 - age * 0.15);
            reasons.push(`recent_message:${age}`);
        }
    }

    score += confidence * 2;
    reasons.push(`confidence:${confidence.toFixed(2)}`);
    if (profile.establishedTruth) {
        score += 1;
        reasons.push('established_truth');
    }
    if (certainty === 'uncertain') {
        score -= 0.5;
        reasons.push('uncertain');
    }
    if (certainty === 'disputed') {
        score -= 0.75;
        reasons.push('disputed');
    }
    if (protection.pinned) {
        score += 3;
        reasons.push('pinned_protection');
    } else if (protection.locked || protection.manual) {
        score += 2;
        reasons.push('manual_or_locked_protection');
    } else if (protection.protected) {
        score += 1;
        reasons.push('protected');
    }
    if (record.type === 'rule') {
        score += 1;
        reasons.push('rule');
    }
    if (record.type === 'state') {
        score += 1;
        reasons.push('state');
    }
    if (record.type === 'event') {
        score += 0.5;
        reasons.push('event');
    }

    const hasFocus = queryTokens.length > 0 || requestedCharacters.length > 0 || Boolean(sceneInfo.scene);
    if (hasFocus && relevanceSignals === 0 && !protection.pinned && record.type !== 'rule') {
        return { include: false, reason: 'not_relevant' };
    }

    const isStatic = STATIC_TYPES.has(record.type) || protection.pinned || (getRecordStoryScope(record).visibility === 'global');
    const section = isStatic
        ? (protection.pinned ? 'pinned_canon' : (record.type === 'rule' ? 'rules' : (getRecordStoryScope(record).visibility === 'global' ? 'global_canon' : 'world_canon')))
        : (record.type === 'state' ? 'character_states' : (record.type === 'event' ? 'recent_events' : (record.type === 'knowledge_claim' ? 'knowledge' : 'recaps')));

    const entry = {
        recordId: record.id,
        type: record.type,
        section,
        context: isStatic ? 'static' : 'dynamic',
        text,
        score: Number(score.toFixed(4)),
        reasons,
        explanation: reasons.join(', '),
        awareness,
        characterStates,
        certainty,
        confidence,
        protection,
        conflict: false,
        duplicateRecordIds: [],
        sourceEvidence: Array.isArray(record.sourceEvidence) ? record.sourceEvidence.map(item => item?.ref || (item?.messageId ? `message:${item.messageId}` : null)).filter(Boolean) : [],
        temporal: isPlainObject(record.extensions?.temporal) ? deepClone(record.extensions.temporal) : null,
        lifecycle,
        scope: deepClone(record.scope),
        messageIndex,
        timestamp: recordTimestamp(record),
    };
    return { include: true, entry };
}

function dedupeAndDetectConflicts(entries) {
    const deduped = [];
    const byKey = new Map();
    const duplicates = [];
    for (const entry of entries) {
        const key = `${entry.type}|${normalizeText(entry.text)}`;
        const existing = byKey.get(key);
        if (!existing) {
            byKey.set(key, entry);
            deduped.push(entry);
            continue;
        }
        duplicates.push({ kept: existing.recordId, duplicate: entry.recordId, reason: 'duplicate_text' });
        existing.duplicateRecordIds.push(entry.recordId);
        if (entry.score > existing.score) {
            const index = deduped.indexOf(existing);
            entry.duplicateRecordIds = [...existing.duplicateRecordIds, existing.recordId];
            entry.reasons = [...new Set([...entry.reasons, 'deduplicated'])];
            entry.explanation = entry.reasons.join(', ');
            deduped[index] = entry;
            byKey.set(key, entry);
        } else {
            existing.reasons = [...new Set([...existing.reasons, 'deduplicated'])];
            existing.explanation = existing.reasons.join(', ');
        }
    }

    const conflicts = [];
    const conflictGroups = new Map();
    for (const entry of deduped) {
        const record = entry._record;
        if (!record) continue;
        let groupKey = null;
        if (record.type === 'fact' && record.subjectId && record.predicate) groupKey = `fact|${record.subjectId}|${record.predicate}`;
        else if (record.type === 'state' && record.subjectId && record.stateType) groupKey = `state|${record.subjectId}|${record.stateType}`;
        else if (record.type === 'knowledge_claim') groupKey = `knowledge|${normalizeText(getWkwFact(record) || record.claim || '')}`;
        if (!groupKey) continue;
        if (!conflictGroups.has(groupKey)) conflictGroups.set(groupKey, []);
        conflictGroups.get(groupKey).push(entry);
    }
    for (const [groupKey, group] of conflictGroups) {
        if (group.length < 2) continue;
        const distinct = new Set(group.map(entry => normalizeText(entry.text)));
        if (distinct.size < 2) continue;
        const conflict = {
            id: `conflict_${groupKey}`,
            type: groupKey.split('|')[0] + '_conflict',
            recordIds: group.map(entry => entry.recordId),
            explanation: `Conflicting active records preserved for ${groupKey.split('|')[0]} retrieval.`,
        };
        conflicts.push(conflict);
        for (const entry of group) {
            entry.conflict = true;
            entry.conflictId = conflict.id;
            entry.reasons = [...new Set([...entry.reasons, 'conflict_preserved'])];
            entry.explanation = entry.reasons.join(', ');
        }
    }
    for (const entry of deduped) delete entry._record;
    return { entries: deduped, duplicates, conflicts };
}

function packEntries(entries, { budget, maxRecords, header }) {
    const sorted = [...entries].sort((a, b) => b.score - a.score || a.recordId.localeCompare(b.recordId));
    const selected = [];
    const excluded = [];
    let used = 0;
    const headerTokens = estimateTokens(header);
    for (const entry of sorted) {
        if (selected.length >= maxRecords) {
            excluded.push({ recordId: entry.recordId, reason: 'max_records' });
            continue;
        }
        const tokens = estimateTokens(entry.text) + 1;
        if (used + headerTokens + tokens > budget) {
            excluded.push({ recordId: entry.recordId, reason: 'budget' });
            continue;
        }
        selected.push(entry);
        used += tokens;
    }
    const buildText = list => {
        if (!list.length) return '';
        const sections = new Map();
        for (const entry of list) {
            if (!sections.has(entry.section)) sections.set(entry.section, []);
            sections.get(entry.section).push(entry);
        }
        const lines = [header];
        for (const [section, items] of sections) {
            lines.push(`[${section}]`);
            for (const item of items) lines.push(`- ${item.text}`);
        }
        return lines.join('\n');
    };
    let text = buildText(selected);
    let tokens = estimateTokens(text);
    while (tokens > budget && selected.length) {
        const removed = selected.pop();
        excluded.push({ recordId: removed.recordId, reason: 'budget' });
        text = buildText(selected);
        tokens = estimateTokens(text);
    }
    const sections = {};
    for (const entry of selected) {
        if (!sections[entry.section]) sections[entry.section] = [];
        sections[entry.section].push(entry);
    }
    return { entries: selected, text, tokens, sections, excluded };
}

export class RetrievalService {
    constructor({
        logger = createLogger({ name: 'nexus:retrieval', level: 'silent' }),
        events = createEventBus({ logger }),
        async = new AsyncOperationManager({ logger }),
        domain = null,
        identity = null,
        persistence = null,
        config = null,
    } = {}) {
        this.logger = logger;
        this.events = events;
        this.async = async;
        this.domain = domain;
        this.identity = identity;
        this.persistence = persistence;
        this.config = config;
        this._providers = new Map();
        this._indexCache = new WeakMap();
    }

    registerProvider(provider) {
        assertPlainObject(provider, 'retrieval provider');
        const id = assertNonEmptyString(provider.id, 'provider.id');
        assertFunction(provider.retrieve, `provider "${id}".retrieve`);
        if (this._providers.has(id)) {
            throw new NexusError(`Retrieval provider "${id}" is already registered`, { code: ErrorCodes.ALREADY_REGISTERED, details: { providerId: id } });
        }
        const record = {
            id,
            priority: Number.isFinite(provider.priority) ? provider.priority : 0,
            retrieve: provider.retrieve,
        };
        this._providers.set(id, record);
        return () => this._providers.delete(id);
    }

    listProviders() {
        return [...this._providers.values()].map(provider => ({ id: provider.id, priority: provider.priority }));
    }

    async retrieve(query, { signal = null, timeoutMs = 0, maxTokens = Infinity, providerIds = null } = {}) {
        const selected = [];
        if (Array.isArray(providerIds)) {
            for (const id of providerIds) {
                const provider = this._providers.get(id);
                if (!provider) throw new NexusError(`Unknown retrieval provider "${id}"`, { code: ErrorCodes.VALIDATION_ERROR, details: { providerId: id } });
                selected.push(provider);
            }
        } else {
            selected.push(...this._providers.values());
        }
        selected.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
        const sections = [];
        const errors = [];
        await this.events.emit('retrieval:started', { query, providerIds: selected.map(item => item.id) });
        for (const provider of selected) {
            await this.events.emit('retrieval:provider:started', { providerId: provider.id });
            try {
                const raw = await this.async.run(`retrieval:${provider.id}`, opSignal => provider.retrieve(query, { signal: opSignal, logger: this.logger, domain: this.domain }), { signal, timeoutMs });
                const normalized = typeof raw === 'string'
                    ? { text: raw, tokens: estimateTokens(raw), priority: provider.priority }
                    : {
                        text: String(raw?.text ?? ''),
                        tokens: Number.isFinite(raw?.tokens) ? raw.tokens : estimateTokens(raw?.text ?? ''),
                        priority: Number.isFinite(raw?.priority) ? raw.priority : provider.priority,
                    };
                sections.push({ providerId: provider.id, ...normalized, included: false });
                await this.events.emit('retrieval:provider:completed', { providerId: provider.id, tokens: normalized.tokens });
            } catch (error) {
                if (isAbortError(error) || signal?.aborted) {
                    await this.events.emit('retrieval:failed', { providerId: provider.id, error });
                    throw error;
                }
                const wrapped = toNexusError(error, { code: ErrorCodes.RETRIEVAL_FAILED });
                errors.push({ providerId: provider.id, error: wrapped });
                await this.events.emit('retrieval:provider:failed', { providerId: provider.id, error: wrapped });
            }
        }
        sections.sort((a, b) => b.priority - a.priority || a.providerId.localeCompare(b.providerId));
        const budget = Number.isFinite(maxTokens) ? Math.max(0, maxTokens) : Infinity;
        let used = 0;
        const included = [];
        for (const section of sections) {
            if (!section.text) continue;
            if (used + section.tokens <= budget) {
                section.included = true;
                used += section.tokens;
                included.push(section.text);
            }
        }
        const report = { text: included.join('\n\n'), sections, errors, tokens: used };
        await this.events.emit('retrieval:completed', { query, tokens: used, sectionCount: sections.length });
        return report;
    }

    _getRetrievalConfig(overrides = {}) {
        const configured = this.config?.get('retrieval') || {};
        const merged = { ...RETRIEVAL_DEFAULTS, ...(isPlainObject(configured) ? configured : {}) };
        if (isPlainObject(overrides)) {
            for (const [key, value] of Object.entries(overrides)) {
                if (value !== undefined) merged[key] = value;
            }
        }
        return merged;
    }

    _getIndex(doc, { storyId, includeGlobal }) {
        if (!isPlainObject(doc) || !Array.isArray(doc.records)) {
            return buildRetrievalIndex(doc, { storyId, includeGlobal });
        }
        const signature = `${doc.records.length}:${doc.records.reduce((sum, record) => sum + (Number.isInteger(record?.revision?.number) ? record.revision.number : 1), 0)}:${storyId}:${includeGlobal}`;
        const cached = this._indexCache.get(doc);
        if (cached && cached.signature === signature) return cached.index;
        const index = buildRetrievalIndex(doc, { storyId, includeGlobal });
        this._indexCache.set(doc, { signature, index });
        return index;
    }

    invalidateCache(doc = null) {
        if (doc) this._indexCache.delete(doc);
        else this._indexCache = new WeakMap();
    }

    retrieveCanonical(doc, options = {}) {
        const config = this._getRetrievalConfig(options.budgets || options);
        const now = Number.isFinite(options.now) ? options.now : Date.now();
        const storyId = String(options.storyId || options.chatId || doc?.metadata?.chatId || doc?.extensions?.ingestion?.chatId || '').trim();
        if (!storyId) {
            return {
                entries: [],
                excluded: [],
                conflicts: [],
                duplicates: [],
                metadata: {
                    storyId: null,
                    query: String(options.query ?? ''),
                    characters: [],
                    sceneId: null,
                    includeGlobal: Boolean(options.includeGlobal ?? config.includeGlobal),
                    candidateCount: 0,
                    includedCount: 0,
                    excludedCount: 0,
                    warnings: ['storyId is required; retrieval never defaults to global.'],
                    generatedAt: new Date(now).toISOString(),
                },
            };
        }
        const includeGlobal = options.includeGlobal !== undefined ? Boolean(options.includeGlobal) : Boolean(config.includeGlobal);
        const index = this._getIndex(doc, { storyId, includeGlobal });
        const requestedCharacters = resolveRequestedCharacters(doc, this.identity, options.characters || options.character || []);
        const sceneInfo = getSceneInfo(doc, storyId, options.sceneId, index);
        const recentMessages = Array.isArray(options.recentMessages) ? options.recentMessages : [];
        const queryText = [
            options.query,
            options.contextText,
            ...recentMessages.map(message => (typeof message === 'string' ? message : (message?.mes || message?.text || message?.content || ''))),
        ].filter(Boolean).join('\n');
        const queryTokens = tokenize(queryText);
        const latestMessageIndex = getLatestMessageIndex(doc);
        const includeObjectiveCanon = options.includeObjectiveCanon !== undefined ? Boolean(options.includeObjectiveCanon) : Boolean(config.includeObjectiveCanon);
        const includeUncertain = options.includeUncertain !== undefined ? Boolean(options.includeUncertain) : Boolean(config.includeUncertain);
        const context = {
            index,
            requestedCharacters,
            sceneInfo,
            queryTokens,
            now,
            config,
            latestMessageIndex,
            includeObjectiveCanon,
            includeUncertain,
        };
        const entries = [];
        const excluded = [];
        for (const record of index.records) {
            const evaluated = evaluateRecord(record, context);
            if (!evaluated.include) {
                excluded.push({ recordId: record.id, type: record.type, reason: evaluated.reason });
                continue;
            }
            evaluated.entry._record = record;
            entries.push(evaluated.entry);
        }
        const { entries: deduped, duplicates, conflicts } = dedupeAndDetectConflicts(entries);
        deduped.sort((a, b) => b.score - a.score || a.recordId.localeCompare(b.recordId));
        const metadata = {
            storyId,
            chatId: options.chatId || null,
            query: String(options.query ?? ''),
            characters: requestedCharacters.map(character => ({ id: character.id || null, name: character.name })),
            sceneId: sceneInfo.sceneId,
            includeGlobal,
            includeObjectiveCanon,
            includeUncertain,
            candidateCount: index.records.length,
            includedCount: deduped.length,
            excludedCount: excluded.length,
            dedupedCount: duplicates.length,
            conflictCount: conflicts.length,
            warnings: [],
            generatedAt: new Date(now).toISOString(),
        };
        return { entries: deduped, excluded, conflicts, duplicates, metadata, sceneInfo };
    }

    buildContext(doc, options = {}) {
        const config = this._getRetrievalConfig(options.budgets || options);
        const now = Number.isFinite(options.now) ? options.now : Date.now();
        const retrieval = this.retrieveCanonical(doc, { ...options, now, budgets: config });
        const staticEntries = retrieval.entries.filter(entry => entry.context === 'static');
        const dynamicEntries = retrieval.entries.filter(entry => entry.context === 'dynamic');
        const maxTokens = Math.max(0, Number.isFinite(config.maxTokens) ? config.maxTokens : RETRIEVAL_DEFAULTS.maxTokens);
        const staticBudget = Math.min(maxTokens, Math.max(0, Number.isFinite(config.staticTokens) ? config.staticTokens : RETRIEVAL_DEFAULTS.staticTokens));
        const staticPacked = packEntries(staticEntries, {
            budget: staticBudget,
            maxRecords: Math.max(0, Number.isInteger(config.maxStaticRecords) ? config.maxStaticRecords : RETRIEVAL_DEFAULTS.maxStaticRecords),
            header: 'Static context:',
        });
        const dynamicBudget = Math.min(
            Math.max(0, Number.isFinite(config.dynamicTokens) ? config.dynamicTokens : RETRIEVAL_DEFAULTS.dynamicTokens),
            Math.max(0, maxTokens - staticPacked.tokens),
        );
        const dynamicPacked = packEntries(dynamicEntries, {
            budget: dynamicBudget,
            maxRecords: Math.max(0, Number.isInteger(config.maxDynamicRecords) ? config.maxDynamicRecords : RETRIEVAL_DEFAULTS.maxDynamicRecords),
            header: 'Dynamic context:',
        });
        let finalText = [staticPacked.text, dynamicPacked.text].filter(Boolean).join('\n\n');
        let finalTokens = estimateTokens(finalText);
        while (finalTokens > maxTokens && dynamicPacked.entries.length) {
            const removed = dynamicPacked.entries.pop();
            dynamicPacked.excluded.push({ recordId: removed.recordId, reason: 'total_budget' });
            const repacked = packEntries(dynamicPacked.entries, {
                budget: dynamicBudget,
                maxRecords: dynamicPacked.entries.length,
                header: 'Dynamic context:',
            });
            dynamicPacked.entries = repacked.entries;
            dynamicPacked.text = repacked.text;
            dynamicPacked.tokens = repacked.tokens;
            dynamicPacked.sections = repacked.sections;
            dynamicPacked.excluded.push(...repacked.excluded);
            finalText = [staticPacked.text, dynamicPacked.text].filter(Boolean).join('\n\n');
            finalTokens = estimateTokens(finalText);
        }
        const excluded = [...retrieval.excluded, ...staticPacked.excluded, ...dynamicPacked.excluded];
        const explanations = [...staticPacked.entries, ...dynamicPacked.entries].map(entry => ({
            recordId: entry.recordId,
            type: entry.type,
            section: entry.section,
            context: entry.context,
            score: entry.score,
            reasons: [...entry.reasons],
            explanation: entry.explanation,
            awareness: entry.awareness,
            certainty: entry.certainty,
            confidence: entry.confidence,
            protection: entry.protection,
            conflict: entry.conflict,
            duplicateRecordIds: [...entry.duplicateRecordIds],
        }));
        const metadata = {
            ...retrieval.metadata,
            budgets: {
                maxTokens,
                staticTokens: staticBudget,
                dynamicTokens: dynamicBudget,
                maxRecords: config.maxRecords,
                maxStaticRecords: config.maxStaticRecords,
                maxDynamicRecords: config.maxDynamicRecords,
            },
            tokens: {
                static: staticPacked.tokens,
                dynamic: dynamicPacked.tokens,
                total: finalTokens,
            },
            includedCount: staticPacked.entries.length + dynamicPacked.entries.length,
            excludedCount: excluded.length,
            explanations,
            excluded,
            conflicts: retrieval.conflicts,
            duplicates: retrieval.duplicates,
        };
        return {
            static: {
                text: staticPacked.text,
                entries: staticPacked.entries,
                tokens: staticPacked.tokens,
                sections: staticPacked.sections,
            },
            dynamic: {
                text: dynamicPacked.text,
                entries: dynamicPacked.entries,
                tokens: dynamicPacked.tokens,
                sections: dynamicPacked.sections,
            },
            metadata,
            text: finalText,
            tokens: finalTokens,
            explanations,
            conflicts: retrieval.conflicts,
            excluded,
            warnings: metadata.warnings,
        };
    }

    async retrieveFromStore(chatId, options = {}) {
        if (!this.persistence || typeof this.persistence.load !== 'function') {
            throw new NexusError('Canonical persistence is not available for store retrieval', { code: ErrorCodes.NOT_INITIALIZED });
        }
        const now = Number.isFinite(options.now) ? options.now : Date.now();
        const doc = await this.persistence.load(chatId, { now });
        if (!doc) {
            return this.buildContext(null, { ...options, chatId, storyId: options.storyId || chatId, now });
        }
        return this.buildContext(doc, { ...options, chatId, storyId: options.storyId || chatId, now });
    }

    dispose() {
        this._providers.clear();
        this._indexCache = new WeakMap();
    }
}

export function createRetrievalModule() {
    return defineModule({
        id: 'retrieval.service',
        layer: 'retrieval',
        version: '2.0.0',
        description: 'Retrieval pipeline, provider registry and canonical context construction',
        dependencies: ['domain.memory'],
        optionalDependencies: ['domain.identity', 'persistence.canonical'],
        provides: ['retrieval.service'],
        requires: ['domain.memory'],
        init(ctx) {
            const service = new RetrievalService({
                logger: ctx.logger,
                events: ctx.events,
                async: ctx.async,
                domain: ctx.getService('domain.memory'),
                identity: ctx.hasService('domain.identity') ? ctx.getService('domain.identity') : null,
                persistence: ctx.hasService('persistence.canonical') ? ctx.getService('persistence.canonical') : null,
                config: ctx.config,
            });
            ctx.provide('retrieval.service', service);
        },
        dispose(ctx) {
            if (ctx.hasService('retrieval.service')) ctx.getService('retrieval.service').dispose();
        },
    });
}
