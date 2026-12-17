const BUILT_IN_TYPES = Object.freeze([
    'entity',
    'fact',
    'event',
    'relationship',
    'knowledge_claim',
    'state',
    'rule',
    'recap',
    'chapter',
]);

const LIFECYCLE_STATES = new Set([
    'active',
    'superseded',
    'disproved',
    'expired',
    'archived',
    'quarantined',
]);

const EVIDENCE_KINDS = new Set([
    'direct_statement',
    'observed_event',
    'inference',
    'speculation',
    'rumour',
    'user_confirmed_canon',
]);

function isPlainObject(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function clone(value) {
    return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
}

function requireText(value, label, maxLength = 500) {
    const text = String(value ?? '').trim();
    if (!text) throw new TypeError(label + ' is required');
    if (text.length > maxLength) throw new RangeError(label + ' exceeds ' + maxLength + ' characters');
    return text;
}

function normalizeScope(scope) {
    if (!isPlainObject(scope)) throw new TypeError('An explicit memory scope is required');
    const kind = scope.kind;
    const id = requireText(scope.id, 'Scope ID', 300);
    if (kind === 'chat' || kind === 'story') return { kind: 'chat', id };
    if (kind === 'global' && scope.shared === true) return { kind: 'global', id, shared: true };
    throw new TypeError('Scope must be chat/story scoped or explicitly shared global scope');
}

function defaultId() {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    return 'mem_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 12);
}

export class MemoryTypeRegistry {
    constructor(types = BUILT_IN_TYPES) {
        this.types = new Map();
        for (const type of types) this.register(type);
    }

    register(type, validator = null) {
        const name = requireText(type, 'Record type', 100).toLowerCase();
        if (!/^[a-z][a-z0-9_:-]*$/.test(name)) throw new TypeError('Record type contains unsupported characters');
        if (this.types.has(name)) throw new Error('Record type is already registered: ' + name);
        if (validator !== null && typeof validator !== 'function') throw new TypeError('Record validator must be a function');
        this.types.set(name, validator);
        return () => this.types.delete(name);
    }

    has(type) {
        return this.types.has(type);
    }

    validate(type, record) {
        const validator = this.types.get(type);
        if (!this.types.has(type)) throw new TypeError('Unsupported record type: ' + type);
        if (validator) validator(record);
        return true;
    }

    list() {
        return [...this.types.keys()];
    }
}

export function createMemoryDocument(scopeInput, { now = () => Date.now() } = {}) {
    const scope = normalizeScope(scopeInput);
    return {
        format: 'nexus-memory-next',
        schemaVersion: 1,
        scope,
        revision: 0,
        createdAt: now(),
        updatedAt: now(),
        records: [],
        metadata: {},
        extensions: {},
    };
}

export function createMemoryRecord(input, scopeInput, {
    idFactory = defaultId,
    now = () => Date.now(),
    registry = new MemoryTypeRegistry(),
} = {}) {
    if (!isPlainObject(input)) throw new TypeError('Record input must be a plain object');
    const scope = normalizeScope(scopeInput);
    const type = requireText(input.type, 'Record type', 100).toLowerCase();
    registry.validate(type, input);
    const timestamp = now();
    const record = {
        id: requireText(input.id || idFactory(), 'Record ID', 300),
        type,
        scope,
        title: String(input.title ?? '').trim().slice(0, 500),
        content: input.content === undefined ? '' : clone(input.content),
        sourceEvidence: Array.isArray(input.sourceEvidence) ? clone(input.sourceEvidence) : [],
        knowledge: {
            visibility: ['public', 'character-specific', 'unknown'].includes(input.knowledge?.visibility)
                ? input.knowledge.visibility : 'unknown',
            knownBy: Array.isArray(input.knowledge?.knownBy) ? [...new Set(input.knowledge.knownBy.map(String).filter(Boolean))] : [],
            notKnownBy: Array.isArray(input.knowledge?.notKnownBy) ? [...new Set(input.knowledge.notKnownBy.map(String).filter(Boolean))] : [],
            evidenceIds: Array.isArray(input.knowledge?.evidenceIds) ? [...new Set(input.knowledge.evidenceIds.map(String).filter(Boolean))] : [],
        },
        confidence: Number.isFinite(Number(input.confidence)) ? Math.max(0, Math.min(1, Number(input.confidence))) : 0.5,
        temporalValidity: isPlainObject(input.temporalValidity) ? clone(input.temporalValidity) : {},
        lifecycle: LIFECYCLE_STATES.has(input.lifecycle) ? input.lifecycle : 'active',
        protection: {
            pinned: input.protection?.pinned === true,
            manual: input.protection?.manual === true,
            lockedFields: Array.isArray(input.protection?.lockedFields) ? [...new Set(input.protection.lockedFields.map(String))] : [],
        },
        revision: Number.isSafeInteger(input.revision) && input.revision > 0 ? input.revision : 1,
        createdAt: Number.isFinite(Number(input.createdAt)) ? Number(input.createdAt) : timestamp,
        updatedAt: Number.isFinite(Number(input.updatedAt)) ? Number(input.updatedAt) : timestamp,
        metadata: isPlainObject(input.metadata) ? clone(input.metadata) : {},
        extensions: isPlainObject(input.extensions) ? clone(input.extensions) : {},
    };
    validateMemoryRecord(record, scope, registry);
    return record;
}

export function validateMemoryRecord(record, scopeInput, registry = new MemoryTypeRegistry()) {
    const scope = normalizeScope(scopeInput);
    if (!isPlainObject(record)) throw new TypeError('Memory record must be a plain object');
    requireText(record.id, 'Record ID', 300);
    requireText(record.type, 'Record type', 100);
    registry.validate(record.type, record);
    const recordScope = normalizeScope(record.scope);
    if (recordScope.kind !== scope.kind || recordScope.id !== scope.id) {
        throw new Error('Record scope does not match its containing document');
    }
    if (!Array.isArray(record.sourceEvidence)) throw new TypeError('Record sourceEvidence must be an array');
    for (const evidence of record.sourceEvidence) {
        if (!isPlainObject(evidence)) throw new TypeError('Evidence entries must be plain objects');
        requireText(evidence.kind, 'Evidence kind', 100);
        if (!EVIDENCE_KINDS.has(evidence.kind) && evidence.custom !== true) {
            throw new TypeError('Unsupported evidence kind: ' + evidence.kind);
        }
    }
    if (!Number.isFinite(Number(record.confidence)) || record.confidence < 0 || record.confidence > 1) {
        throw new RangeError('Record confidence must be between 0 and 1');
    }
    if (!LIFECYCLE_STATES.has(record.lifecycle)) throw new TypeError('Invalid record lifecycle state');
    if (!isPlainObject(record.knowledge)
        || !['public', 'character-specific', 'unknown'].includes(record.knowledge.visibility)
        || !Array.isArray(record.knowledge.knownBy)
        || !Array.isArray(record.knowledge.notKnownBy)
        || !Array.isArray(record.knowledge.evidenceIds)) {
        throw new TypeError('Record knowledge boundaries are invalid');
    }
    if (record.knowledge.visibility === 'character-specific' && record.knowledge.knownBy.length === 0) {
        throw new Error('Character-specific knowledge must identify at least one character who knows it');
    }
    if (!isPlainObject(record.protection) || !isPlainObject(record.metadata) || !isPlainObject(record.extensions)) {
        throw new TypeError('Record protection, metadata and extensions must be plain objects');
    }
    return true;
}

export function validateMemoryDocument(document, registry = new MemoryTypeRegistry()) {
    if (!isPlainObject(document) || document.format !== 'nexus-memory-next' || document.schemaVersion !== 1) {
        throw new TypeError('Unsupported memory document format or schema version');
    }
    const scope = normalizeScope(document.scope);
    if (!Array.isArray(document.records)) throw new TypeError('Document records must be an array');
    const ids = new Set();
    for (const record of document.records) {
        validateMemoryRecord(record, scope, registry);
        if (ids.has(record.id)) throw new Error('Duplicate record ID: ' + record.id);
        ids.add(record.id);
    }
    if (!isPlainObject(document.metadata) || !isPlainObject(document.extensions)) {
        throw new TypeError('Document metadata and extensions must be plain objects');
    }
    return true;
}

export const memoryRecordTypes = BUILT_IN_TYPES;
export const memoryEvidenceKinds = Object.freeze([...EVIDENCE_KINDS]);
