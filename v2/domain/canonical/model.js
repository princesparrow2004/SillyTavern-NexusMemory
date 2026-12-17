import { ErrorCodes, NexusError } from '../../core/errors.js';
import { deepClone, deepMerge, isPlainObject, normalizeStringArray, validateSchema } from '../../core/validation.js';
import {
    CANONICAL_SCHEMA_VERSION,
    COMMITMENT_STATUSES,
    COMMON_RECORD_KEYS,
    LIFECYCLE_STATES,
    LIFECYCLE_TRANSITIONS,
    RECORD_ID_PREFIXES,
    RECORD_TYPES,
    TYPE_FIELDS,
} from './constants.js';
import { getRecordSchema } from './schemas.js';

const COMMITMENT_KEYS = new Set([
    'id',
    'description',
    'status',
    'commitmentType',
    'parties',
    'due',
    'conditions',
    'consequences',
    'sourceRecordIds',
    'fulfilledByRecordIds',
    'metadata',
    'extensions',
]);

function isoNow(now) {
    const value = Number.isFinite(now) ? now : Date.now();
    return new Date(value).toISOString();
}

function hashString(input) {
    let hash = 0x811c9dc5;
    const text = String(input);
    for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(36);
}

export function stableId(type, key) {
    if (!RECORD_TYPES.includes(type)) throw new NexusError(`Unknown record type "${type}"`, { code: ErrorCodes.VALIDATION_ERROR });
    return `${RECORD_ID_PREFIXES[type]}_${hashString(`${type}:${key}`)}`;
}

export function generateRecordId(type) {
    if (!RECORD_TYPES.includes(type)) throw new NexusError(`Unknown record type "${type}"`, { code: ErrorCodes.VALIDATION_ERROR });
    const prefix = RECORD_ID_PREFIXES[type];
    const random = globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 12) : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    return `${prefix}_${random}`;
}

export function generateCommitmentId() {
    const random = globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 12) : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    return `cmt_${random}`;
}

export function normalizeScope(raw) {
    if (raw === undefined || raw === null) return { kind: 'chat', id: null, label: '', metadata: {} };
    if (typeof raw === 'string') return { kind: 'custom', id: raw, label: '', metadata: {} };
    if (!isPlainObject(raw)) return raw;
    const out = deepClone(raw);
    out.kind = typeof raw.kind === 'string' && raw.kind.trim() ? raw.kind : 'chat';
    out.id = raw.id ?? null;
    out.label = typeof raw.label === 'string' ? raw.label : '';
    out.metadata = isPlainObject(raw.metadata) ? deepClone(raw.metadata) : {};
    return out;
}

export function normalizeEvidence(raw) {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) return raw;
    return raw.map(item => {
        if (typeof item === 'string') return { kind: 'text', excerpt: item, metadata: {} };
        if (!isPlainObject(item)) return deepClone(item);
        const out = deepClone(item);
        out.kind = typeof item.kind === 'string' && item.kind.trim() ? item.kind : 'unspecified';
        out.metadata = isPlainObject(item.metadata) ? deepClone(item.metadata) : {};
        return out;
    });
}

export function normalizeTemporalValidity(raw) {
    if (raw === undefined || raw === null) return { metadata: {} };
    if (typeof raw === 'string' || typeof raw === 'number') return { validAt: raw, metadata: {} };
    if (!isPlainObject(raw)) return raw;
    const out = deepClone(raw);
    out.metadata = isPlainObject(raw.metadata) ? deepClone(raw.metadata) : {};
    return out;
}

export function normalizeLifecycle(raw) {
    if (raw === undefined || raw === null) return { status: 'active', metadata: {} };
    if (typeof raw === 'string') return { status: raw, metadata: {} };
    if (!isPlainObject(raw)) return raw;
    const out = deepClone(raw);
    out.status = typeof raw.status === 'string' ? raw.status : 'active';
    out.metadata = isPlainObject(raw.metadata) ? deepClone(raw.metadata) : {};
    return out;
}

export function normalizeProtection(raw) {
    if (raw === undefined || raw === null) return { level: 'none', locked: false, metadata: {} };
    if (typeof raw === 'string') return { level: raw, locked: false, metadata: {} };
    if (!isPlainObject(raw)) return raw;
    const out = deepClone(raw);
    out.level = typeof raw.level === 'string' && raw.level.trim() ? raw.level : 'none';
    out.locked = Boolean(raw.locked);
    out.metadata = isPlainObject(raw.metadata) ? deepClone(raw.metadata) : {};
    return out;
}

export function normalizeRevision(raw, now = Date.now()) {
    const timestamp = isoNow(now);
    if (raw === undefined || raw === null) return { number: 1, createdAt: timestamp, updatedAt: timestamp, metadata: {} };
    if (typeof raw === 'number') return { number: raw, createdAt: timestamp, updatedAt: timestamp, metadata: {} };
    if (!isPlainObject(raw)) return raw;
    const out = deepClone(raw);
    out.number = Number.isInteger(raw.number) ? raw.number : 1;
    out.createdAt = raw.createdAt ?? timestamp;
    out.updatedAt = raw.updatedAt ?? timestamp;
    out.metadata = isPlainObject(raw.metadata) ? deepClone(raw.metadata) : {};
    return out;
}

export function normalizeCommitment(raw) {
    if (!isPlainObject(raw)) return deepClone(raw);
    const unknown = {};
    for (const [key, value] of Object.entries(raw)) {
        if (!COMMITMENT_KEYS.has(key)) unknown[key] = deepClone(value);
    }
    const out = deepClone(raw);
    for (const key of Object.keys(unknown)) delete out[key];
    out.id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : generateCommitmentId();
    out.description = String(raw.description ?? '');
    out.status = typeof raw.status === 'string' ? raw.status : 'open';
    out.commitmentType = typeof raw.commitmentType === 'string' ? raw.commitmentType : '';
    out.parties = normalizeStringArray(raw.parties);
    out.due = raw.due;
    out.conditions = normalizeStringArray(raw.conditions);
    out.consequences = normalizeStringArray(raw.consequences);
    out.sourceRecordIds = normalizeStringArray(raw.sourceRecordIds);
    out.fulfilledByRecordIds = normalizeStringArray(raw.fulfilledByRecordIds);
    out.metadata = isPlainObject(raw.metadata) ? deepClone(raw.metadata) : {};
    out.extensions = { ...unknown, ...(isPlainObject(raw.extensions) ? deepClone(raw.extensions) : {}) };
    return out;
}

export function normalizeCommitments(raw) {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) return raw;
    return raw.map(normalizeCommitment);
}

function normalizeMessageRange(raw) {
    if (raw === undefined) return undefined;
    if (!isPlainObject(raw)) return raw;
    return {
        ...deepClone(raw),
        from: Number.isInteger(raw.from) ? raw.from : 0,
        to: Number.isInteger(raw.to) ? raw.to : 0,
        metadata: isPlainObject(raw.metadata) ? deepClone(raw.metadata) : {},
    };
}

function assignOptional(target, key, value) {
    if (value === undefined) delete target[key];
    else target[key] = value;
}

export function normalizeRecord(raw, { now = Date.now(), typeHint = null } = {}) {
    if (!isPlainObject(raw)) throw new NexusError('Record must be a plain object', { code: ErrorCodes.VALIDATION_ERROR });
    const type = raw.type || typeHint;
    if (!RECORD_TYPES.includes(type)) {
        throw new NexusError(`Unsupported record type "${type}"`, { code: ErrorCodes.VALIDATION_ERROR, details: { type } });
    }
    const knownKeys = new Set([...COMMON_RECORD_KEYS, ...TYPE_FIELDS[type]]);
    const unknown = {};
    for (const [key, value] of Object.entries(raw)) {
        if (!knownKeys.has(key)) unknown[key] = deepClone(value);
    }
    const out = deepClone(raw);
    for (const key of Object.keys(unknown)) delete out[key];

    out.type = type;
    out.id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : generateRecordId(type);
    out.scope = normalizeScope(raw.scope);
    out.sourceEvidence = normalizeEvidence(raw.sourceEvidence);
    out.confidence = Number.isFinite(raw.confidence) ? Math.min(1, Math.max(0, raw.confidence)) : 1;
    out.temporalValidity = normalizeTemporalValidity(raw.temporalValidity);
    out.lifecycle = normalizeLifecycle(raw.lifecycle);
    out.protection = normalizeProtection(raw.protection);
    out.revision = normalizeRevision(raw.revision, now);
    out.metadata = isPlainObject(raw.metadata) ? deepClone(raw.metadata) : {};
    out.extensions = { ...unknown, ...(isPlainObject(raw.extensions) ? deepClone(raw.extensions) : {}) };
    out.commitments = normalizeCommitments(raw.commitments);

    switch (type) {
        case 'entity':
            out.name = String(raw.name ?? '');
            out.entityType = typeof raw.entityType === 'string' ? raw.entityType : '';
            out.aliases = normalizeStringArray(raw.aliases);
            out.titles = normalizeStringArray(raw.titles);
            out.pronouns = normalizeStringArray(raw.pronouns);
            out.references = normalizeStringArray(raw.references);
            if (raw.classification !== undefined && !isPlainObject(raw.classification)) {
                out.classification = raw.classification;
            } else {
                const rawClass = isPlainObject(raw.classification) ? deepClone(raw.classification) : {};
                out.classification = {
                    ...rawClass,
                    source: typeof rawClass.source === 'string' ? rawClass.source : 'default',
                    confidence: Number.isFinite(rawClass.confidence) ? Math.min(1, Math.max(0, rawClass.confidence)) : 0.5,
                    label: typeof rawClass.label === 'string' ? rawClass.label : '',
                    metadata: isPlainObject(rawClass.metadata) ? deepClone(rawClass.metadata) : {},
                };
            }
            out.description = typeof raw.description === 'string' ? raw.description : '';
            out.attributes = isPlainObject(raw.attributes) ? deepClone(raw.attributes) : {};
            break;
        case 'fact':
            out.statement = String(raw.statement ?? '');
            out.subjectId = typeof raw.subjectId === 'string' ? raw.subjectId : '';
            out.predicate = typeof raw.predicate === 'string' ? raw.predicate : '';
            out.value = raw.value;
            out.qualifiers = isPlainObject(raw.qualifiers) ? deepClone(raw.qualifiers) : {};
            break;
        case 'event':
            out.title = String(raw.title ?? '');
            out.description = typeof raw.description === 'string' ? raw.description : '';
            out.participants = normalizeStringArray(raw.participants);
            out.locationId = typeof raw.locationId === 'string' ? raw.locationId : '';
            out.occurredAt = raw.occurredAt;
            assignOptional(out, 'sequence', Number.isFinite(raw.sequence) ? raw.sequence : undefined);
            out.outcome = typeof raw.outcome === 'string' ? raw.outcome : '';
            out.causes = normalizeStringArray(raw.causes);
            out.effects = normalizeStringArray(raw.effects);
            break;
        case 'relationship':
            out.fromId = String(raw.fromId ?? '');
            out.toId = String(raw.toId ?? '');
            out.relationshipType = String(raw.relationshipType ?? '');
            out.description = typeof raw.description === 'string' ? raw.description : '';
            assignOptional(out, 'strength', Number.isFinite(raw.strength) ? raw.strength : undefined);
            out.direction = typeof raw.direction === 'string' ? raw.direction : 'directed';
            out.since = raw.since;
            out.until = raw.until;
            break;
        case 'knowledge_claim':
            out.claim = String(raw.claim ?? '');
            out.subjectId = typeof raw.subjectId === 'string' ? raw.subjectId : '';
            out.holderId = typeof raw.holderId === 'string' ? raw.holderId : '';
            out.knowledgeState = typeof raw.knowledgeState === 'string' ? raw.knowledgeState : 'known';
            out.truthStatus = typeof raw.truthStatus === 'string' ? raw.truthStatus : 'unknown';
            out.relatedRecordIds = normalizeStringArray(raw.relatedRecordIds);
            out.epistemicScope = typeof raw.epistemicScope === 'string' ? raw.epistemicScope : '';
            break;
        case 'state':
            out.subjectId = String(raw.subjectId ?? '');
            out.stateType = String(raw.stateType ?? '');
            out.value = raw.value;
            out.description = typeof raw.description === 'string' ? raw.description : '';
            out.since = raw.since;
            out.until = raw.until;
            out.previousStateId = typeof raw.previousStateId === 'string' ? raw.previousStateId : '';
            break;
        case 'rule':
            out.name = String(raw.name ?? '');
            out.description = typeof raw.description === 'string' ? raw.description : '';
            out.ruleType = typeof raw.ruleType === 'string' ? raw.ruleType : 'world_rule';
            out.conditions = Array.isArray(raw.conditions) ? deepClone(raw.conditions) : [];
            out.effects = Array.isArray(raw.effects) ? deepClone(raw.effects) : [];
            out.appliesToIds = normalizeStringArray(raw.appliesToIds);
            out.enforcement = typeof raw.enforcement === 'string' ? raw.enforcement : 'soft';
            out.exceptions = Array.isArray(raw.exceptions) ? deepClone(raw.exceptions) : [];
            break;
        case 'recap':
            out.title = typeof raw.title === 'string' ? raw.title : '';
            out.summary = String(raw.summary ?? '');
            assignOptional(out, 'messageRange', normalizeMessageRange(raw.messageRange));
            out.sourceMessageIds = normalizeStringArray(raw.sourceMessageIds);
            out.actorIds = normalizeStringArray(raw.actorIds);
            out.eventIds = normalizeStringArray(raw.eventIds);
            out.factIds = normalizeStringArray(raw.factIds);
            assignOptional(out, 'sequence', Number.isFinite(raw.sequence) ? raw.sequence : undefined);
            break;
        case 'chapter':
            out.title = typeof raw.title === 'string' ? raw.title : '';
            out.summary = String(raw.summary ?? '');
            out.recapIds = normalizeStringArray(raw.recapIds);
            out.eventIds = normalizeStringArray(raw.eventIds);
            assignOptional(out, 'sequence', Number.isFinite(raw.sequence) ? raw.sequence : undefined);
            out.tags = normalizeStringArray(raw.tags);
            assignOptional(out, 'messageRange', normalizeMessageRange(raw.messageRange));
            break;
        default:
            break;
    }
    return out;
}

function temporalComparable(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string') {
        const parsed = Date.parse(value);
        if (Number.isFinite(parsed)) return parsed;
    }
    return null;
}

export function validateRecord(record) {
    const errors = [];
    if (!isPlainObject(record)) {
        return { ok: false, errors: ['record must be a plain object'] };
    }
    if (!RECORD_TYPES.includes(record.type)) {
        return { ok: false, errors: [`unsupported record type "${record.type}"`] };
    }
    const schema = getRecordSchema(record.type);
    const result = validateSchema(schema, record);
    errors.push(...result.errors);

    if (isPlainObject(record.temporalValidity)) {
        const from = temporalComparable(record.temporalValidity.from);
        const to = temporalComparable(record.temporalValidity.to);
        if (from !== null && to !== null && from > to) errors.push('temporalValidity.from must not be after temporalValidity.to');
    }
    if (isPlainObject(record.lifecycle) && !LIFECYCLE_STATES.includes(record.lifecycle.status)) {
        errors.push(`lifecycle.status must be one of: ${LIFECYCLE_STATES.join(', ')}`);
    }
    if (Array.isArray(record.commitments)) {
        const seen = new Set();
        record.commitments.forEach((commitment, index) => {
            if (!isPlainObject(commitment)) return;
            if (typeof commitment.id === 'string' && commitment.id) {
                if (seen.has(commitment.id)) errors.push(`commitments[${index}].id duplicates "${commitment.id}"`);
                seen.add(commitment.id);
            }
            if (typeof commitment.status === 'string' && !COMMITMENT_STATUSES.includes(commitment.status)) {
                errors.push(`commitments[${index}].status must be one of: ${COMMITMENT_STATUSES.join(', ')}`);
            }
        });
    }
    if (record.type === 'state' && record.previousStateId && record.previousStateId === record.id) {
        errors.push('state.previousStateId must not reference itself');
    }
    if ((record.type === 'recap' || record.type === 'chapter') && isPlainObject(record.messageRange)) {
        if (Number.isInteger(record.messageRange.from) && Number.isInteger(record.messageRange.to) && record.messageRange.from > record.messageRange.to) {
            errors.push('messageRange.from must not be greater than messageRange.to');
        }
    }
    return { ok: errors.length === 0, errors };
}

export function assertValidRecord(record) {
    const result = validateRecord(record);
    if (!result.ok) {
        throw new NexusError('Canonical record failed validation', {
            code: ErrorCodes.VALIDATION_ERROR,
            details: { errors: result.errors, recordId: record?.id ?? null, recordType: record?.type ?? null },
        });
    }
    return record;
}

export function createRecord(type, data = {}, { now = Date.now() } = {}) {
    if (!isPlainObject(data)) throw new NexusError('Record data must be a plain object', { code: ErrorCodes.VALIDATION_ERROR });
    const normalized = normalizeRecord({ ...data, type }, { now, typeHint: type });
    return assertValidRecord(normalized);
}

export function updateRecord(record, changes = {}, { now = Date.now(), reason = '', changedBy = '' } = {}) {
    if (!isPlainObject(changes)) throw new NexusError('Record changes must be a plain object', { code: ErrorCodes.VALIDATION_ERROR });
    const current = normalizeRecord(record, { now });
    if (changes.id !== undefined && changes.id !== current.id) {
        throw new NexusError('Record identity cannot be changed', { code: ErrorCodes.VALIDATION_ERROR, details: { id: current.id } });
    }
    if (changes.type !== undefined && changes.type !== current.type) {
        throw new NexusError('Record type cannot be changed', { code: ErrorCodes.VALIDATION_ERROR, details: { type: current.type } });
    }
    const merged = deepMerge(current, changes);
    merged.id = current.id;
    merged.type = current.type;
    const previousNumber = Number.isInteger(current.revision?.number) ? current.revision.number : 1;
    merged.revision = {
        ...(isPlainObject(current.revision) ? current.revision : {}),
        ...(isPlainObject(changes.revision) ? changes.revision : {}),
        number: previousNumber + 1,
        previousNumber,
        updatedAt: isoNow(now),
        changedBy: changedBy || current.revision?.changedBy || '',
        reason: reason || current.revision?.reason || '',
    };
    const normalized = normalizeRecord(merged, { now });
    return assertValidRecord(normalized);
}

export function canTransitionLifecycle(from, to) {
    if (!LIFECYCLE_STATES.includes(from) || !LIFECYCLE_STATES.includes(to)) return false;
    return (LIFECYCLE_TRANSITIONS[from] || []).includes(to);
}

export function transitionLifecycle(record, nextStatus, { now = Date.now(), reason = '', changedBy = '', supersededBy = null } = {}) {
    const current = normalizeRecord(record, { now });
    const from = current.lifecycle?.status;
    if (!LIFECYCLE_STATES.includes(nextStatus)) {
        throw new NexusError(`Unknown lifecycle status "${nextStatus}"`, { code: ErrorCodes.VALIDATION_ERROR, details: { status: nextStatus } });
    }
    if (!canTransitionLifecycle(from, nextStatus)) {
        throw new NexusError(`Lifecycle transition "${from}" -> "${nextStatus}" is not allowed`, {
            code: ErrorCodes.LIFECYCLE_ERROR,
            details: { from, to: nextStatus, recordId: current.id },
        });
    }
    const lifecycle = {
        ...current.lifecycle,
        status: nextStatus,
        changedAt: isoNow(now),
        changedBy,
        reason,
    };
    if (supersededBy) lifecycle.supersededBy = supersededBy;
    return updateRecord(current, { lifecycle }, { now, reason, changedBy });
}

export function isRecordActive(record) {
    return record?.lifecycle?.status === 'active';
}

export function isRecordProtected(record) {
    const protection = record?.protection;
    if (!protection) return false;
    return Boolean(protection.locked) || (typeof protection.level === 'string' && protection.level !== 'none');
}

export function isTemporallyValid(record, at = Date.now()) {
    const validity = record?.temporalValidity;
    if (!isPlainObject(validity)) return true;
    const point = temporalComparable(at);
    const from = temporalComparable(validity.from);
    const to = temporalComparable(validity.to);
    if (point === null) return true;
    if (from !== null && point < from) return false;
    if (to !== null && point > to) return false;
    return true;
}

export function normalizeCanonicalDocument(raw, { now = Date.now() } = {}) {
    if (!isPlainObject(raw)) throw new NexusError('Canonical document must be a plain object', { code: ErrorCodes.VALIDATION_ERROR });
    const knownDocKeys = new Set(['schemaVersion', 'records', 'metadata', 'extensions']);
    const unknown = {};
    for (const [key, value] of Object.entries(raw)) {
        if (!knownDocKeys.has(key)) unknown[key] = deepClone(value);
    }
    const out = deepClone(raw);
    for (const key of Object.keys(unknown)) delete out[key];
    out.schemaVersion = Number.isInteger(raw.schemaVersion) ? raw.schemaVersion : CANONICAL_SCHEMA_VERSION;
    out.metadata = isPlainObject(raw.metadata) ? deepClone(raw.metadata) : {};
    out.extensions = { ...unknown, ...(isPlainObject(raw.extensions) ? deepClone(raw.extensions) : {}) };
    out.records = [];
    const unsupported = Array.isArray(out.extensions.unsupportedRecords) ? [...out.extensions.unsupportedRecords] : [];
    const rawRecords = Array.isArray(raw.records) ? raw.records : [];
    for (const item of rawRecords) {
        if (isPlainObject(item) && RECORD_TYPES.includes(item.type)) out.records.push(normalizeRecord(item, { now }));
        else unsupported.push(deepClone(item));
    }
    if (unsupported.length) out.extensions.unsupportedRecords = unsupported;
    else delete out.extensions.unsupportedRecords;
    return out;
}

export function createCanonicalDocument({ records = [], metadata = {}, extensions = {}, schemaVersion = CANONICAL_SCHEMA_VERSION } = {}, { now = Date.now() } = {}) {
    return normalizeCanonicalDocument({ schemaVersion, records, metadata, extensions }, { now });
}

export function validateReferentialIntegrity(doc) {
    const errors = [];
    const warnings = [];
    if (!isPlainObject(doc) || !Array.isArray(doc.records)) {
        return { ok: false, errors: ['document.records must be an array'], warnings };
    }
    const byId = new Map();
    doc.records.forEach((record, index) => {
        if (!isPlainObject(record)) {
            errors.push(`records[${index}] must be a plain object`);
            return;
        }
        if (typeof record.id !== 'string' || !record.id) {
            errors.push(`records[${index}] is missing a stable id`);
            return;
        }
        if (byId.has(record.id)) errors.push(`duplicate record id "${record.id}"`);
        else byId.set(record.id, record);
    });

    const checkRef = (record, field, value, expectedTypes) => {
        if (value === undefined || value === null || value === '') return;
        if (typeof value !== 'string') {
            errors.push(`${record.id}.${field} must be a record id string`);
            return;
        }
        const target = byId.get(value);
        if (!target) {
            errors.push(`${record.id}.${field} references missing record "${value}"`);
            return;
        }
        if (expectedTypes && !expectedTypes.includes(target.type)) {
            errors.push(`${record.id}.${field} references ${target.type} "${value}" but expected ${expectedTypes.join('|')}`);
        }
    };
    const checkRefArray = (record, field, values, expectedTypes) => {
        if (values === undefined || values === null) return;
        if (!Array.isArray(values)) {
            errors.push(`${record.id}.${field} must be an array of record ids`);
            return;
        }
        values.forEach((value, index) => checkRef(record, `${field}[${index}]`, value, expectedTypes));
    };

    for (const record of doc.records) {
        if (!isPlainObject(record)) continue;
        if (isPlainObject(record.lifecycle)) checkRef(record, 'lifecycle.supersededBy', record.lifecycle.supersededBy, null);
        if (Array.isArray(record.commitments)) {
            record.commitments.forEach((commitment, index) => {
                if (!isPlainObject(commitment)) return;
                checkRefArray(record, `commitments[${index}].parties`, commitment.parties, ['entity']);
                checkRefArray(record, `commitments[${index}].sourceRecordIds`, commitment.sourceRecordIds, null);
                checkRefArray(record, `commitments[${index}].fulfilledByRecordIds`, commitment.fulfilledByRecordIds, null);
            });
        }
        switch (record.type) {
            case 'fact':
                checkRef(record, 'subjectId', record.subjectId, ['entity']);
                break;
            case 'event':
                checkRefArray(record, 'participants', record.participants, ['entity']);
                checkRef(record, 'locationId', record.locationId, ['entity']);
                checkRefArray(record, 'causes', record.causes, ['event']);
                checkRefArray(record, 'effects', record.effects, ['event']);
                break;
            case 'relationship':
                checkRef(record, 'fromId', record.fromId, ['entity']);
                checkRef(record, 'toId', record.toId, ['entity']);
                break;
            case 'knowledge_claim':
                checkRef(record, 'subjectId', record.subjectId, ['entity']);
                checkRef(record, 'holderId', record.holderId, ['entity']);
                checkRefArray(record, 'relatedRecordIds', record.relatedRecordIds, null);
                break;
            case 'state':
                checkRef(record, 'subjectId', record.subjectId, ['entity']);
                checkRef(record, 'previousStateId', record.previousStateId, ['state']);
                break;
            case 'rule':
                checkRefArray(record, 'appliesToIds', record.appliesToIds, ['entity']);
                break;
            case 'recap':
                checkRefArray(record, 'actorIds', record.actorIds, ['entity']);
                checkRefArray(record, 'eventIds', record.eventIds, ['event']);
                checkRefArray(record, 'factIds', record.factIds, ['fact']);
                break;
            case 'chapter':
                checkRefArray(record, 'recapIds', record.recapIds, ['recap']);
                checkRefArray(record, 'eventIds', record.eventIds, ['event']);
                break;
            default:
                break;
        }
    }
    return { ok: errors.length === 0, errors, warnings };
}

export function validateCanonicalDocument(doc) {
    const errors = [];
    const warnings = [];
    if (!isPlainObject(doc)) return { ok: false, errors: ['document must be a plain object'], warnings };
    if (!Number.isInteger(doc.schemaVersion)) errors.push('schemaVersion must be an integer');
    else if (doc.schemaVersion > CANONICAL_SCHEMA_VERSION) errors.push(`unsupported schemaVersion ${doc.schemaVersion}; maximum supported is ${CANONICAL_SCHEMA_VERSION}`);
    else if (doc.schemaVersion < CANONICAL_SCHEMA_VERSION) errors.push(`schemaVersion ${doc.schemaVersion} requires migration to ${CANONICAL_SCHEMA_VERSION}`);
    if (doc.metadata !== undefined && !isPlainObject(doc.metadata)) errors.push('metadata must be a plain object');
    if (doc.extensions !== undefined && !isPlainObject(doc.extensions)) errors.push('extensions must be a plain object');
    if (!Array.isArray(doc.records)) {
        errors.push('records must be an array');
    } else {
        doc.records.forEach((record, index) => {
            const result = validateRecord(record);
            if (!result.ok) {
                const label = record?.id ? `records[${index}] (${record.id})` : `records[${index}]`;
                for (const error of result.errors) errors.push(`${label}: ${error}`);
            }
        });
    }
    const integrity = validateReferentialIntegrity(doc);
    errors.push(...integrity.errors);
    warnings.push(...integrity.warnings);
    const unsupported = doc.extensions?.unsupportedRecords;
    if (Array.isArray(unsupported) && unsupported.length) warnings.push(`Preserved ${unsupported.length} unsupported record(s) in extensions.unsupportedRecords`);
    return { ok: errors.length === 0, errors, warnings };
}

export function assertValidCanonicalDocument(doc) {
    const result = validateCanonicalDocument(doc);
    if (!result.ok) {
        throw new NexusError('Canonical document failed validation', {
            code: ErrorCodes.VALIDATION_ERROR,
            details: { errors: result.errors, warnings: result.warnings },
        });
    }
    return doc;
}

export function getRecordById(doc, id) {
    if (!isPlainObject(doc) || !Array.isArray(doc.records)) return null;
    return doc.records.find(record => record?.id === id) || null;
}

export function listRecordsByType(doc, type) {
    if (!isPlainObject(doc) || !Array.isArray(doc.records)) return [];
    return doc.records.filter(record => record?.type === type);
}

export function listActiveRecords(doc) {
    if (!isPlainObject(doc) || !Array.isArray(doc.records)) return [];
    return doc.records.filter(record => isRecordActive(record));
}

export function collectCommitments(doc) {
    if (!isPlainObject(doc) || !Array.isArray(doc.records)) return [];
    const out = [];
    for (const record of doc.records) {
        if (!isPlainObject(record) || !Array.isArray(record.commitments)) continue;
        for (const commitment of record.commitments) {
            if (!isPlainObject(commitment)) continue;
            out.push({ recordId: record.id, recordType: record.type, ...deepClone(commitment) });
        }
    }
    return out;
}

export function upsertRecord(doc, record, { now = Date.now() } = {}) {
    const normalizedDoc = normalizeCanonicalDocument(doc, { now });
    const normalizedRecord = normalizeRecord(record, { now });
    assertValidRecord(normalizedRecord);
    const index = normalizedDoc.records.findIndex(item => item.id === normalizedRecord.id);
    if (index >= 0) normalizedDoc.records[index] = normalizedRecord;
    else normalizedDoc.records.push(normalizedRecord);
    return normalizedDoc;
}
