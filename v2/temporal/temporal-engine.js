import { ErrorCodes, NexusError } from '../core/errors.js';
import { defineModule } from '../core/module.js';
import { deepClone, isPlainObject } from '../core/validation.js';
import { computeEpistemic } from '../ingestion/evidence.js';
import {
    appendHistory,
    evidenceRefsFrom,
    evidenceSignature,
    findCharacterState,
    isoNow,
    mergeRecordEvidence,
    normalizeEvidenceList,
    resolveCharacter,
    uniqueStrings,
} from '../epistemic/state.js';
import { STATE_PERSISTENCE } from './constants.js';
import { parseStoryTimestamp, parseTemporalRange } from './timestamps.js';
import {
    addTemporalEvidence,
    addTemporalRelation,
    checkKnowledgeChronology,
    compareRecords,
    correctRecordTemporal,
    explainTemporalConflict,
    getCharacterTimeline,
    getEventTimeParsed,
    getObservationTimeParsed,
    getRecordCreationTime,
    getStateHistory as getStateHistoryFromRecord,
    getTemporalConflicts,
    getTemporalCorrections,
    getTemporalDimensions,
    getTemporalEvidence,
    getTimeline,
    orderRecords,
    resolveTemporalConflict,
    validateTimelineIntegrity,
} from './chronology.js';

export class TemporalEngine {
    constructor({ canonical, identity, ingestion = null, wkw = null, epistemic = null, logger = null, events = null, clock = Date.now } = {}) {
        if (!canonical) throw new NexusError('Canonical model service is required', { code: ErrorCodes.VALIDATION_ERROR });
        if (!identity) throw new NexusError('Entity identity service is required', { code: ErrorCodes.VALIDATION_ERROR });
        this.canonical = canonical;
        this.identity = identity;
        this.ingestion = ingestion;
        this.wkw = wkw;
        this.epistemic = epistemic;
        this.logger = logger;
        this.events = events;
        this.clock = clock;
    }

    _getRecord(doc, recordId) {
        const record = this.canonical.getRecordById(doc, recordId);
        if (!record) throw new NexusError(`Record "${recordId}" was not found`, { code: ErrorCodes.VALIDATION_ERROR, details: { recordId } });
        return record;
    }

    _replaceRecord(doc, record) {
        const index = doc.records.findIndex(item => item.id === record.id);
        if (index >= 0) doc.records[index] = record;
        else doc.records.push(record);
    }

    _validate(doc) {
        const validation = this.canonical.validateCanonicalDocument(doc);
        if (!validation.ok) {
            throw new NexusError('Temporal update produced an invalid canonical document', {
                code: ErrorCodes.VALIDATION_ERROR,
                details: { errors: validation.errors },
            });
        }
        return doc;
    }

    setRecordTemporal(doc, params = {}) {
        const now = Number.isFinite(params.now) ? params.now : this.clock();
        const iso = isoNow(now);
        const workingDoc = this.canonical.normalizeCanonicalDocument(doc, { now });
        const record = this._getRecord(workingDoc, params.recordId);
        const parsedEvent = params.eventTime !== undefined ? parseStoryTimestamp(params.eventTime) : null;
        const parsedObservation = params.observationTime !== undefined ? parseStoryTimestamp(params.observationTime) : null;
        const parsedValidity = params.temporalValidity !== undefined ? parseTemporalRange(params.temporalValidity) : null;
        const invalid = [];
        if (parsedEvent?.status === 'invalid') invalid.push({ dimension: 'event_time', raw: params.eventTime, reason: parsedEvent.reason });
        if (parsedObservation?.status === 'invalid') invalid.push({ dimension: 'observation_time', raw: params.observationTime, reason: parsedObservation.reason });
        if (parsedValidity?.status === 'invalid') invalid.push({ dimension: 'temporal_validity', raw: params.temporalValidity, reason: parsedValidity.reason });
        const temporal = isPlainObject(record.extensions?.temporal) ? deepClone(record.extensions.temporal) : {};
        if (invalid.length) {
            if (params.onInvalid === 'quarantine') {
                const invalidTimestamps = Array.isArray(temporal.invalidTimestamps) ? [...temporal.invalidTimestamps] : [];
                for (const item of invalid) invalidTimestamps.push({ ...item, at: iso });
                temporal.invalidTimestamps = invalidTimestamps;
                temporal.updatedAt = iso;
                const lifecycle = {
                    ...(isPlainObject(record.lifecycle) ? record.lifecycle : {}),
                    status: 'quarantined',
                    changedAt: iso,
                    changedBy: 'temporal',
                    reason: 'invalid temporal timestamp',
                };
                const updated = this.canonical.updateRecord(record, {
                    lifecycle,
                    extensions: { ...(isPlainObject(record.extensions) ? record.extensions : {}), temporal },
                }, { now, reason: 'invalid temporal timestamp', changedBy: 'temporal' });
                this._replaceRecord(workingDoc, updated);
                this._validate(workingDoc);
                return { doc: workingDoc, record: updated, quarantined: true, invalid };
            }
            throw new NexusError('Invalid temporal timestamp', {
                code: ErrorCodes.VALIDATION_ERROR,
                details: { invalid },
            });
        }
        if (parsedEvent) temporal.eventTime = parsedEvent;
        if (parsedObservation) temporal.observationTime = parsedObservation;
        if (params.precision !== undefined) temporal.precision = params.precision;
        if (params.approximate !== undefined) temporal.approximate = Boolean(params.approximate);
        if (params.timezone !== undefined) temporal.timezone = String(params.timezone);
        if (isPlainObject(params.metadata)) temporal.metadata = { ...(isPlainObject(temporal.metadata) ? temporal.metadata : {}), ...deepClone(params.metadata) };
        temporal.updatedAt = iso;
        const changes = {
            extensions: { ...(isPlainObject(record.extensions) ? record.extensions : {}), temporal },
        };
        if (parsedEvent) {
            if (record.type === 'event') changes.occurredAt = parsedEvent.value;
            else changes.temporalValidity = {
                ...(isPlainObject(record.temporalValidity) ? record.temporalValidity : {}),
                from: parsedEvent.value,
                precision: parsedEvent.precision,
                metadata: { ...(isPlainObject(record.temporalValidity?.metadata) ? record.temporalValidity.metadata : {}), ...(isPlainObject(params.metadata) ? params.metadata : {}) },
            };
        }
        if (parsedValidity) {
            changes.temporalValidity = {
                ...(isPlainObject(record.temporalValidity) ? record.temporalValidity : {}),
                from: parsedValidity.from?.value ?? null,
                to: parsedValidity.to?.value ?? null,
                precision: parsedValidity.precision,
                metadata: { ...(isPlainObject(record.temporalValidity?.metadata) ? record.temporalValidity.metadata : {}), ...(isPlainObject(params.metadata) ? params.metadata : {}) },
            };
        }
        const updated = this.canonical.updateRecord(record, changes, { now, reason: params.reason || 'set temporal metadata', changedBy: 'temporal' });
        this._replaceRecord(workingDoc, updated);
        this._validate(workingDoc);
        return { doc: workingDoc, record: updated, temporal };
    }

    setKnowledgeAcquisitionTime(doc, params = {}) {
        const now = Number.isFinite(params.now) ? params.now : this.clock();
        const iso = isoNow(now);
        const workingDoc = this.canonical.normalizeCanonicalDocument(doc, { now });
        const record = this._getRecord(workingDoc, params.recordId);
        if (record.type !== 'knowledge_claim') {
            throw new NexusError('Knowledge acquisition time applies only to knowledge_claim records', { code: ErrorCodes.VALIDATION_ERROR });
        }
        const character = resolveCharacter(workingDoc, this.identity, params.character);
        const parsed = parseStoryTimestamp(params.storyTime);
        if (parsed.status === 'invalid') {
            throw new NexusError('Invalid knowledge acquisition story time', { code: ErrorCodes.VALIDATION_ERROR, details: { value: params.storyTime, reason: parsed.reason } });
        }
        const evidenceList = params.evidence !== undefined ? normalizeEvidenceList(params.evidence) : [];
        const evidenceRefs = evidenceRefsFrom(evidenceList);
        const wkw = isPlainObject(record.extensions?.wkw) ? deepClone(record.extensions.wkw) : {};
        const characterStates = isPlainObject(wkw.characterStates) ? { ...wkw.characterStates } : {};
        const existing = findCharacterState(wkw, character).state || {};
        const acquisition = {
            ...(isPlainObject(existing.acquisition) ? existing.acquisition : {}),
            storyTime: parsed,
            storyTimePrecision: parsed.precision,
            storyTimeApproximate: parsed.approximate,
            recordedAt: existing.acquisition?.recordedAt || iso,
            timestamp: existing.acquisition?.timestamp || iso,
        };
        const state = {
            ...existing,
            characterId: character.id || existing.characterId || null,
            characterName: character.name,
            acquisition,
            evidenceRefs: uniqueStrings([...(Array.isArray(existing.evidenceRefs) ? existing.evidenceRefs : []), ...evidenceRefs]),
            lastUpdatedAt: iso,
            history: appendHistory(existing.history, {
                at: iso,
                action: 'acquisition_time',
                storyTime: parsed,
                evidenceRefs,
            }),
        };
        characterStates[character.key] = state;
        wkw.characterStates = characterStates;
        const mergedEvidence = mergeRecordEvidence(record, evidenceList);
        const epistemic = computeEpistemic(mergedEvidence, evidenceList[0]?.kind || 'direct_statement');
        const updated = this.canonical.updateRecord(record, {
            extensions: { ...(isPlainObject(record.extensions) ? record.extensions : {}), wkw, epistemic },
            sourceEvidence: mergedEvidence,
        }, { now, reason: params.reason || 'knowledge acquisition time', changedBy: 'temporal' });
        this._replaceRecord(workingDoc, updated);
        this._validate(workingDoc);
        return { doc: workingDoc, record: updated, acquisition };
    }

    setStatePersistence(doc, params = {}) {
        const now = Number.isFinite(params.now) ? params.now : this.clock();
        const iso = isoNow(now);
        const workingDoc = this.canonical.normalizeCanonicalDocument(doc, { now });
        const record = this._getRecord(workingDoc, params.recordId);
        if (record.type !== 'state') {
            throw new NexusError('State persistence applies only to state records', { code: ErrorCodes.VALIDATION_ERROR });
        }
        const persistence = STATE_PERSISTENCE.includes(params.persistence) ? params.persistence : 'temporary';
        const parsedExpiresAt = params.expiresAt !== undefined && params.expiresAt !== null ? parseStoryTimestamp(params.expiresAt) : null;
        if (parsedExpiresAt?.status === 'invalid') {
            throw new NexusError('Invalid state expiry timestamp', { code: ErrorCodes.VALIDATION_ERROR, details: { value: params.expiresAt, reason: parsedExpiresAt.reason } });
        }
        const evidenceList = params.evidence !== undefined ? normalizeEvidenceList(params.evidence) : [];
        const evidenceRefs = evidenceRefsFrom(evidenceList);
        const temporal = isPlainObject(record.extensions?.temporal) ? deepClone(record.extensions.temporal) : {};
        const existingPersistence = isPlainObject(temporal.statePersistence) ? temporal.statePersistence : {};
        const statePersistence = {
            ...existingPersistence,
            persistence,
            expiryCondition: String(params.expiryCondition ?? existingPersistence.expiryCondition ?? ''),
            expiresAt: parsedExpiresAt,
            expired: Boolean(existingPersistence.expired),
            expiredAt: existingPersistence.expiredAt ?? null,
            expiryEvidence: existingPersistence.expiryEvidence ?? null,
            recordedAt: iso,
        };
        temporal.statePersistence = statePersistence;
        temporal.stateHistory = appendHistory(temporal.stateHistory, {
            at: iso,
            action: 'persistence_set',
            persistence,
            expiryCondition: statePersistence.expiryCondition,
            expiresAt: parsedExpiresAt,
            evidenceRefs,
        });
        temporal.updatedAt = iso;
        const updated = this.canonical.updateRecord(record, {
            extensions: { ...(isPlainObject(record.extensions) ? record.extensions : {}), temporal },
        }, { now, reason: params.reason || 'state persistence', changedBy: 'temporal' });
        this._replaceRecord(workingDoc, updated);
        this._validate(workingDoc);
        return { doc: workingDoc, record: updated, statePersistence };
    }

    expireState(doc, params = {}) {
        const now = Number.isFinite(params.now) ? params.now : this.clock();
        const iso = isoNow(now);
        const workingDoc = this.canonical.normalizeCanonicalDocument(doc, { now });
        const record = this._getRecord(workingDoc, params.recordId);
        if (record.type !== 'state' && !isPlainObject(record.extensions?.temporal?.statePersistence)) {
            throw new NexusError('State expiry applies only to state records', { code: ErrorCodes.VALIDATION_ERROR });
        }
        const evidenceList = params.evidence !== undefined ? normalizeEvidenceList(params.evidence) : [];
        if (!evidenceList.length && params.expiryConditionMet !== true) {
            throw new NexusError('State expiry requires narrative evidence or an explicit expiry condition', { code: ErrorCodes.VALIDATION_ERROR });
        }
        const evidenceRefs = evidenceRefsFrom(evidenceList);
        const parsedStoryTime = params.storyTime !== undefined && params.storyTime !== null ? parseStoryTimestamp(params.storyTime) : null;
        if (parsedStoryTime?.status === 'invalid') {
            throw new NexusError('Invalid state expiry story time', { code: ErrorCodes.VALIDATION_ERROR, details: { value: params.storyTime, reason: parsedStoryTime.reason } });
        }
        const temporal = isPlainObject(record.extensions?.temporal) ? deepClone(record.extensions.temporal) : {};
        const existingPersistence = isPlainObject(temporal.statePersistence) ? temporal.statePersistence : {};
        const statePersistence = {
            ...existingPersistence,
            expired: true,
            expiredAt: parsedStoryTime,
            expiredRecordedAt: iso,
            expiryReason: String(params.reason ?? ''),
            expiryEvidence: evidenceRefs,
            expiryConditionMet: Boolean(params.expiryConditionMet),
        };
        temporal.statePersistence = statePersistence;
        temporal.stateHistory = appendHistory(temporal.stateHistory, {
            at: iso,
            action: 'expired',
            reason: String(params.reason ?? ''),
            storyTime: parsedStoryTime,
            evidenceRefs,
            expiryConditionMet: Boolean(params.expiryConditionMet),
        });
        temporal.updatedAt = iso;
        const lifecycle = {
            ...(isPlainObject(record.lifecycle) ? record.lifecycle : {}),
            status: 'expired',
            changedAt: iso,
            changedBy: 'temporal',
            reason: String(params.reason ?? 'state expired'),
        };
        const updated = this.canonical.updateRecord(record, {
            lifecycle,
            extensions: { ...(isPlainObject(record.extensions) ? record.extensions : {}), temporal },
        }, { now, reason: params.reason || 'state expired', changedBy: 'temporal' });
        this._replaceRecord(workingDoc, updated);
        this._validate(workingDoc);
        return { doc: workingDoc, record: updated, statePersistence };
    }

    isStateCurrent(record) {
        if (!isPlainObject(record)) return { current: false, reason: 'invalid record' };
        const status = record.lifecycle?.status || 'active';
        if (status !== 'active') return { current: false, reason: `lifecycle:${status}` };
        if (record.extensions?.temporal?.statePersistence?.expired) return { current: false, reason: 'expired' };
        return { current: true, reason: 'active' };
    }

    getStateHistory(record) {
        return getStateHistoryFromRecord(record);
    }

    transitionState(doc, params = {}) {
        const now = Number.isFinite(params.now) ? params.now : this.clock();
        const iso = isoNow(now);
        const workingDoc = this.canonical.normalizeCanonicalDocument(doc, { now });
        const oldRecord = this._getRecord(workingDoc, params.recordId);
        if (oldRecord.type !== 'state') {
            throw new NexusError('State transition applies only to state records', { code: ErrorCodes.VALIDATION_ERROR });
        }
        const evidenceList = normalizeEvidenceList(params.evidence);
        const evidenceRefs = evidenceRefsFrom(evidenceList);
        const parsedStoryTime = params.storyTime !== undefined && params.storyTime !== null ? parseStoryTimestamp(params.storyTime) : null;
        if (parsedStoryTime?.status === 'invalid') {
            throw new NexusError('Invalid state transition story time', { code: ErrorCodes.VALIDATION_ERROR, details: { value: params.storyTime, reason: parsedStoryTime.reason } });
        }
        const newStateId = this.canonical.stableId('state', `transition:${oldRecord.id}:${evidenceSignature(evidenceList)}:${JSON.stringify(params.newValue)}`);
        const oldTemporal = isPlainObject(oldRecord.extensions?.temporal) ? deepClone(oldRecord.extensions.temporal) : {};
        const oldPersistence = {
            ...(isPlainObject(oldTemporal.statePersistence) ? oldTemporal.statePersistence : {}),
            expired: true,
            expiredAt: parsedStoryTime,
            expiredRecordedAt: iso,
            expiryReason: String(params.reason ?? 'state transition'),
            expiryEvidence: evidenceRefs,
            expiryConditionMet: false,
        };
        oldTemporal.statePersistence = oldPersistence;
        oldTemporal.stateHistory = appendHistory(oldTemporal.stateHistory, {
            at: iso,
            action: 'transitioned',
            newStateId,
            reason: String(params.reason ?? ''),
            storyTime: parsedStoryTime,
            evidenceRefs,
        });
        oldTemporal.updatedAt = iso;
        const oldLifecycle = {
            ...(isPlainObject(oldRecord.lifecycle) ? oldRecord.lifecycle : {}),
            status: 'expired',
            changedAt: iso,
            changedBy: 'temporal',
            reason: String(params.reason ?? 'state transition'),
        };
        const updatedOld = this.canonical.updateRecord(oldRecord, {
            lifecycle: oldLifecycle,
            extensions: { ...(isPlainObject(oldRecord.extensions) ? oldRecord.extensions : {}), temporal: oldTemporal },
        }, { now, reason: params.reason || 'state transition', changedBy: 'temporal' });
        this._replaceRecord(workingDoc, updatedOld);
        const newRecord = this.canonical.createRecord('state', {
            id: newStateId,
            subjectId: oldRecord.subjectId,
            stateType: oldRecord.stateType,
            value: params.newValue,
            description: params.description ?? '',
            previousStateId: oldRecord.id,
            scope: oldRecord.scope,
            sourceEvidence: evidenceList,
            confidence: Number.isFinite(params.confidence) ? params.confidence : (oldRecord.confidence ?? 0.8),
            lifecycle: { status: 'active' },
            protection: { level: 'none', locked: false },
            revision: { number: 1 },
            metadata: { createdBy: 'temporal', previousStateId: oldRecord.id },
            extensions: {
                temporal: {
                    previousStateId: oldRecord.id,
                    transitionedAt: iso,
                    storyTime: parsedStoryTime,
                    stateHistory: [],
                },
            },
        }, { now });
        workingDoc.records.push(newRecord);
        this._validate(workingDoc);
        return { doc: workingDoc, previousRecord: updatedOld, newRecord };
    }

    getTemporalDimensions(record) {
        return getTemporalDimensions(record);
    }

    getEventTime(record) {
        return getEventTimeParsed(record);
    }

    getObservationTime(record) {
        return getObservationTimeParsed(record);
    }

    getRecordCreationTime(record) {
        return getRecordCreationTime(record);
    }

    compareRecords(doc, aId, bId) {
        return compareRecords(doc, aId, bId);
    }

    addTemporalRelation(doc, params = {}) {
        return addTemporalRelation(doc, params, { canonical: this.canonical });
    }

    orderRecords(doc, recordIds = []) {
        return orderRecords(doc, recordIds);
    }

    addTemporalEvidence(doc, params = {}) {
        return addTemporalEvidence(doc, params, { canonical: this.canonical });
    }

    resolveTemporalConflict(doc, params = {}) {
        return resolveTemporalConflict(doc, params, { canonical: this.canonical });
    }

    correctRecordTemporal(doc, params = {}) {
        return correctRecordTemporal(doc, params, { canonical: this.canonical });
    }

    getTemporalConflicts(doc, recordId = null) {
        return getTemporalConflicts(doc, recordId);
    }

    explainTemporalConflict(conflict) {
        return explainTemporalConflict(conflict);
    }

    getTemporalEvidence(record) {
        return getTemporalEvidence(record);
    }

    getTemporalCorrections(record) {
        return getTemporalCorrections(record);
    }

    getTimeline(doc, options = {}) {
        return getTimeline(doc, options);
    }

    checkKnowledgeChronology(doc, recordId, character) {
        return checkKnowledgeChronology(doc, recordId, character, { identity: this.identity });
    }

    validateTimelineIntegrity(doc) {
        return validateTimelineIntegrity(doc, { identity: this.identity });
    }

    getCharacterTimeline(doc, character) {
        return getCharacterTimeline(doc, character, { identity: this.identity, epistemic: this.epistemic });
    }

    parseStoryTimestamp(input, options = {}) {
        return parseStoryTimestamp(input, options);
    }

    dispose() {
        /* no persistent resources */
    }
}

export function createTemporalModule() {
    return defineModule({
        id: 'temporal.service',
        layer: 'extraction',
        version: '2.0.0',
        description: 'Temporal validity, chronology, state expiry and timeline integrity',
        dependencies: ['domain.canonical', 'domain.identity', 'ingestion.service', 'wkw.service', 'epistemic.service'],
        provides: ['temporal.service'],
        requires: ['domain.canonical', 'domain.identity', 'ingestion.service', 'wkw.service', 'epistemic.service'],
        init(ctx) {
            const engine = new TemporalEngine({
                canonical: ctx.getService('domain.canonical'),
                identity: ctx.getService('domain.identity'),
                ingestion: ctx.getService('ingestion.service'),
                wkw: ctx.getService('wkw.service'),
                epistemic: ctx.getService('epistemic.service'),
                logger: ctx.logger,
                events: ctx.events,
                clock: ctx.clock,
            });
            ctx.provide('temporal.service', engine);
        },
        dispose(ctx) {
            if (ctx.hasService('temporal.service')) ctx.getService('temporal.service').dispose();
        },
    });
}
