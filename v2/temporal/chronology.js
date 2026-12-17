import { ErrorCodes, NexusError } from '../core/errors.js';
import { deepClone, isPlainObject } from '../core/validation.js';
import {
    appendHistory,
    evidenceRefsFrom,
    isoNow,
    normalizeEvidenceList,
    resolveCharacter,
} from '../epistemic/state.js';
import { TEMPORAL_RELATIONS } from './constants.js';
import {
    compareIntervals,
    parseStoryTimestamp,
    parseTemporalRange,
    toComparableInterval,
} from './timestamps.js';

function ensureParsed(value) {
    if (isPlainObject(value) && typeof value.status === 'string' && 'value' in value) return value;
    return parseStoryTimestamp(value);
}

export function getEventTimeParsed(record) {
    const temporal = isPlainObject(record?.extensions?.temporal) ? record.extensions.temporal : {};
    if (isPlainObject(temporal.eventTime) && typeof temporal.eventTime.status === 'string') return temporal.eventTime;
    if (record?.type === 'event' && record.occurredAt !== undefined && record.occurredAt !== null) {
        return parseStoryTimestamp(record.occurredAt);
    }
    if (isPlainObject(record?.temporalValidity) && (record.temporalValidity.from !== undefined || record.temporalValidity.to !== undefined)) {
        const range = parseTemporalRange(record.temporalValidity);
        return {
            ...range,
            value: range.from?.value ?? range.to?.value ?? null,
            raw: record.temporalValidity,
        };
    }
    return parseStoryTimestamp(null);
}

export function getObservationTimes(record) {
    const temporal = isPlainObject(record?.extensions?.temporal) ? record.extensions.temporal : {};
    const out = [];
    if (isPlainObject(temporal.observationTime) && typeof temporal.observationTime.status === 'string') {
        out.push({ ...temporal.observationTime, source: 'explicit' });
    }
    if (Array.isArray(record?.sourceEvidence)) {
        for (const evidence of record.sourceEvidence) {
            if (!isPlainObject(evidence) || evidence.timestamp === undefined || evidence.timestamp === null) continue;
            const parsed = parseStoryTimestamp(evidence.timestamp);
            if (parsed.status === 'known' || parsed.status === 'approximate') {
                out.push({ ...parsed, source: 'evidence', messageId: evidence.messageId ?? null, evidenceKind: evidence.kind ?? null });
            }
        }
    }
    return out;
}

export function getObservationTimeParsed(record) {
    const times = getObservationTimes(record);
    return times.length ? times[0] : parseStoryTimestamp(null);
}

export function getRecordCreationTime(record) {
    const value = record?.revision?.createdAt ?? record?.metadata?.ingestedAt ?? null;
    return {
        status: value ? 'known' : 'unknown',
        value: value || null,
        systemBookkeeping: true,
        source: record?.revision?.createdAt ? 'revision.createdAt' : (record?.metadata?.ingestedAt ? 'metadata.ingestedAt' : null),
    };
}

export function getKnowledgeAcquisitionTimes(record) {
    const states = isPlainObject(record?.extensions?.wkw?.characterStates) ? record.extensions.wkw.characterStates : {};
    const out = [];
    for (const [characterKey, state] of Object.entries(states)) {
        if (!isPlainObject(state)) continue;
        const acquisition = isPlainObject(state.acquisition) ? state.acquisition : {};
        const storyTime = acquisition.storyTime !== undefined && acquisition.storyTime !== null
            ? ensureParsed(acquisition.storyTime)
            : parseStoryTimestamp(null);
        out.push({
            characterKey,
            characterId: state.characterId ?? null,
            characterName: state.characterName ?? characterKey,
            storyTime,
            recordedAt: acquisition.recordedAt ?? acquisition.timestamp ?? null,
            systemBookkeeping: true,
        });
    }
    return out;
}

export function getTemporalDimensions(record) {
    const eventTime = getEventTimeParsed(record);
    const observationTimes = getObservationTimes(record);
    const observationTime = observationTimes.length ? observationTimes[0] : parseStoryTimestamp(null);
    const recordCreationTime = getRecordCreationTime(record);
    const knowledgeAcquisitionTimes = getKnowledgeAcquisitionTimes(record);
    const conflicts = Array.isArray(record?.extensions?.temporal?.conflicts) ? record.extensions.temporal.conflicts : [];
    const unresolvedConflict = conflicts.some(conflict => conflict?.status === 'unresolved');
    let status = 'known';
    if (unresolvedConflict) status = 'conflict';
    else if (eventTime.status === 'invalid') status = 'invalid';
    else if (eventTime.status === 'approximate') status = 'approximate';
    else if (eventTime.status === 'unknown') status = 'unknown';
    return {
        recordId: record?.id ?? null,
        type: record?.type ?? null,
        eventTime,
        observationTime,
        observationTimes,
        recordCreationTime,
        knowledgeAcquisitionTimes,
        temporalValidity: isPlainObject(record?.temporalValidity) ? deepClone(record.temporalValidity) : null,
        precision: eventTime.precision || 'unknown',
        approximate: Boolean(eventTime.approximate),
        status,
        conflicts: deepClone(conflicts),
    };
}

export function getRecordInterval(record) {
    return toComparableInterval(getEventTimeParsed(record));
}

function invertRelation(relation) {
    if (relation === 'before') return 'after';
    if (relation === 'after') return 'before';
    if (relation === 'during') return 'contains';
    if (relation === 'contains') return 'during';
    return relation;
}

function findExplicitRelation(recordA, recordB) {
    const relationsA = Array.isArray(recordA?.extensions?.temporal?.relations) ? recordA.extensions.temporal.relations : [];
    const relationsB = Array.isArray(recordB?.extensions?.temporal?.relations) ? recordB.extensions.temporal.relations : [];
    const forward = relationsA.find(relation => relation?.targetId === recordB.id && TEMPORAL_RELATIONS.includes(relation.relation));
    const reverse = relationsB.find(relation => relation?.targetId === recordA.id && TEMPORAL_RELATIONS.includes(relation.relation));
    if (forward && reverse && forward.relation !== invertRelation(reverse.relation)) {
        return {
            relation: 'unknown',
            confidence: 0,
            uncertain: true,
            conflict: true,
            reason: 'conflicting explicit temporal relations',
            evidenceRefs: [
                ...(Array.isArray(forward.evidenceRefs) ? forward.evidenceRefs : []),
                ...(Array.isArray(reverse.evidenceRefs) ? reverse.evidenceRefs : []),
            ],
            source: 'explicit',
        };
    }
    if (forward) {
        return {
            relation: forward.relation,
            confidence: Number.isFinite(forward.confidence) ? forward.confidence : 1,
            uncertain: false,
            reason: forward.reason || null,
            evidenceRefs: Array.isArray(forward.evidenceRefs) ? forward.evidenceRefs : [],
            source: 'explicit',
        };
    }
    if (reverse) {
        return {
            relation: invertRelation(reverse.relation),
            confidence: Number.isFinite(reverse.confidence) ? reverse.confidence : 1,
            uncertain: false,
            reason: reverse.reason || null,
            evidenceRefs: Array.isArray(reverse.evidenceRefs) ? reverse.evidenceRefs : [],
            source: 'explicit',
        };
    }
    return null;
}

export function compareRecords(doc, aId, bId) {
    const recordA = Array.isArray(doc?.records) ? doc.records.find(record => record?.id === aId) : null;
    const recordB = Array.isArray(doc?.records) ? doc.records.find(record => record?.id === bId) : null;
    if (!recordA || !recordB) {
        return { fromId: aId, toId: bId, relation: 'unknown', uncertain: true, confidence: 0, reason: 'record not found', source: 'computed' };
    }
    const explicit = findExplicitRelation(recordA, recordB);
    if (explicit) return { fromId: aId, toId: bId, ...explicit };
    const comparison = compareIntervals(getRecordInterval(recordA), getRecordInterval(recordB));
    return { fromId: aId, toId: bId, ...comparison, source: 'computed' };
}

export function addTemporalRelation(doc, params = {}, services = {}) {
    const { canonical } = services;
    const now = Number.isFinite(params.now) ? params.now : Date.now();
    const iso = isoNow(now);
    const workingDoc = canonical.normalizeCanonicalDocument(doc, { now });
    const fromRecord = canonical.getRecordById(workingDoc, params.fromRecordId);
    const toRecord = canonical.getRecordById(workingDoc, params.toRecordId);
    if (!fromRecord || !toRecord) throw new NexusError('Both relation records must exist', { code: ErrorCodes.VALIDATION_ERROR });
    if (!TEMPORAL_RELATIONS.includes(params.relation) || params.relation === 'unknown') {
        throw new NexusError(`Unsupported temporal relation "${params.relation}"`, { code: ErrorCodes.VALIDATION_ERROR });
    }
    const evidenceList = normalizeEvidenceList(params.evidence);
    const evidenceRefs = evidenceRefsFrom(evidenceList);
    const temporal = isPlainObject(fromRecord.extensions?.temporal) ? deepClone(fromRecord.extensions.temporal) : {};
    const relations = Array.isArray(temporal.relations) ? [...temporal.relations] : [];
    const existingIndex = relations.findIndex(item => item?.targetId === toRecord.id && item?.relation === params.relation);
    const entry = {
        targetId: toRecord.id,
        relation: params.relation,
        confidence: Number.isFinite(params.confidence) ? Math.min(1, Math.max(0, params.confidence)) : 1,
        reason: String(params.reason ?? ''),
        evidenceRefs,
        recordedAt: iso,
    };
    if (existingIndex >= 0) relations[existingIndex] = entry;
    else relations.push(entry);
    temporal.relations = relations;
    temporal.updatedAt = iso;
    const updated = canonical.updateRecord(fromRecord, {
        extensions: { ...(isPlainObject(fromRecord.extensions) ? fromRecord.extensions : {}), temporal },
    }, { now, reason: params.reason || 'temporal relation', changedBy: 'temporal' });
    const index = workingDoc.records.findIndex(record => record.id === fromRecord.id);
    workingDoc.records[index] = updated;
    const validation = canonical.validateCanonicalDocument(workingDoc);
    if (!validation.ok) throw new NexusError('Temporal relation produced an invalid document', { code: ErrorCodes.VALIDATION_ERROR, details: { errors: validation.errors } });
    return { doc: workingDoc, record: updated, relation: entry };
}

export function orderRecords(doc, recordIds = []) {
    const ids = [...new Set((Array.isArray(recordIds) ? recordIds : []).filter(id => typeof id === 'string' && id))];
    const idSet = new Set(ids);
    const edges = new Map(ids.map(id => [id, new Set()]));
    const groups = [];
    const unresolved = [];
    const explicitPairs = new Set();
    const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
    for (const id of ids) {
        const record = Array.isArray(doc?.records) ? doc.records.find(item => item?.id === id) : null;
        const relations = Array.isArray(record?.extensions?.temporal?.relations) ? record.extensions.temporal.relations : [];
        for (const relation of relations) {
            if (!relation?.targetId || !idSet.has(relation.targetId) || !TEMPORAL_RELATIONS.includes(relation.relation)) continue;
            explicitPairs.add(pairKey(id, relation.targetId));
            if (relation.relation === 'before') edges.get(id).add(relation.targetId);
            else if (relation.relation === 'after') edges.get(relation.targetId).add(id);
            else if (relation.relation === 'same_time' || relation.relation === 'overlaps' || relation.relation === 'during' || relation.relation === 'contains') {
                groups.push({ recordIds: [id, relation.targetId], relation: relation.relation, uncertain: false, confidence: Number.isFinite(relation.confidence) ? relation.confidence : 1 });
            }
        }
    }
    for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
            const a = ids[i];
            const b = ids[j];
            if (explicitPairs.has(pairKey(a, b))) continue;
            const comparison = compareRecords(doc, a, b);
            if (comparison.relation === 'before') edges.get(a).add(b);
            else if (comparison.relation === 'after') edges.get(b).add(a);
            else if (comparison.relation === 'same_time' || comparison.relation === 'overlaps' || comparison.relation === 'during' || comparison.relation === 'contains') {
                groups.push({ recordIds: [a, b], relation: comparison.relation, uncertain: Boolean(comparison.uncertain), confidence: comparison.confidence });
            } else {
                unresolved.push({ recordIds: [a, b], relation: 'unknown', uncertain: true, reason: comparison.reason || 'insufficient temporal evidence' });
            }
        }
    }
    const incident = new Set();
    for (const [from, targets] of edges) {
        if (targets.size) incident.add(from);
        for (const target of targets) incident.add(target);
    }
    const grouped = new Set(groups.flatMap(group => group.recordIds));
    const activeIds = [];
    for (const id of ids) {
        if (incident.has(id) || grouped.has(id)) {
            activeIds.push(id);
            continue;
        }
        const record = Array.isArray(doc?.records) ? doc.records.find(item => item?.id === id) : null;
        const status = record ? getEventTimeParsed(record).status : 'unknown';
        if (status === 'known' || status === 'approximate') activeIds.push(id);
        else unresolved.push({ recordIds: [id], relation: 'unknown', uncertain: true, reason: 'missing or invalid timestamp' });
    }
    const indegree = new Map(activeIds.map(id => [id, 0]));
    for (const [from, targets] of edges) {
        if (!indegree.has(from)) continue;
        for (const target of targets) {
            if (indegree.has(target)) indegree.set(target, indegree.get(target) + 1);
        }
    }
    const ready = activeIds.filter(id => indegree.get(id) === 0);
    const ordered = [];
    while (ready.length) {
        ready.sort();
        const id = ready.shift();
        ordered.push(id);
        for (const target of edges.get(id) || []) {
            if (!indegree.has(target)) continue;
            indegree.set(target, indegree.get(target) - 1);
            if (indegree.get(target) === 0) ready.push(target);
        }
    }
    const conflicts = [];
    if (ordered.length !== activeIds.length) {
        const remaining = activeIds.filter(id => !ordered.includes(id));
        conflicts.push({
            type: 'cycle',
            recordIds: remaining,
            explanation: `Conflicting temporal ordering among: ${remaining.join(', ')}`,
        });
    }
    return { ordered, groups, unresolved, conflicts };
}

export function addTemporalEvidence(doc, params = {}, services = {}) {
    const { canonical } = services;
    const now = Number.isFinite(params.now) ? params.now : Date.now();
    const iso = isoNow(now);
    const workingDoc = canonical.normalizeCanonicalDocument(doc, { now });
    const record = canonical.getRecordById(workingDoc, params.recordId);
    if (!record) throw new NexusError(`Record "${params.recordId}" was not found`, { code: ErrorCodes.VALIDATION_ERROR });
    const dimension = params.dimension || 'event_time';
    const parsed = dimension === 'temporal_validity'
        ? parseTemporalRange(params.value)
        : parseStoryTimestamp(params.value);
    if (parsed.status === 'invalid') {
        throw new NexusError(`Invalid temporal evidence for ${dimension}`, { code: ErrorCodes.VALIDATION_ERROR, details: { value: params.value, reason: parsed.reason } });
    }
    const evidenceList = Array.isArray(params.evidence) ? params.evidence.filter(isPlainObject) : (isPlainObject(params.evidence) ? [params.evidence] : []);
    const evidenceRefs = evidenceList.map(item => item.ref || (item.messageId ? `message:${item.messageId}` : null)).filter(Boolean);
    const temporal = isPlainObject(record.extensions?.temporal) ? deepClone(record.extensions.temporal) : {};
    const evidenceEntries = Array.isArray(temporal.evidence) ? [...temporal.evidence] : [];
    if (dimension === 'event_time' && !evidenceEntries.some(item => item?.dimension === 'event_time')) {
        const existingEventTime = getEventTimeParsed(record);
        const sameAsExisting = existingEventTime.value === parsed.value && existingEventTime.precision === parsed.precision;
        if ((existingEventTime.status === 'known' || existingEventTime.status === 'approximate') && !sameAsExisting) {
            evidenceEntries.push({
                dimension: 'event_time',
                parsed: existingEventTime,
                raw: existingEventTime.raw ?? existingEventTime.value,
                source: 'existing_record',
                evidenceRefs: [],
                recordedAt: iso,
            });
        }
    }
    const entry = {
        dimension,
        parsed,
        raw: params.value,
        source: String(params.source ?? ''),
        evidenceRefs,
        recordedAt: iso,
    };
    evidenceEntries.push(entry);
    temporal.evidence = evidenceEntries;
    const conflicts = Array.isArray(temporal.conflicts) ? [...temporal.conflicts] : [];
    const dimensionEntries = evidenceEntries.filter(item => item.dimension === dimension);
    const distinct = [];
    const seen = new Set();
    for (const item of dimensionEntries) {
        const key = JSON.stringify(item.parsed?.value ?? { from: item.parsed?.from?.value ?? null, to: item.parsed?.to?.value ?? null });
        if (seen.has(key)) continue;
        seen.add(key);
        distinct.push(item.parsed);
    }
    if (distinct.length > 1) {
        const existingIndex = conflicts.findIndex(conflict => conflict?.dimension === dimension && conflict?.status === 'unresolved');
        const conflict = {
            id: `conflict:${record.id}:${dimension}`,
            dimension,
            values: distinct,
            status: 'unresolved',
            explanation: `Conflicting ${dimension} evidence: ${distinct.map(item => item.value ?? `${item.from?.value ?? '?'}..${item.to?.value ?? '?'}`).join(' vs ')}`,
            detectedAt: iso,
        };
        if (existingIndex >= 0) conflicts[existingIndex] = conflict;
        else conflicts.push(conflict);
    }
    temporal.conflicts = conflicts;
    temporal.updatedAt = iso;
    const updated = canonical.updateRecord(record, {
        extensions: { ...(isPlainObject(record.extensions) ? record.extensions : {}), temporal },
    }, { now, reason: params.reason || 'temporal evidence', changedBy: 'temporal' });
    const index = workingDoc.records.findIndex(item => item.id === record.id);
    workingDoc.records[index] = updated;
    const validation = canonical.validateCanonicalDocument(workingDoc);
    if (!validation.ok) throw new NexusError('Temporal evidence produced an invalid document', { code: ErrorCodes.VALIDATION_ERROR, details: { errors: validation.errors } });
    return { doc: workingDoc, record: updated, conflicts: deepClone(conflicts) };
}

function applyChosenTemporal(record, dimension, parsed) {
    const changes = {};
    const temporal = isPlainObject(record.extensions?.temporal) ? deepClone(record.extensions.temporal) : {};
    if (dimension === 'event_time') {
        temporal.eventTime = parsed;
        if (record.type === 'event') changes.occurredAt = parsed.value;
        else changes.temporalValidity = { ...(isPlainObject(record.temporalValidity) ? record.temporalValidity : {}), from: parsed.value, precision: parsed.precision };
    } else if (dimension === 'observation_time') {
        temporal.observationTime = parsed;
    } else if (dimension === 'temporal_validity') {
        changes.temporalValidity = {
            ...(isPlainObject(record.temporalValidity) ? record.temporalValidity : {}),
            from: parsed.from?.value ?? null,
            to: parsed.to?.value ?? null,
            precision: parsed.precision,
        };
    }
    changes.extensions = { ...(isPlainObject(record.extensions) ? record.extensions : {}), temporal };
    return changes;
}

export function correctRecordTemporal(doc, params = {}, services = {}) {
    const { canonical } = services;
    const now = Number.isFinite(params.now) ? params.now : Date.now();
    const iso = isoNow(now);
    const workingDoc = canonical.normalizeCanonicalDocument(doc, { now });
    const record = canonical.getRecordById(workingDoc, params.recordId);
    if (!record) throw new NexusError(`Record "${params.recordId}" was not found`, { code: ErrorCodes.VALIDATION_ERROR });
    const dimension = params.dimension || 'event_time';
    const parsed = dimension === 'temporal_validity' ? parseTemporalRange(params.value) : parseStoryTimestamp(params.value);
    if (parsed.status === 'invalid') throw new NexusError('Invalid temporal correction value', { code: ErrorCodes.VALIDATION_ERROR, details: { value: params.value, reason: parsed.reason } });
    const evidenceList = Array.isArray(params.evidence) ? params.evidence.filter(isPlainObject) : (isPlainObject(params.evidence) ? [params.evidence] : []);
    const evidenceRefs = evidenceList.map(item => item.ref || (item.messageId ? `message:${item.messageId}` : null)).filter(Boolean);
    const temporal = isPlainObject(record.extensions?.temporal) ? deepClone(record.extensions.temporal) : {};
    const corrections = Array.isArray(temporal.corrections) ? [...temporal.corrections] : [];
    const previous = dimension === 'event_time'
        ? getEventTimeParsed(record)
        : (dimension === 'observation_time' ? getObservationTimeParsed(record) : parseTemporalRange(record.temporalValidity));
    corrections.push({
        at: iso,
        dimension,
        previous,
        chosenValue: parsed,
        reason: String(params.reason ?? ''),
        evidenceRefs,
    });
    temporal.corrections = corrections;
    temporal.updatedAt = iso;
    const changes = applyChosenTemporal(record, dimension, parsed);
    changes.extensions = { ...(isPlainObject(record.extensions) ? record.extensions : {}), temporal };
    const updated = canonical.updateRecord(record, changes, { now, reason: params.reason || 'temporal correction', changedBy: 'temporal' });
    const index = workingDoc.records.findIndex(item => item.id === record.id);
    workingDoc.records[index] = updated;
    const validation = canonical.validateCanonicalDocument(workingDoc);
    if (!validation.ok) throw new NexusError('Temporal correction produced an invalid document', { code: ErrorCodes.VALIDATION_ERROR, details: { errors: validation.errors } });
    return { doc: workingDoc, record: updated, correction: corrections[corrections.length - 1] };
}

export function resolveTemporalConflict(doc, params = {}, services = {}) {
    const { canonical } = services;
    const now = Number.isFinite(params.now) ? params.now : Date.now();
    const iso = isoNow(now);
    const workingDoc = canonical.normalizeCanonicalDocument(doc, { now });
    const record = canonical.getRecordById(workingDoc, params.recordId);
    if (!record) throw new NexusError(`Record "${params.recordId}" was not found`, { code: ErrorCodes.VALIDATION_ERROR });
    const dimension = params.dimension || 'event_time';
    const temporal = isPlainObject(record.extensions?.temporal) ? deepClone(record.extensions.temporal) : {};
    const conflicts = Array.isArray(temporal.conflicts) ? [...temporal.conflicts] : [];
    const conflictIndex = conflicts.findIndex(conflict => conflict?.dimension === dimension && conflict?.status === 'unresolved');
    if (conflictIndex < 0) throw new NexusError(`No unresolved ${dimension} conflict found`, { code: ErrorCodes.VALIDATION_ERROR });
    const parsed = dimension === 'temporal_validity' ? parseTemporalRange(params.chosenValue) : parseStoryTimestamp(params.chosenValue);
    if (parsed.status === 'invalid') throw new NexusError('Invalid conflict resolution value', { code: ErrorCodes.VALIDATION_ERROR, details: { value: params.chosenValue, reason: parsed.reason } });
    const evidenceList = Array.isArray(params.evidence) ? params.evidence.filter(isPlainObject) : (isPlainObject(params.evidence) ? [params.evidence] : []);
    const evidenceRefs = evidenceList.map(item => item.ref || (item.messageId ? `message:${item.messageId}` : null)).filter(Boolean);
    const conflict = conflicts[conflictIndex];
    const corrections = Array.isArray(temporal.corrections) ? [...temporal.corrections] : [];
    const correction = {
        at: iso,
        dimension,
        previousValues: deepClone(conflict.values || []),
        chosenValue: parsed,
        reason: String(params.reason ?? ''),
        evidenceRefs,
    };
    corrections.push(correction);
    conflicts[conflictIndex] = {
        ...conflict,
        status: 'resolved',
        resolution: { chosenValue: parsed, reason: String(params.reason ?? ''), at: iso, evidenceRefs },
    };
    temporal.conflicts = conflicts;
    temporal.corrections = corrections;
    temporal.updatedAt = iso;
    const changes = applyChosenTemporal(record, dimension, parsed);
    changes.extensions = { ...(isPlainObject(record.extensions) ? record.extensions : {}), temporal };
    const updated = canonical.updateRecord(record, changes, { now, reason: params.reason || 'temporal conflict resolution', changedBy: 'temporal' });
    const index = workingDoc.records.findIndex(item => item.id === record.id);
    workingDoc.records[index] = updated;
    const validation = canonical.validateCanonicalDocument(workingDoc);
    if (!validation.ok) throw new NexusError('Temporal conflict resolution produced an invalid document', { code: ErrorCodes.VALIDATION_ERROR, details: { errors: validation.errors } });
    return { doc: workingDoc, record: updated, conflict: conflicts[conflictIndex], correction };
}

export function getTemporalConflicts(doc, recordId = null) {
    const records = Array.isArray(doc?.records) ? doc.records : [];
    const out = [];
    for (const record of records) {
        if (recordId && record.id !== recordId) continue;
        const conflicts = record.extensions?.temporal?.conflicts;
        if (!Array.isArray(conflicts)) continue;
        for (const conflict of conflicts) out.push({ recordId: record.id, ...deepClone(conflict) });
    }
    return out;
}

export function explainTemporalConflict(conflict) {
    if (!isPlainObject(conflict)) return 'Unknown temporal conflict';
    if (typeof conflict.explanation === 'string' && conflict.explanation) return conflict.explanation;
    const values = Array.isArray(conflict.values) ? conflict.values.map(item => item?.value ?? `${item?.from?.value ?? '?'}..${item?.to?.value ?? '?'}`) : [];
    return `Unresolved ${conflict.dimension || 'temporal'} conflict: ${values.join(' vs ') || 'conflicting evidence'}`;
}

export function getStateHistory(record) {
    return Array.isArray(record?.extensions?.temporal?.stateHistory) ? deepClone(record.extensions.temporal.stateHistory) : [];
}

export function getTemporalEvidence(record) {
    return Array.isArray(record?.extensions?.temporal?.evidence) ? deepClone(record.extensions.temporal.evidence) : [];
}

export function getTemporalCorrections(record) {
    return Array.isArray(record?.extensions?.temporal?.corrections) ? deepClone(record.extensions.temporal.corrections) : [];
}

export function getTimeline(doc, { recordIds = null, includeUnknown = true } = {}) {
    const records = Array.isArray(doc?.records) ? doc.records : [];
    const selected = records.filter(record => {
        if (Array.isArray(recordIds) && !recordIds.includes(record.id)) return false;
        if (record.type === 'event') return true;
        return isPlainObject(record.extensions?.temporal) && (record.extensions.temporal.eventTime || record.extensions.temporal.relations);
    });
    const entries = selected.map(record => ({
        ...getTemporalDimensions(record),
        title: record.title || record.statement || record.summary || record.name || record.claim || '',
        lifecycle: record.lifecycle?.status || 'active',
    })).filter(entry => includeUnknown || entry.status !== 'unknown');
    const ordering = orderRecords(doc, entries.map(entry => entry.recordId));
    return { entries, ...ordering };
}

export function checkKnowledgeChronology(doc, recordId, character, services = {}) {
    const { identity } = services;
    const record = Array.isArray(doc?.records) ? doc.records.find(item => item?.id === recordId) : null;
    if (!record) return { ok: false, reason: 'record not found' };
    const resolved = resolveCharacter(doc, identity, character);
    const states = isPlainObject(record.extensions?.wkw?.characterStates) ? record.extensions.wkw.characterStates : {};
    const state = states[resolved.key] || Object.values(states).find(item => isPlainObject(item)
        && ((resolved.id && item.characterId === resolved.id) || String(item.characterName || '').toLowerCase() === resolved.name.toLowerCase()));
    const acquisition = isPlainObject(state?.acquisition) ? state.acquisition : null;
    const eventTime = getEventTimeParsed(record);
    const acquisitionTime = acquisition?.storyTime !== undefined && acquisition?.storyTime !== null
        ? ensureParsed(acquisition.storyTime)
        : parseStoryTimestamp(null);
    if (eventTime.status === 'unknown' || eventTime.status === 'invalid' || acquisitionTime.status === 'unknown' || acquisitionTime.status === 'invalid') {
        return { ok: true, unknown: true, reason: 'event or acquisition time unknown', eventTime, acquisitionTime };
    }
    const comparison = compareIntervals(toComparableInterval(acquisitionTime), toComparableInterval(eventTime));
    if (comparison.relation === 'before') {
        return {
            ok: false,
            conflict: true,
            reason: 'character acquired knowledge before the event occurred',
            eventTime,
            acquisitionTime,
            comparison,
        };
    }
    return { ok: true, uncertain: Boolean(comparison.uncertain), eventTime, acquisitionTime, comparison };
}

export function validateTimelineIntegrity(doc, services = {}) {
    const records = Array.isArray(doc?.records) ? doc.records : [];
    const conflicts = [];
    for (const record of records) {
        if (record?.type !== 'knowledge_claim') continue;
        const states = isPlainObject(record.extensions?.wkw?.characterStates) ? record.extensions.wkw.characterStates : {};
        for (const [key, state] of Object.entries(states)) {
            if (!isPlainObject(state) || !isPlainObject(state.acquisition) || state.acquisition.storyTime === undefined || state.acquisition.storyTime === null) continue;
            const result = checkKnowledgeChronology(doc, record.id, { id: state.characterId || null, name: state.characterName || key }, services);
            if (!result.ok) conflicts.push({ recordId: record.id, characterKey: key, ...result });
        }
    }
    const unresolvedTemporalConflicts = getTemporalConflicts(doc).filter(conflict => conflict.status === 'unresolved');
    return {
        ok: conflicts.length === 0 && unresolvedTemporalConflicts.length === 0,
        conflicts,
        unresolvedTemporalConflicts,
    };
}

export function getCharacterTimeline(doc, character, services = {}) {
    const { identity, epistemic } = services;
    const resolved = resolveCharacter(doc, identity, character);
    const view = epistemic ? epistemic.getCharacterKnowledgeView(doc, resolved) : [];
    const entries = [];
    for (const item of view) {
        const record = doc.records.find(entry => entry.id === item.recordId);
        if (!record) continue;
        const dimensions = getTemporalDimensions(record);
        const acquisition = dimensions.knowledgeAcquisitionTimes.find(entry => entry.characterKey === resolved.key
            || (resolved.id && entry.characterId === resolved.id)
            || String(entry.characterName || '').toLowerCase() === resolved.name.toLowerCase());
        entries.push({
            recordId: record.id,
            fact: item.fact,
            eventTime: dimensions.eventTime,
            acquisitionTime: acquisition?.storyTime || parseStoryTimestamp(null),
            recordedAt: acquisition?.recordedAt || null,
            state: item.state,
        });
    }
    return entries;
}
