import { deepClone, isPlainObject } from '../core/validation.js';
import { getEvidenceProfile, isEstablishedTruth } from '../ingestion/evidence.js';
import { getWkwFact } from '../wkw/knowledge-index.js';
import { getCharacterKnowledge, buildObjectiveCanonView } from '../epistemic/state.js';
import { getDisclosureHistory, getPublicStatus } from '../epistemic/disclosure.js';
import { getTemporalDimensions, getStateHistory } from '../temporal/chronology.js';
import { filterRecordsByStory } from '../reconciliation/story-isolation.js';

function emptyView(view, storyId, warning) {
    return {
        view,
        storyId: storyId || null,
        generatedAt: new Date().toISOString(),
        entries: [],
        sections: {},
        warnings: warning ? [warning] : [],
    };
}

function isActive(record) {
    const status = record?.lifecycle?.status || 'active';
    return status === 'active';
}

function isHistorical(record) {
    const status = record?.lifecycle?.status || 'active';
    return ['superseded', 'disproved', 'expired', 'archived', 'quarantined'].includes(status);
}

function recordTitle(record) {
    return record?.title || record?.name || record?.statement || record?.summary || record?.claim || record?.description || record?.id || '';
}

function recordText(record) {
    return record?.description || record?.summary || record?.statement || record?.content || record?.claim || record?.title || record?.name || '';
}

function evidenceRefs(record) {
    if (!Array.isArray(record?.sourceEvidence)) return [];
    return record.sourceEvidence
        .map(item => item?.ref || (item?.messageId ? `message:${item.messageId}` : null))
        .filter(Boolean);
}

function certaintyFor(record) {
    if (isHistorical(record)) return 'historical';
    const conflicts = Array.isArray(record?.extensions?.reconciliation?.conflicts) ? record.extensions.reconciliation.conflicts : [];
    if (conflicts.some(conflict => conflict?.status === 'unresolved')) return 'disputed';
    if (record?.type === 'knowledge_claim') {
        if (record.truthStatus === 'disputed') return 'disputed';
        if (record.truthStatus === 'true') return 'confirmed';
        if (record.truthStatus === 'false') return 'disproved';
        return isEstablishedTruth(record) ? 'confirmed' : 'uncertain';
    }
    return isEstablishedTruth(record) ? 'confirmed' : 'uncertain';
}

function normalizeText(text) {
    return String(text ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function dedupeEntries(entries, keyFn) {
    const seen = new Set();
    const out = [];
    for (const entry of entries) {
        const key = keyFn(entry);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(entry);
    }
    return out;
}

function sortByChronology(entries) {
    return [...entries].sort((a, b) => {
        const seqA = Number.isFinite(a.sequence) ? a.sequence : null;
        const seqB = Number.isFinite(b.sequence) ? b.sequence : null;
        if (seqA !== null && seqB !== null && seqA !== seqB) return seqA - seqB;
        const timeA = a.temporal?.eventTime?.value || '';
        const timeB = b.temporal?.eventTime?.value || '';
        if (timeA && timeB && timeA !== timeB) return timeA.localeCompare(timeB);
        if (timeA && !timeB) return -1;
        if (!timeA && timeB) return 1;
        return String(a.recordId || '').localeCompare(String(b.recordId || ''));
    });
}

function entityNameMap(records) {
    const map = new Map();
    for (const record of records) {
        if (record?.type === 'entity') map.set(record.id, record.name || record.id);
    }
    return map;
}

function characterLabel(character) {
    if (!character) return null;
    if (isPlainObject(character)) return { id: character.id || null, name: character.name || character.characterName || character.id || null };
    return { id: null, name: String(character) };
}

function isSecretRecord(record) {
    if (!isPlainObject(record)) return false;
    if (record.protection?.level === 'secret') return true;
    if (record.extensions?.secret === true || record.extensions?.classification === 'secret' || record.extensions?.secretClassification === true) return true;
    return record.type === 'knowledge_claim' && isPlainObject(record.extensions?.wkw);
}

function isPinnedRecord(record) {
    if (!isPlainObject(record)) return false;
    const protection = isPlainObject(record.protection) ? record.protection : {};
    const reconciliation = isPlainObject(record.extensions?.reconciliation) ? record.extensions.reconciliation : {};
    if (['canon', 'pinned', 'manual', 'locked', 'protected'].includes(protection.level)) return true;
    if (protection.pinned === true || protection.manual === true || protection.locked === true) return true;
    if (reconciliation.pinned === true || reconciliation.manualProtected === true) return true;
    return isPlainObject(reconciliation.fieldLocks) && Object.keys(reconciliation.fieldLocks).length > 0;
}

function protectionPrecedence(record) {
    const protection = isPlainObject(record?.protection) ? record.protection : {};
    const reconciliation = isPlainObject(record?.extensions?.reconciliation) ? record.extensions.reconciliation : {};
    const rules = [];
    if (isPlainObject(reconciliation.fieldLocks) && Object.keys(reconciliation.fieldLocks).length > 0) rules.push('user_field_lock');
    if (protection.manual === true || protection.level === 'manual' || protection.level === 'locked' || reconciliation.manualProtected === true) rules.push('manual_protection');
    if (protection.pinned === true || protection.level === 'canon' || protection.level === 'pinned' || reconciliation.pinned === true) rules.push('pinned_protection');
    if (protection.level === 'protected') rules.push('protected');
    return rules;
}

function secretStatus(record, publicStatus, knownBy, unknownTo, characterStates) {
    if (publicStatus.publiclyKnown || publicStatus.publicStatus === 'public') return 'publicly_revealed';
    const states = isPlainObject(characterStates) ? Object.values(characterStates) : [];
    if (states.some(state => state?.partial === true)) return 'partially_disclosed';
    if (knownBy.length > 0 && unknownTo.length > 0) return 'partially_disclosed';
    if (knownBy.length > 0) return 'privately_known';
    return 'undisclosed';
}

export function buildRollingRecaps(doc, storyId, options = {}, services = {}) {
    if (!storyId) return emptyView('rolling_recaps', null, 'storyId is required; views never default to global.');
    const records = filterRecordsByStory(doc, storyId, { includeGlobal: Boolean(options.includeGlobal) });
    const filteredDoc = { ...doc, records };
    const includeHistorical = options.includeHistorical !== false;
    const character = options.character || null;
    const includeObjectiveCanon = character ? options.includeObjectiveCanon === true : true;
    const byId = new Map(records.map(record => [record.id, record]));
    const recaps = [];
    const coveredByRecaps = new Set();
    if (!character || includeObjectiveCanon) {
        for (const record of records.filter(item => item.type === 'recap' && (includeHistorical || isActive(item)))) {
            const covered = [...(record.actorIds || []), ...(record.eventIds || []), ...(record.factIds || [])];
            for (const id of covered) coveredByRecaps.add(id);
            const summary = character && services.epistemic
                ? services.epistemic.redactTextForCharacter(filteredDoc, character, record.summary || '')
                : (record.summary || '');
            recaps.push({
                recordId: record.id,
                type: 'recap',
                title: record.title || 'Recap',
                text: summary,
                sequence: Number.isFinite(record.sequence) ? record.sequence : null,
                coveredRecordIds: covered,
                certainty: certaintyFor(record),
                awareness: 'objective_canon',
                characterKnowledge: false,
                sourceEvidence: evidenceRefs(record),
                temporal: getTemporalDimensions(record),
                revision: record.revision?.number ?? 1,
                lifecycle: record.lifecycle?.status || 'active',
            });
        }
    }
    const events = [];
    if (includeObjectiveCanon) {
        for (const record of records.filter(item => item.type === 'event' && !item.extensions?.scene && (includeHistorical || isActive(item)) && !coveredByRecaps.has(item.id))) {
            events.push({
                recordId: record.id,
                type: 'event',
                title: record.title || 'Event',
                text: record.description || record.title || '',
                certainty: certaintyFor(record),
                awareness: character ? 'objective_canon' : 'objective_canon',
                characterKnowledge: false,
                sourceEvidence: evidenceRefs(record),
                temporal: getTemporalDimensions(record),
                revision: record.revision?.number ?? 1,
                lifecycle: record.lifecycle?.status || 'active',
            });
        }
    }
    const relationships = [];
    if (includeObjectiveCanon) {
        const names = entityNameMap(records);
        for (const record of records.filter(item => item.type === 'relationship' && (includeHistorical || isActive(item)))) {
            relationships.push({
                recordId: record.id,
                type: 'relationship',
                title: `${names.get(record.fromId) || record.fromId} ${record.relationshipType} ${names.get(record.toId) || record.toId}`,
                text: record.description || '',
                fromId: record.fromId,
                toId: record.toId,
                relationshipType: record.relationshipType,
                certainty: certaintyFor(record),
                awareness: 'objective_canon',
                characterKnowledge: false,
                sourceEvidence: evidenceRefs(record),
                temporal: getTemporalDimensions(record),
                revision: record.revision?.number ?? 1,
                lifecycle: record.lifecycle?.status || 'active',
            });
        }
    }
    const characterDevelopments = [];
    if (includeObjectiveCanon) {
        const names = entityNameMap(records);
        for (const record of records.filter(item => item.type === 'state' && (includeHistorical || isActive(item)))) {
            const current = services.temporal ? services.temporal.isStateCurrent(record) : { current: isActive(record), reason: 'lifecycle' };
            characterDevelopments.push({
                recordId: record.id,
                type: 'state',
                title: `${names.get(record.subjectId) || record.subjectId}: ${record.stateType}`,
                text: record.description || String(record.value ?? ''),
                subjectId: record.subjectId,
                stateType: record.stateType,
                value: record.value,
                current: current.current,
                certainty: certaintyFor(record),
                awareness: 'objective_canon',
                characterKnowledge: false,
                sourceEvidence: evidenceRefs(record),
                temporal: getTemporalDimensions(record),
                revision: record.revision?.number ?? 1,
                lifecycle: record.lifecycle?.status || 'active',
            });
        }
    }
    const unresolved = [];
    for (const record of records.filter(item => item.type === 'knowledge_claim' && (includeHistorical || isActive(item)))) {
        const uncertain = record.truthStatus === 'unknown' || record.truthStatus === 'disputed' || !isEstablishedTruth(record);
        if (!uncertain) continue;
        if (character) {
            const state = services.epistemic
                ? services.epistemic.getCharacterKnowledge(record, character, filteredDoc)
                : getCharacterKnowledge(record, character);
            if (!(state.knows || state.believes || state.suspects || state.conceals || state.partial)) continue;
            unresolved.push({
                recordId: record.id,
                type: 'knowledge_claim',
                title: getWkwFact(record) || record.claim || 'Unresolved claim',
                text: getWkwFact(record) || record.claim || '',
                truthStatus: record.truthStatus || 'unknown',
                certainty: certaintyFor(record),
                awareness: 'character_knowledge',
                characterKnowledge: true,
                characterState: state,
                sourceEvidence: evidenceRefs(record),
                temporal: getTemporalDimensions(record),
                revision: record.revision?.number ?? 1,
                lifecycle: record.lifecycle?.status || 'active',
            });
        } else {
            unresolved.push({
                recordId: record.id,
                type: 'knowledge_claim',
                title: getWkwFact(record) || record.claim || 'Unresolved claim',
                text: getWkwFact(record) || record.claim || '',
                truthStatus: record.truthStatus || 'unknown',
                certainty: certaintyFor(record),
                awareness: 'objective_canon',
                characterKnowledge: false,
                sourceEvidence: evidenceRefs(record),
                temporal: getTemporalDimensions(record),
                revision: record.revision?.number ?? 1,
                lifecycle: record.lifecycle?.status || 'active',
            });
        }
    }
    const dedupedRecaps = dedupeEntries(sortByChronology(recaps), entry => normalizeText(entry.text) || entry.recordId);
    const dedupedEvents = dedupeEntries(sortByChronology(events), entry => normalizeText(entry.text) || entry.recordId);
    const dedupedRelationships = dedupeEntries(sortByChronology(relationships), entry => normalizeText(entry.title) || entry.recordId);
    const dedupedDevelopments = dedupeEntries(sortByChronology(characterDevelopments), entry => normalizeText(entry.text) || entry.recordId);
    const dedupedUnresolved = dedupeEntries(sortByChronology(unresolved), entry => normalizeText(entry.text) || entry.recordId);
    const entries = [...dedupedRecaps, ...dedupedEvents, ...dedupedRelationships, ...dedupedDevelopments, ...dedupedUnresolved];
    return {
        view: 'rolling_recaps',
        storyId,
        character: characterLabel(character),
        generatedAt: new Date().toISOString(),
        sections: {
            recaps: dedupedRecaps,
            events: dedupedEvents,
            relationships: dedupedRelationships,
            characterDevelopments: dedupedDevelopments,
            unresolved: dedupedUnresolved,
        },
        entries,
        warnings: [],
    };
}

export function buildChapterArchives(doc, storyId, options = {}, services = {}) {
    if (!storyId) return emptyView('chapter_archives', null, 'storyId is required; views never default to global.');
    const records = filterRecordsByStory(doc, storyId, { includeGlobal: Boolean(options.includeGlobal) });
    const includeHistorical = options.includeHistorical !== false;
    const byId = new Map(records.map(record => [record.id, record]));
    const chapters = [];
    const coveredEventIds = new Set();
    for (const record of records.filter(item => item.type === 'chapter' && (includeHistorical || isActive(item)))) {
        const recapIds = Array.isArray(record.recapIds) ? record.recapIds : [];
        const eventIds = Array.isArray(record.eventIds) ? record.eventIds : [];
        const missingReferences = [];
        const events = [];
        for (const eventId of eventIds) {
            coveredEventIds.add(eventId);
            const event = byId.get(eventId);
            if (!event) {
                missingReferences.push(eventId);
                continue;
            }
            events.push({
                recordId: event.id,
                title: event.title || 'Event',
                text: event.description || event.title || '',
                temporal: getTemporalDimensions(event),
                sourceEvidence: evidenceRefs(event),
                lifecycle: event.lifecycle?.status || 'active',
                certainty: certaintyFor(event),
            });
        }
        const recaps = [];
        for (const recapId of recapIds) {
            const recap = byId.get(recapId);
            if (!recap) {
                missingReferences.push(recapId);
                continue;
            }
            for (const eventId of recap.eventIds || []) coveredEventIds.add(eventId);
            recaps.push({
                recordId: recap.id,
                title: recap.title || 'Recap',
                summary: recap.summary || '',
                sequence: Number.isFinite(recap.sequence) ? recap.sequence : null,
                sourceEvidence: evidenceRefs(recap),
                lifecycle: recap.lifecycle?.status || 'active',
            });
        }
        const messageRange = isPlainObject(record.messageRange) ? deepClone(record.messageRange) : null;
        const mergedFrom = Array.isArray(record.extensions?.chapter?.mergedFrom)
            ? [...record.extensions.chapter.mergedFrom]
            : (Array.isArray(record.extensions?.mergedFrom) ? [...record.extensions.mergedFrom] : []);
        chapters.push({
            recordId: record.id,
            title: record.title || 'Chapter',
            summary: record.summary || '',
            sequence: Number.isFinite(record.sequence) ? record.sequence : null,
            tags: Array.isArray(record.tags) ? [...record.tags] : [],
            messageRange,
            recapIds,
            eventIds,
            recaps,
            events: sortByChronology(events),
            coverage: {
                from: messageRange?.from ?? null,
                to: messageRange?.to ?? null,
                complete: Boolean(messageRange || eventIds.length),
                missingReferences,
            },
            mergedFrom,
            historical: isHistorical(record),
            lifecycle: record.lifecycle?.status || 'active',
            revision: record.revision?.number ?? 1,
            sourceEvidence: evidenceRefs(record),
            temporal: getTemporalDimensions(record),
            certainty: certaintyFor(record),
        });
    }
    const unassignedEvents = records
        .filter(record => record.type === 'event' && !record.extensions?.scene && isActive(record) && !coveredEventIds.has(record.id))
        .map(record => ({
            recordId: record.id,
            title: record.title || 'Event',
            text: record.description || record.title || '',
            temporal: getTemporalDimensions(record),
            sourceEvidence: evidenceRefs(record),
            lifecycle: record.lifecycle?.status || 'active',
            certainty: certaintyFor(record),
        }));
    return {
        view: 'chapter_archives',
        storyId,
        generatedAt: new Date().toISOString(),
        chapters: sortByChronology(chapters),
        unassignedEvents: sortByChronology(unassignedEvents),
        entries: sortByChronology(chapters),
        warnings: [],
    };
}

export function buildDynamicWiki(doc, storyId, options = {}, services = {}) {
    if (!storyId) return emptyView('dynamic_wiki', null, 'storyId is required; views never default to global.');
    const records = filterRecordsByStory(doc, storyId, { includeGlobal: Boolean(options.includeGlobal) });
    const includeHistorical = options.includeHistorical !== false;
    const names = entityNameMap(records);
    const entityGroups = new Map();
    for (const record of records.filter(item => item.type === 'entity' && (includeHistorical || isActive(item)))) {
        const key = `${record.entityType || 'custom'}|${normalizeText(record.name)}`;
        const entry = {
            recordId: record.id,
            type: 'entity',
            name: record.name || '',
            entityType: record.entityType || 'custom',
            classification: isPlainObject(record.classification) ? deepClone(record.classification) : {},
            aliases: Array.isArray(record.aliases) ? [...record.aliases] : [],
            titles: Array.isArray(record.titles) ? [...record.titles] : [],
            description: record.description || '',
            attributes: isPlainObject(record.attributes) ? deepClone(record.attributes) : {},
            certainty: certaintyFor(record),
            historical: isHistorical(record),
            lifecycle: record.lifecycle?.status || 'active',
            revision: record.revision?.number ?? 1,
            sourceEvidence: evidenceRefs(record),
            temporal: getTemporalDimensions(record),
            duplicateIds: [],
        };
        const existing = entityGroups.get(key);
        if (existing) {
            existing.duplicateIds.push(record.id);
            if (existing.historical && !entry.historical) {
                entityGroups.set(key, { ...entry, duplicateIds: [existing.recordId, ...existing.duplicateIds] });
            }
        } else {
            entityGroups.set(key, entry);
        }
    }
    const entities = [...entityGroups.values()];
    const relationships = records
        .filter(record => record.type === 'relationship' && (includeHistorical || isActive(record)))
        .map(record => ({
            recordId: record.id,
            type: 'relationship',
            fromId: record.fromId,
            toId: record.toId,
            fromName: names.get(record.fromId) || record.fromId,
            toName: names.get(record.toId) || record.toId,
            relationshipType: record.relationshipType,
            description: record.description || '',
            direction: record.direction || 'directed',
            certainty: certaintyFor(record),
            historical: isHistorical(record),
            lifecycle: record.lifecycle?.status || 'active',
            revision: record.revision?.number ?? 1,
            sourceEvidence: evidenceRefs(record),
            temporal: getTemporalDimensions(record),
        }));
    const facts = records
        .filter(record => record.type === 'fact' && (includeHistorical || isActive(record)))
        .map(record => ({
            recordId: record.id,
            type: 'fact',
            statement: record.statement || '',
            subjectId: record.subjectId || '',
            subjectName: names.get(record.subjectId) || record.subjectId || '',
            predicate: record.predicate || '',
            value: record.value,
            certainty: certaintyFor(record),
            historical: isHistorical(record),
            lifecycle: record.lifecycle?.status || 'active',
            revision: record.revision?.number ?? 1,
            sourceEvidence: evidenceRefs(record),
            temporal: getTemporalDimensions(record),
        }));
    const events = records
        .filter(record => record.type === 'event' && !record.extensions?.scene && !record.extensions?.disclosure && (includeHistorical || isActive(record)))
        .map(record => ({
            recordId: record.id,
            type: 'event',
            title: record.title || 'Event',
            description: record.description || '',
            certainty: certaintyFor(record),
            historical: isHistorical(record),
            lifecycle: record.lifecycle?.status || 'active',
            revision: record.revision?.number ?? 1,
            sourceEvidence: evidenceRefs(record),
            temporal: getTemporalDimensions(record),
        }));
    const rules = records
        .filter(record => record.type === 'rule' && (includeHistorical || isActive(record)))
        .map(record => ({
            recordId: record.id,
            type: 'rule',
            name: record.name || '',
            description: record.description || '',
            ruleType: record.ruleType || 'world_rule',
            enforcement: record.enforcement || 'soft',
            conditions: Array.isArray(record.conditions) ? deepClone(record.conditions) : [],
            effects: Array.isArray(record.effects) ? deepClone(record.effects) : [],
            certainty: certaintyFor(record),
            historical: isHistorical(record),
            lifecycle: record.lifecycle?.status || 'active',
            revision: record.revision?.number ?? 1,
            sourceEvidence: evidenceRefs(record),
            temporal: getTemporalDimensions(record),
        }));
    const customLore = records
        .filter(record => isPlainObject(record.extensions?.customLore) || isPlainObject(record.extensions?.worldbuilding) || (record.type === 'entity' && record.entityType === 'custom'))
        .map(record => ({
            recordId: record.id,
            type: record.type,
            title: recordTitle(record),
            text: recordText(record),
            data: deepClone(record.extensions?.customLore || record.extensions?.worldbuilding || record.attributes || {}),
            certainty: certaintyFor(record),
            historical: isHistorical(record),
            lifecycle: record.lifecycle?.status || 'active',
            revision: record.revision?.number ?? 1,
            sourceEvidence: evidenceRefs(record),
            temporal: getTemporalDimensions(record),
        }));
    const entries = [...entities, ...relationships, ...facts, ...events, ...rules, ...customLore];
    return {
        view: 'dynamic_wiki',
        storyId,
        generatedAt: new Date().toISOString(),
        sections: { entities, relationships, facts, events, rules, customLore },
        entries,
        warnings: [],
    };
}

export function buildCharacterStates(doc, storyId, options = {}, services = {}) {
    if (!storyId) return emptyView('character_states', null, 'storyId is required; views never default to global.');
    const records = filterRecordsByStory(doc, storyId, { includeGlobal: Boolean(options.includeGlobal) });
    const filteredDoc = { ...doc, records };
    const names = entityNameMap(records);
    const states = records
        .filter(record => record.type === 'state')
        .map(record => {
            const current = services.temporal ? services.temporal.isStateCurrent(record) : { current: isActive(record), reason: 'lifecycle' };
            const persistence = isPlainObject(record.extensions?.temporal?.statePersistence) ? deepClone(record.extensions.temporal.statePersistence) : null;
            const stateHistory = services.temporal ? services.temporal.getStateHistory(record) : getStateHistory(record);
            return {
                recordId: record.id,
                type: 'state',
                subjectId: record.subjectId,
                subjectName: names.get(record.subjectId) || record.subjectId,
                stateType: record.stateType,
                value: record.value,
                description: record.description || '',
                current: current.current,
                currentReason: current.reason,
                lifecycle: record.lifecycle?.status || 'active',
                historical: isHistorical(record),
                temporary: persistence?.persistence === 'temporary',
                persistence,
                stateHistory,
                previousStateId: record.previousStateId || null,
                temporal: getTemporalDimensions(record),
                sourceEvidence: evidenceRefs(record),
                revision: record.revision?.number ?? 1,
                certainty: certaintyFor(record),
            };
        });
    const currentStates = states.filter(state => state.current);
    const historicalStates = states.filter(state => !state.current);
    const temporaryStates = states.filter(state => state.temporary);
    const transitions = states
        .filter(state => state.stateHistory.length > 0 || state.previousStateId)
        .map(state => ({
            recordId: state.recordId,
            subjectId: state.subjectId,
            subjectName: state.subjectName,
            previousStateId: state.previousStateId,
            history: state.stateHistory,
        }));
    const characterEntities = options.character
        ? [options.character]
        : records.filter(record => record.type === 'entity' && record.entityType === 'character');
    const characterKnowledge = [];
    for (const character of characterEntities) {
        const view = services.epistemic
            ? services.epistemic.getCharacterKnowledgeView(filteredDoc, character, { includeBeliefs: true, includeSuspects: true, includePartial: true, includeConcealment: true })
            : [];
        const label = characterLabel(character);
        characterKnowledge.push({
            characterId: label?.id || null,
            characterName: label?.name || null,
            entries: view,
        });
    }
    const objectiveCanon = options.includeObjectiveCanon
        ? buildObjectiveCanonView({ ...doc, records })
        : [];
    return {
        view: 'character_states',
        storyId,
        generatedAt: new Date().toISOString(),
        states,
        currentStates,
        historicalStates,
        temporaryStates,
        transitions,
        characterKnowledge,
        objectiveCanon,
        entries: states,
        warnings: [],
    };
}

export function buildSecrets(doc, storyId, options = {}, services = {}) {
    if (!storyId) return emptyView('secrets', null, 'storyId is required; views never default to global.');
    const records = filterRecordsByStory(doc, storyId, { includeGlobal: Boolean(options.includeGlobal) });
    const filteredDoc = { ...doc, records };
    const character = options.character || null;
    const secrets = [];
    for (const record of records.filter(isSecretRecord)) {
        const wkw = isPlainObject(record.extensions?.wkw) ? record.extensions.wkw : {};
        const knownBy = Array.isArray(wkw.knownBy) ? [...wkw.knownBy] : [];
        const unknownTo = Array.isArray(wkw.unknownTo) ? [...wkw.unknownTo] : [];
        const suspectedBy = Array.isArray(wkw.suspectedBy) ? [...wkw.suspectedBy] : [];
        const falseBeliefs = Array.isArray(wkw.falseBeliefs) ? deepClone(wkw.falseBeliefs) : [];
        const hidingFrom = Array.isArray(wkw.hidingFrom) ? [...wkw.hidingFrom] : [];
        const characterStates = isPlainObject(wkw.characterStates) ? deepClone(wkw.characterStates) : {};
        const publicStatus = services.epistemic ? services.epistemic.getPublicStatus(record) : getPublicStatus(record);
        const disclosureHistory = services.epistemic ? services.epistemic.getDisclosureHistory(filteredDoc, record.id) : getDisclosureHistory(filteredDoc, record.id);
        const status = secretStatus(record, publicStatus, knownBy, unknownTo, characterStates);
        const fact = getWkwFact(record) || record.claim || record.statement || record.title || record.name || '';
        let characterKnowledge = null;
        if (character) {
            characterKnowledge = services.epistemic
                ? services.epistemic.getCharacterKnowledge(record, character, filteredDoc)
                : getCharacterKnowledge(record, character);
            const aware = characterKnowledge.knows || characterKnowledge.believes || characterKnowledge.suspects || characterKnowledge.conceals || characterKnowledge.partial;
            if (!aware) continue;
        }
        secrets.push({
            recordId: record.id,
            type: record.type,
            fact,
            status,
            publicStatus,
            knownBy,
            unknownTo,
            suspectedBy,
            falseBeliefs,
            hidingFrom,
            characterStates,
            disclosureHistory,
            aspects: Array.isArray(wkw.aspects) ? [...wkw.aspects] : [],
            characterKnowledge,
            certainty: certaintyFor(record),
            historical: isHistorical(record),
            lifecycle: record.lifecycle?.status || 'active',
            revision: record.revision?.number ?? 1,
            sourceEvidence: evidenceRefs(record),
            temporal: getTemporalDimensions(record),
        });
    }
    const sections = {
        undisclosed: secrets.filter(secret => secret.status === 'undisclosed'),
        partiallyDisclosed: secrets.filter(secret => secret.status === 'partially_disclosed'),
        privatelyKnown: secrets.filter(secret => secret.status === 'privately_known'),
        publiclyRevealed: secrets.filter(secret => secret.status === 'publicly_revealed'),
    };
    return {
        view: 'secrets',
        storyId,
        character: characterLabel(character),
        generatedAt: new Date().toISOString(),
        secrets,
        sections,
        entries: secrets,
        warnings: [],
    };
}

export function buildPinnedCanon(doc, storyId, options = {}, services = {}) {
    if (!storyId) return emptyView('pinned_canon', null, 'storyId is required; views never default to global.');
    const records = filterRecordsByStory(doc, storyId, { includeGlobal: Boolean(options.includeGlobal) });
    const entries = [];
    const allConflicts = [];
    for (const record of records.filter(isPinnedRecord)) {
        const protection = isPlainObject(record.protection) ? deepClone(record.protection) : {};
        const reconciliation = isPlainObject(record.extensions?.reconciliation) ? record.extensions.reconciliation : {};
        const fieldLocks = isPlainObject(reconciliation.fieldLocks) ? deepClone(reconciliation.fieldLocks) : {};
        const conflicts = Array.isArray(reconciliation.conflicts) ? deepClone(reconciliation.conflicts) : [];
        const decisions = Array.isArray(reconciliation.decisions) ? deepClone(reconciliation.decisions) : [];
        for (const conflict of conflicts) allConflicts.push({ recordId: record.id, ...conflict });
        entries.push({
            recordId: record.id,
            type: record.type,
            title: recordTitle(record),
            text: recordText(record),
            protection,
            fieldLocks,
            precedence: protectionPrecedence(record),
            conflicts,
            proposedChanges: conflicts.map(conflict => ({
                field: conflict.field || null,
                proposedValue: conflict.proposedValue,
                explanation: conflict.explanation || '',
                status: conflict.status || 'unresolved',
            })),
            decisions: decisions.slice(-5),
            certainty: certaintyFor(record),
            historical: isHistorical(record),
            lifecycle: record.lifecycle?.status || 'active',
            revision: record.revision?.number ?? 1,
            sourceEvidence: evidenceRefs(record),
            temporal: getTemporalDimensions(record),
        });
    }
    return {
        view: 'pinned_canon',
        storyId,
        generatedAt: new Date().toISOString(),
        entries,
        conflicts: allConflicts,
        warnings: [],
    };
}

export function computeView(doc, viewName, options = {}, services = {}) {
    if (viewName === 'rolling_recaps') return buildRollingRecaps(doc, options.storyId, options, services);
    if (viewName === 'chapter_archives') return buildChapterArchives(doc, options.storyId, options, services);
    if (viewName === 'dynamic_wiki') return buildDynamicWiki(doc, options.storyId, options, services);
    if (viewName === 'character_states') return buildCharacterStates(doc, options.storyId, options, services);
    if (viewName === 'secrets') return buildSecrets(doc, options.storyId, options, services);
    if (viewName === 'pinned_canon') return buildPinnedCanon(doc, options.storyId, options, services);
    return emptyView(viewName, options.storyId, `Unknown view "${viewName}".`);
}
