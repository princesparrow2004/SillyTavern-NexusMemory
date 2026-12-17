import { ErrorCodes, NexusError } from '../core/errors.js';
import { defineModule } from '../core/module.js';
import { createLogger } from '../core/logger.js';
import { deepClone, deepMerge, isPlainObject } from '../core/validation.js';
import {
    createCanonicalDocument,
    normalizeCanonicalDocument,
    validateCanonicalDocument,
} from '../domain/canonical/model.js';

export const NIF_FORMAT = 'nexus-interchange';
export const NIF_FORMAT_VERSION = 1;
export const NIF_VERSION = 1;
export const NIF_ACCEPTED_FORMATS = Object.freeze(['nexus-interchange', 'NIF', 'nif', 'nexus-nif']);

const KNOWN_TOP_LEVEL_KEYS = new Set([
    'format',
    'formatVersion',
    'nifVersion',
    'version',
    'schemaVersion',
    'exportedAt',
    'generator',
    'kind',
    'source',
    'document',
    'records',
    'metadata',
    'extensions',
    'evidence',
    'identity',
    'knowledge',
    'temporal',
    'revisions',
    'protection',
    'checkpoints',
    'settings',
    'lorebook',
    'v1',
    'integrity',
    'checksum',
    'unknownFields',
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

export function stableStringify(value) {
    if (value === undefined || value === null) return 'null';
    if (typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
    const keys = Object.keys(value).filter(key => value[key] !== undefined).sort();
    return `{${keys.map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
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

function normalizeDocumentInput(raw, canonical = null) {
    if (!isPlainObject(raw)) return null;
    const candidate = isPlainObject(raw.document)
        ? raw.document
        : (Array.isArray(raw.records)
            ? {
                schemaVersion: raw.schemaVersion ?? 1,
                records: raw.records,
                metadata: isPlainObject(raw.metadata) ? raw.metadata : {},
                extensions: isPlainObject(raw.extensions) ? raw.extensions : {},
            }
            : null);
    if (!candidate) return null;
    try {
        return canonical?.normalizeCanonicalDocument
            ? canonical.normalizeCanonicalDocument(candidate)
            : normalizeCanonicalDocument(candidate);
    } catch {
        return deepClone(candidate);
    }
}

function validateDocumentWith(canonical, doc) {
    if (canonical?.validateCanonicalDocument) return canonical.validateCanonicalDocument(doc);
    return validateCanonicalDocument(doc);
}

function createEmptyDocument(canonical, now) {
    if (canonical?.createCanonicalDocument) return canonical.createCanonicalDocument({}, { now });
    return createCanonicalDocument({}, { now });
}

function normalizeCheckpoint(raw) {
    if (!isPlainObject(raw)) return null;
    const out = deepClone(raw);
    if (!isPlainObject(out.tiers)) out.tiers = {};
    for (const [key, value] of Object.entries(out.tiers)) {
        if (!Array.isArray(value)) out.tiers[key] = [];
    }
    if (!Number.isFinite(out.lastProcessedMsgIdx)) out.lastProcessedMsgIdx = -1;
    if (typeof out.id !== 'string' || !out.id.trim()) out.id = `cp_${hashString(stableStringify(out))}`;
    if (typeof out.label !== 'string' || !out.label.trim()) out.label = 'Imported Checkpoint';
    if (!Number.isFinite(out.timestamp)) out.timestamp = Date.now();
    return out;
}

function validateCheckpoint(raw) {
    const errors = [];
    if (!isPlainObject(raw)) return { ok: false, errors: ['checkpoint must be a plain object'] };
    if (raw.tiers !== undefined) {
        if (!isPlainObject(raw.tiers)) errors.push('checkpoint.tiers must be a plain object');
        else {
            for (const [key, value] of Object.entries(raw.tiers)) {
                if (!Array.isArray(value)) errors.push(`checkpoint.tiers.${key} must be an array`);
            }
        }
    }
    if (raw.lastProcessedMsgIdx !== undefined && raw.lastProcessedMsgIdx !== null && !Number.isFinite(raw.lastProcessedMsgIdx)) {
        errors.push('checkpoint.lastProcessedMsgIdx must be a finite number');
    }
    return { ok: errors.length === 0, errors };
}

export function deriveNifSections(document) {
    const records = Array.isArray(document?.records) ? document.records : [];
    const evidenceByRecord = {};
    const evidenceRefs = [];
    const identity = {
        redirects: isPlainObject(document?.extensions?.identity?.redirects) ? deepClone(document.extensions.identity.redirects) : {},
        mergeHistory: Array.isArray(document?.extensions?.identity?.mergeHistory) ? deepClone(document.extensions.identity.mergeHistory) : [],
        knownNames: [],
    };
    const knowledgeClaims = [];
    const knowledgeBoundaries = [];
    const temporalRecords = [];
    const revisionLedger = [];
    const protectionRecords = [];
    for (const record of records) {
        if (!isPlainObject(record)) continue;
        const evidence = Array.isArray(record.sourceEvidence) ? deepClone(record.sourceEvidence) : [];
        if (evidence.length) {
            evidenceByRecord[record.id] = evidence;
            for (const item of evidence) {
                const ref = item?.ref || (item?.messageId ? `message:${item.messageId}` : null);
                if (ref) evidenceRefs.push(ref);
            }
        }
        if (record.type === 'knowledge_claim' && record.extensions?.knowledgeKind === 'entity_name') {
            identity.knownNames.push({
                recordId: record.id,
                holderId: record.holderId || '',
                subjectId: record.subjectId || '',
                name: record.extensions?.name || record.claim || '',
                knowledgeState: record.knowledgeState || 'known',
            });
        }
        if (record.type === 'knowledge_claim' && isPlainObject(record.extensions?.wkw)) {
            const wkw = record.extensions.wkw;
            knowledgeClaims.push({
                recordId: record.id,
                fact: wkw.fact || record.claim || '',
                knownBy: Array.isArray(wkw.knownBy) ? [...wkw.knownBy] : [],
                unknownTo: Array.isArray(wkw.unknownTo) ? [...wkw.unknownTo] : [],
                suspectedBy: Array.isArray(wkw.suspectedBy) ? [...wkw.suspectedBy] : [],
                falseBeliefs: Array.isArray(wkw.falseBeliefs) ? deepClone(wkw.falseBeliefs) : [],
                hidingFrom: Array.isArray(wkw.hidingFrom) ? [...wkw.hidingFrom] : [],
                characterStates: isPlainObject(wkw.characterStates) ? deepClone(wkw.characterStates) : {},
                publicStatus: wkw.publicStatus || 'private',
                disclosureHistory: Array.isArray(wkw.disclosureHistory) ? deepClone(wkw.disclosureHistory) : [],
            });
            knowledgeBoundaries.push({
                recordId: record.id,
                knownBy: Array.isArray(wkw.knownBy) ? [...wkw.knownBy] : [],
                unknownTo: Array.isArray(wkw.unknownTo) ? [...wkw.unknownTo] : [],
                suspectedBy: Array.isArray(wkw.suspectedBy) ? [...wkw.suspectedBy] : [],
                hidingFrom: Array.isArray(wkw.hidingFrom) ? [...wkw.hidingFrom] : [],
                characterStates: isPlainObject(wkw.characterStates) ? deepClone(wkw.characterStates) : {},
            });
        }
        if (isPlainObject(record.extensions?.temporal) || (isPlainObject(record.temporalValidity) && Object.keys(record.temporalValidity).length > 0)) {
            temporalRecords.push({
                recordId: record.id,
                temporalValidity: deepClone(record.temporalValidity || {}),
                temporal: isPlainObject(record.extensions?.temporal) ? deepClone(record.extensions.temporal) : {},
            });
        }
        revisionLedger.push({
            recordId: record.id,
            type: record.type,
            revision: record.revision?.number ?? 1,
            lifecycle: record.lifecycle?.status || 'active',
            updatedAt: record.revision?.updatedAt ?? null,
            changedBy: record.revision?.changedBy || '',
            reason: record.revision?.reason || '',
        });
        const protection = isPlainObject(record.protection) ? record.protection : {};
        if ((protection.level && protection.level !== 'none') || protection.locked || protection.pinned || protection.manual) {
            protectionRecords.push({
                recordId: record.id,
                protection: deepClone(protection),
                reconciliation: isPlainObject(record.extensions?.reconciliation) ? {
                    pinned: record.extensions.reconciliation.pinned === true,
                    manualProtected: record.extensions.reconciliation.manualProtected === true,
                    fieldLocks: isPlainObject(record.extensions.reconciliation.fieldLocks) ? deepClone(record.extensions.reconciliation.fieldLocks) : {},
                } : null,
            });
        }
    }
    return {
        evidence: { byRecord: evidenceByRecord, refs: uniqueStrings(evidenceRefs) },
        identity,
        knowledge: { claims: knowledgeClaims, boundaries: knowledgeBoundaries },
        temporal: { records: temporalRecords },
        revisions: { ledger: revisionLedger },
        protection: { records: protectionRecords },
    };
}

export function computeNifChecksum(nif) {
    const payload = {
        formatVersion: NIF_FORMAT_VERSION,
        schemaVersion: nif?.schemaVersion ?? nif?.document?.schemaVersion ?? 1,
        document: nif?.document || null,
        checkpoints: Array.isArray(nif?.checkpoints) ? nif.checkpoints : [],
        settings: isPlainObject(nif?.settings) ? nif.settings : {},
        lorebook: isPlainObject(nif?.lorebook) ? nif.lorebook : {},
        v1: isPlainObject(nif?.v1) ? nif.v1 : {},
    };
    return hashString(stableStringify(payload));
}

function computeSectionChecksums(nif) {
    return {
        document: hashString(stableStringify(nif.document || null)),
        checkpoints: hashString(stableStringify(Array.isArray(nif.checkpoints) ? nif.checkpoints : [])),
        settings: hashString(stableStringify(isPlainObject(nif.settings) ? nif.settings : {})),
        lorebook: hashString(stableStringify(isPlainObject(nif.lorebook) ? nif.lorebook : {})),
        v1: hashString(stableStringify(isPlainObject(nif.v1) ? nif.v1 : {})),
    };
}

export function normalizeNif(raw) {
    if (typeof raw === 'string') {
        try {
            raw = JSON.parse(raw);
        } catch (error) {
            throw new NexusError(`NIF JSON parse failed: ${error?.message || error}`, { code: ErrorCodes.VALIDATION_ERROR });
        }
    }
    if (!isPlainObject(raw)) throw new NexusError('NIF must be a plain object or JSON string', { code: ErrorCodes.VALIDATION_ERROR });
    const unknownFields = {};
    for (const [key, value] of Object.entries(raw)) {
        if (!KNOWN_TOP_LEVEL_KEYS.has(key)) unknownFields[key] = deepClone(value);
    }
    if (isPlainObject(raw.unknownFields)) {
        for (const [key, value] of Object.entries(raw.unknownFields)) {
            if (!KNOWN_TOP_LEVEL_KEYS.has(key)) unknownFields[key] = deepClone(value);
        }
    }
    const document = isPlainObject(raw.document)
        ? deepClone(raw.document)
        : (Array.isArray(raw.records)
            ? {
                schemaVersion: raw.schemaVersion ?? 1,
                records: deepClone(raw.records),
                metadata: isPlainObject(raw.metadata) ? deepClone(raw.metadata) : {},
                extensions: isPlainObject(raw.extensions) ? deepClone(raw.extensions) : {},
            }
            : null);
    const format = typeof raw.format === 'string' ? raw.format : (typeof raw.nifFormat === 'string' ? raw.nifFormat : null);
    const formatVersion = Number.isInteger(raw.formatVersion)
        ? raw.formatVersion
        : (Number.isInteger(raw.nifVersion) ? raw.nifVersion : (Number.isInteger(raw.version) ? raw.version : null));
    return {
        format,
        formatVersion,
        nifVersion: Number.isInteger(raw.nifVersion) ? raw.nifVersion : formatVersion,
        version: Number.isInteger(raw.version) ? raw.version : formatVersion,
        schemaVersion: Number.isInteger(raw.schemaVersion) ? raw.schemaVersion : (document?.schemaVersion ?? 1),
        exportedAt: typeof raw.exportedAt === 'string' ? raw.exportedAt : null,
        generator: isPlainObject(raw.generator) ? deepClone(raw.generator) : null,
        kind: typeof raw.kind === 'string' ? raw.kind : 'backup',
        source: isPlainObject(raw.source) ? deepClone(raw.source) : null,
        document,
        records: Array.isArray(raw.records) ? deepClone(raw.records) : (Array.isArray(document?.records) ? deepClone(document.records) : []),
        metadata: isPlainObject(raw.metadata) ? deepClone(raw.metadata) : (isPlainObject(document?.metadata) ? deepClone(document.metadata) : {}),
        extensions: isPlainObject(raw.extensions) ? deepClone(raw.extensions) : (isPlainObject(document?.extensions) ? deepClone(document.extensions) : {}),
        evidence: isPlainObject(raw.evidence) ? deepClone(raw.evidence) : null,
        identity: isPlainObject(raw.identity) ? deepClone(raw.identity) : null,
        knowledge: isPlainObject(raw.knowledge) ? deepClone(raw.knowledge) : null,
        temporal: isPlainObject(raw.temporal) ? deepClone(raw.temporal) : null,
        revisions: isPlainObject(raw.revisions) ? deepClone(raw.revisions) : null,
        protection: isPlainObject(raw.protection) ? deepClone(raw.protection) : null,
        checkpoints: Array.isArray(raw.checkpoints) ? deepClone(raw.checkpoints) : [],
        settings: isPlainObject(raw.settings) ? deepClone(raw.settings) : {},
        lorebook: isPlainObject(raw.lorebook) ? deepClone(raw.lorebook) : {},
        v1: isPlainObject(raw.v1) ? deepClone(raw.v1) : {},
        integrity: isPlainObject(raw.integrity) ? deepClone(raw.integrity) : null,
        checksum: typeof raw.checksum === 'string' ? raw.checksum : null,
        unknownFields,
    };
}

export function exportNif(input = {}, options = {}) {
    const canonical = options.canonical || null;
    const now = Number.isFinite(options.now) ? options.now : Date.now();
    const sourceInput = isPlainObject(input) ? input : {};
    const rawDocument = isPlainObject(sourceInput.document)
        ? sourceInput.document
        : (Array.isArray(sourceInput.records) ? sourceInput : null);
    if (!rawDocument) throw new NexusError('NIF export requires a canonical document', { code: ErrorCodes.VALIDATION_ERROR });
    const document = normalizeDocumentInput(rawDocument, canonical);
    const validation = validateDocumentWith(canonical, document);
    if (!validation.ok) {
        throw new NexusError('Canonical document failed validation before NIF export', {
            code: ErrorCodes.VALIDATION_ERROR,
            details: { errors: validation.errors },
        });
    }
    const derived = deriveNifSections(document);
    const nif = {
        format: NIF_FORMAT,
        formatVersion: NIF_FORMAT_VERSION,
        nifVersion: NIF_VERSION,
        version: NIF_VERSION,
        schemaVersion: document.schemaVersion,
        exportedAt: isoNow(now),
        generator: { name: 'Nexus Memory v2', version: '2.0.0' },
        kind: typeof options.kind === 'string' ? options.kind : (typeof sourceInput.kind === 'string' ? sourceInput.kind : 'backup'),
        source: isPlainObject(sourceInput.source) ? deepClone(sourceInput.source) : { platform: 'sillytavern', extension: 'Nexus Memory' },
        document: deepClone(document),
        records: deepClone(document.records),
        metadata: deepClone(document.metadata),
        extensions: deepClone(document.extensions),
        ...derived,
        checkpoints: deepClone(Array.isArray(sourceInput.checkpoints) ? sourceInput.checkpoints : []),
        settings: deepClone(isPlainObject(sourceInput.settings) ? sourceInput.settings : {}),
        lorebook: deepClone(isPlainObject(sourceInput.lorebook) ? sourceInput.lorebook : {}),
        v1: deepClone(isPlainObject(sourceInput.v1) ? sourceInput.v1 : {}),
    };
    for (const [key, value] of Object.entries(sourceInput)) {
        if (!KNOWN_TOP_LEVEL_KEYS.has(key) && !Object.prototype.hasOwnProperty.call(nif, key)) {
            nif[key] = deepClone(value);
        }
    }
    if (isPlainObject(sourceInput.unknownFields)) {
        for (const [key, value] of Object.entries(sourceInput.unknownFields)) {
            if (!KNOWN_TOP_LEVEL_KEYS.has(key)) nif[key] = deepClone(value);
        }
    }
    const checksum = computeNifChecksum(nif);
    nif.integrity = {
        algorithm: 'fnv1a',
        checksum,
        recordCount: document.records.length,
        schemaVersion: document.schemaVersion,
        sectionChecksums: computeSectionChecksums(nif),
    };
    nif.checksum = checksum;
    return nif;
}

export function serializeNif(nif, { pretty = true } = {}) {
    return JSON.stringify(nif, null, pretty ? 2 : 0);
}

export function parseNif(input) {
    return normalizeNif(input);
}

export function validateNif(input, { canonical = null, requireIntegrity = true } = {}) {
    let nif;
    try {
        nif = normalizeNif(input);
    } catch (error) {
        return { ok: false, errors: [error?.message || String(error)], warnings: [], summary: null, normalized: null };
    }
    const errors = [];
    const warnings = [];
    if (!nif.format) errors.push('NIF format identifier is missing');
    else if (!NIF_ACCEPTED_FORMATS.includes(nif.format)) errors.push(`Unsupported NIF format "${nif.format}"`);
    if (!Number.isInteger(nif.formatVersion)) errors.push('NIF formatVersion is missing or invalid');
    else if (nif.formatVersion !== NIF_FORMAT_VERSION) errors.push(`Unsupported NIF formatVersion ${nif.formatVersion}; expected ${NIF_FORMAT_VERSION}`);
    if (nif.nifVersion !== undefined && nif.nifVersion !== null && nif.nifVersion !== NIF_VERSION) {
        errors.push(`Unsupported NIF version ${nif.nifVersion}; expected ${NIF_VERSION}`);
    }
    if (nif.version !== undefined && nif.version !== null && nif.version !== NIF_VERSION) {
        errors.push(`Unsupported NIF version ${nif.version}; expected ${NIF_VERSION}`);
    }
    if (!nif.document) {
        errors.push('NIF document is missing');
    } else {
        if (!Array.isArray(nif.document.records)) errors.push('NIF document.records must be an array');
        if (Array.isArray(nif.records) && Array.isArray(nif.document.records) && stableStringify(nif.records) !== stableStringify(nif.document.records)) {
            errors.push('NIF top-level records do not match document.records');
        }
        const doc = normalizeDocumentInput(nif.document, canonical);
        const validation = validateDocumentWith(canonical, doc);
        if (!validation.ok) errors.push(...validation.errors.map(error => `document: ${error}`));
        warnings.push(...(validation.warnings || []));
        const seen = new Set();
        for (const record of Array.isArray(nif.document.records) ? nif.document.records : []) {
            if (!isPlainObject(record)) continue;
            if (typeof record.id !== 'string' || !record.id) errors.push('document record is missing a stable id');
            else if (seen.has(record.id)) errors.push(`duplicate record id "${record.id}"`);
            else seen.add(record.id);
        }
    }
    if (!Array.isArray(nif.checkpoints)) errors.push('NIF checkpoints must be an array');
    else {
        nif.checkpoints.forEach((checkpoint, index) => {
            const result = validateCheckpoint(checkpoint);
            if (!result.ok) errors.push(...result.errors.map(error => `checkpoints[${index}]: ${error}`));
        });
    }
    if (!isPlainObject(nif.settings)) errors.push('NIF settings must be a plain object');
    if (!isPlainObject(nif.lorebook)) errors.push('NIF lorebook must be a plain object');
    if (!isPlainObject(nif.v1)) errors.push('NIF v1 must be a plain object');
    if (requireIntegrity) {
        if (!isPlainObject(nif.integrity)) errors.push('NIF integrity metadata is missing');
        else {
            if (nif.integrity.algorithm && nif.integrity.algorithm !== 'fnv1a') errors.push(`Unsupported NIF integrity algorithm "${nif.integrity.algorithm}"`);
            if (typeof nif.integrity.checksum !== 'string' || !nif.integrity.checksum) errors.push('NIF integrity checksum is missing');
        }
    }
    if (isPlainObject(nif.integrity) && typeof nif.integrity.checksum === 'string') {
        const expected = computeNifChecksum(nif);
        if (nif.integrity.checksum !== expected) errors.push('NIF integrity checksum mismatch');
        if (nif.checksum && nif.checksum !== nif.integrity.checksum) errors.push('NIF top-level checksum does not match integrity checksum');
        if (isPlainObject(nif.integrity.sectionChecksums)) {
            const actual = computeSectionChecksums(nif);
            for (const [section, checksum] of Object.entries(nif.integrity.sectionChecksums)) {
                if (actual[section] !== undefined && checksum !== actual[section]) errors.push(`NIF section checksum mismatch for "${section}"`);
            }
        }
    } else if (nif.checksum) {
        const expected = computeNifChecksum(nif);
        if (nif.checksum !== expected) errors.push('NIF checksum mismatch');
    }
    const derived = nif.document ? deriveNifSections(nif.document) : deriveNifSections({ records: [] });
    if (nif.document) {
        for (const section of ['evidence', 'identity', 'knowledge', 'temporal', 'revisions', 'protection']) {
            if (nif[section] && stableStringify(nif[section]) !== stableStringify(derived[section])) {
                warnings.push(`NIF derived section "${section}" does not match the canonical document`);
            }
        }
    }
    if (Object.keys(nif.unknownFields || {}).length) warnings.push(`NIF contains ${Object.keys(nif.unknownFields).length} unknown top-level field(s); they will be preserved`);
    const records = Array.isArray(nif.document?.records) ? nif.document.records : [];
    const summary = {
        format: nif.format,
        formatVersion: nif.formatVersion,
        schemaVersion: nif.schemaVersion,
        kind: nif.kind,
        recordCount: records.length,
        recordsByType: records.reduce((acc, record) => {
            const type = record?.type || 'unknown';
            acc[type] = (acc[type] || 0) + 1;
            return acc;
        }, {}),
        evidenceCount: Object.values(derived.evidence.byRecord).reduce((sum, list) => sum + list.length, 0),
        identityRedirectCount: Object.keys(derived.identity.redirects || {}).length,
        knowledgeClaimCount: derived.knowledge.claims.length,
        temporalRecordCount: derived.temporal.records.length,
        revisionCount: derived.revisions.ledger.length,
        protectedRecordCount: derived.protection.records.length,
        checkpointCount: Array.isArray(nif.checkpoints) ? nif.checkpoints.length : 0,
        settingsKeyCount: Object.keys(nif.settings || {}).length,
        lorebookKeyCount: Object.keys(nif.lorebook || {}).length,
        v1KeyCount: Object.keys(nif.v1 || {}).length,
        unknownFieldCount: Object.keys(nif.unknownFields || {}).length,
    };
    return { ok: errors.length === 0, errors, warnings, summary, normalized: nif };
}

function lorebookEntries(lorebook) {
    if (!isPlainObject(lorebook)) return [];
    if (Array.isArray(lorebook.entries)) return lorebook.entries.map((entry, index) => ({ key: entry?.id || entry?.uid || String(index), entry }));
    if (isPlainObject(lorebook.entries)) return Object.entries(lorebook.entries).map(([key, entry]) => ({ key, entry }));
    return [];
}

function mergeLorebook(existing, incoming, { mode = 'merge', conflictPolicy = 'preserve' } = {}) {
    if (mode === 'replace') return { lorebook: deepClone(incoming), conflicts: [] };
    const base = isPlainObject(existing) ? deepClone(existing) : {};
    const next = isPlainObject(incoming) ? deepClone(incoming) : {};
    const conflicts = [];
    if (Array.isArray(next.entries)) {
        const existingEntries = Array.isArray(base.entries) ? [...base.entries] : [];
        const byKey = new Map(existingEntries.map((entry, index) => [entry?.id || entry?.uid || String(index), index]));
        for (const entry of next.entries) {
            const key = entry?.id || entry?.uid;
            if (key !== undefined && byKey.has(key)) {
                const index = byKey.get(key);
                if (stableStringify(existingEntries[index]) === stableStringify(entry)) continue;
                if (conflictPolicy === 'incoming') existingEntries[index] = deepClone(entry);
                else if (conflictPolicy === 'error') throw new NexusError(`Lorebook entry conflict for "${key}"`, { code: ErrorCodes.VALIDATION_ERROR });
                else conflicts.push({ type: 'lorebook_conflict', entryId: key });
            } else {
                existingEntries.push(deepClone(entry));
                if (key !== undefined) byKey.set(key, existingEntries.length - 1);
            }
        }
        base.entries = existingEntries;
    } else if (isPlainObject(next.entries)) {
        const existingEntries = isPlainObject(base.entries) ? { ...base.entries } : {};
        for (const [key, entry] of Object.entries(next.entries)) {
            if (Object.prototype.hasOwnProperty.call(existingEntries, key)) {
                if (stableStringify(existingEntries[key]) === stableStringify(entry)) continue;
                if (conflictPolicy === 'incoming') existingEntries[key] = deepClone(entry);
                else if (conflictPolicy === 'error') throw new NexusError(`Lorebook entry conflict for "${key}"`, { code: ErrorCodes.VALIDATION_ERROR });
                else conflicts.push({ type: 'lorebook_conflict', entryId: key });
            } else {
                existingEntries[key] = deepClone(entry);
            }
        }
        base.entries = existingEntries;
    }
    for (const [key, value] of Object.entries(next)) {
        if (key === 'entries') continue;
        if (isPlainObject(value) && isPlainObject(base[key])) base[key] = deepMerge(base[key], value);
        else if (conflictPolicy === 'preserve' && Object.prototype.hasOwnProperty.call(base, key) && stableStringify(base[key]) !== stableStringify(value)) {
            conflicts.push({ type: 'lorebook_conflict', entryId: key });
        } else {
            base[key] = deepClone(value);
        }
    }
    return { lorebook: base, conflicts };
}

export function previewNifImport(input, options = {}) {
    const canonical = options.canonical || null;
    const validation = validateNif(input, { canonical, requireIntegrity: options.requireIntegrity !== false });
    if (!validation.ok) {
        return { ok: false, valid: false, errors: validation.errors, warnings: validation.warnings, conflicts: [], summary: validation.summary, importPlan: null };
    }
    const nif = validation.normalized;
    const existingDocument = options.existingDocument ? normalizeDocumentInput(options.existingDocument, canonical) : null;
    const existingSettings = isPlainObject(options.existingSettings) ? options.existingSettings : {};
    const existingCheckpoints = Array.isArray(options.existingCheckpoints) ? options.existingCheckpoints : [];
    const existingLorebook = isPlainObject(options.existingLorebook) ? options.existingLorebook : {};
    const conflicts = [];
    const existingRecords = new Map((existingDocument?.records || []).map(record => [record.id, record]));
    const incomingRecords = Array.isArray(nif.document?.records) ? nif.document.records : [];
    const newRecords = [];
    const duplicateRecords = [];
    const conflictingRecords = [];
    for (const record of incomingRecords) {
        const existing = existingRecords.get(record.id);
        if (!existing) {
            newRecords.push(record.id);
            continue;
        }
        if (stableStringify(existing) === stableStringify(record)) {
            duplicateRecords.push(record.id);
            continue;
        }
        conflictingRecords.push(record.id);
        conflicts.push({
            type: 'record_conflict',
            recordId: record.id,
            recordType: record.type,
            existingRevision: existing.revision?.number ?? 1,
            incomingRevision: record.revision?.number ?? 1,
            resolutionOptions: ['preserve', 'incoming', 'skip'],
        });
    }
    const existingEntitiesByName = new Map();
    for (const record of existingDocument?.records || []) {
        if (record?.type === 'entity' && record.name) existingEntitiesByName.set(String(record.name).toLowerCase(), record.id);
    }
    for (const record of incomingRecords) {
        if (record?.type !== 'entity' || !record.name) continue;
        const existingId = existingEntitiesByName.get(String(record.name).toLowerCase());
        if (existingId && existingId !== record.id) {
            conflicts.push({ type: 'identity_conflict', name: record.name, existingRecordId: existingId, incomingRecordId: record.id, resolutionOptions: ['preserve', 'incoming', 'skip'] });
        }
    }
    const settingsChanges = [];
    for (const [key, value] of Object.entries(nif.settings || {})) {
        if (Object.prototype.hasOwnProperty.call(existingSettings, key) && stableStringify(existingSettings[key]) !== stableStringify(value)) {
            settingsChanges.push(key);
            conflicts.push({ type: 'settings_conflict', key, resolutionOptions: ['preserve', 'incoming'] });
        }
    }
    const existingCheckpointMap = new Map(existingCheckpoints.map(checkpoint => [checkpoint?.id, checkpoint]));
    const newCheckpoints = [];
    const conflictingCheckpoints = [];
    for (const checkpoint of nif.checkpoints || []) {
        const existing = existingCheckpointMap.get(checkpoint?.id);
        if (!existing) newCheckpoints.push(checkpoint?.id);
        else if (stableStringify(existing) !== stableStringify(checkpoint)) {
            conflictingCheckpoints.push(checkpoint?.id);
            conflicts.push({ type: 'checkpoint_conflict', checkpointId: checkpoint?.id, resolutionOptions: ['preserve', 'incoming', 'skip'] });
        }
    }
    const existingLorebookEntries = new Map(lorebookEntries(existingLorebook).map(item => [item.key, item.entry]));
    const lorebookChanges = [];
    for (const item of lorebookEntries(nif.lorebook)) {
        if (existingLorebookEntries.has(item.key) && stableStringify(existingLorebookEntries.get(item.key)) !== stableStringify(item.entry)) {
            lorebookChanges.push(item.key);
            conflicts.push({ type: 'lorebook_conflict', entryId: item.key, resolutionOptions: ['preserve', 'incoming', 'skip'] });
        }
    }
    return {
        ok: true,
        valid: true,
        summary: validation.summary,
        conflicts,
        warnings: validation.warnings,
        errors: [],
        importPlan: {
            newRecords,
            duplicateRecords,
            conflictingRecords,
            newCheckpoints,
            conflictingCheckpoints,
            settingsChanges,
            lorebookChanges,
        },
    };
}

export function importNif(input, options = {}) {
    const canonical = options.canonical || null;
    const validation = validateNif(input, { canonical, requireIntegrity: options.requireIntegrity !== false });
    if (!validation.ok) {
        throw new NexusError('NIF validation failed', {
            code: ErrorCodes.VALIDATION_ERROR,
            details: { errors: validation.errors, warnings: validation.warnings },
        });
    }
    const nif = validation.normalized;
    const now = Number.isFinite(options.now) ? options.now : Date.now();
    const mode = options.mode === 'replace' ? 'replace' : 'merge';
    const conflictPolicy = ['preserve', 'incoming', 'skip', 'error'].includes(options.conflictPolicy) ? options.conflictPolicy : 'preserve';
    const existingDocument = options.existingDocument ? normalizeDocumentInput(options.existingDocument, canonical) : null;
    const baseDocument = mode === 'replace' || !existingDocument
        ? createEmptyDocument(canonical, now)
        : deepClone(existingDocument);
    const incomingDocument = normalizeDocumentInput(nif.document, canonical);
    const targetStoryId = String(options.targetStoryId || '').trim();
    if (targetStoryId) {
        incomingDocument.records = incomingDocument.records.map(record => {
            const scope = isPlainObject(record?.scope) ? record.scope : {};
            const kind = String(scope.kind || '').toLowerCase();
            const scopeMetadata = isPlainObject(scope.metadata) ? scope.metadata : {};
            const explicitlySharedGlobal = kind === 'global' && (scope.shared === true || scopeMetadata.shared === true);
            if (explicitlySharedGlobal) {
                return {
                    ...record,
                    scope: {
                        ...scope,
                        kind: 'global',
                        id: null,
                        label: scope.label || 'Global',
                        shared: true,
                        metadata: { ...scopeMetadata, owner: 'global', shared: true },
                    },
                };
            }
            // Imported chat/story records belong to the destination scenario. Records
            // with missing, custom, or malformed scope are also assigned safely rather
            // than becoming invisible in every story-scoped view.
            return {
                ...record,
                scope: {
                    ...scope,
                    kind: 'story',
                    id: targetStoryId,
                    label: targetStoryId,
                    shared: false,
                    metadata: { ...scopeMetadata, owner: targetStoryId, shared: false },
                },
            };
        });
        incomingDocument.metadata = { ...(isPlainObject(incomingDocument.metadata) ? incomingDocument.metadata : {}), chatId: targetStoryId };
    }
    const existingMap = new Map((baseDocument.records || []).map(record => [record.id, record]));
    const conflicts = [];
    let importedRecords = 0;
    let skippedRecords = 0;
    let replacedRecords = 0;
    let duplicateRecords = 0;
    if (mode === 'replace') {
        baseDocument.records = [];
        existingMap.clear();
    }
    for (const record of incomingDocument.records || []) {
        const existing = existingMap.get(record.id);
        if (!existing) {
            baseDocument.records.push(deepClone(record));
            existingMap.set(record.id, record);
            importedRecords++;
            continue;
        }
        if (targetStoryId && ['story', 'chat'].includes(String(existing.scope?.kind || '').toLowerCase())
            && String(existing.scope?.id || '') !== targetStoryId) {
            const existingComparable = { ...existing };
            const incomingComparable = { ...record };
            delete existingComparable.scope;
            delete incomingComparable.scope;
            if (stableStringify(existingComparable) === stableStringify(incomingComparable)) {
                const index = baseDocument.records.findIndex(item => item.id === record.id);
                baseDocument.records[index] = deepClone(record);
                existingMap.set(record.id, record);
                replacedRecords++;
                continue;
            }
        }
        if (stableStringify(existing) === stableStringify(record)) {
            duplicateRecords++;
            continue;
        }
        if (conflictPolicy === 'error') {
            throw new NexusError(`NIF record conflict for "${record.id}"`, { code: ErrorCodes.VALIDATION_ERROR, details: { recordId: record.id } });
        }
        if (conflictPolicy === 'incoming') {
            const index = baseDocument.records.findIndex(item => item.id === record.id);
            baseDocument.records[index] = deepClone(record);
            existingMap.set(record.id, record);
            replacedRecords++;
            conflicts.push({ type: 'record_conflict', recordId: record.id, resolution: 'incoming' });
        } else if (conflictPolicy === 'skip') {
            skippedRecords++;
            conflicts.push({ type: 'record_conflict', recordId: record.id, resolution: 'skip' });
        } else {
            skippedRecords++;
            conflicts.push({ type: 'record_conflict', recordId: record.id, resolution: 'preserve' });
        }
    }
    if (mode === 'replace') {
        baseDocument.metadata = deepClone(incomingDocument.metadata || {});
        baseDocument.extensions = deepClone(incomingDocument.extensions || {});
    } else {
        baseDocument.metadata = deepMerge(isPlainObject(baseDocument.metadata) ? baseDocument.metadata : {}, incomingDocument.metadata || {});
        baseDocument.extensions = deepMerge(isPlainObject(baseDocument.extensions) ? baseDocument.extensions : {}, incomingDocument.extensions || {});
    }
    // Scenario packages carry source-chat canonical extensions. In an ICA import,
    // ingestion history belongs to the destination chat and must never be imported
    // or overwritten by the package.
    if (options.preserveIngestionState === true) {
        const destinationIngestion = existingDocument?.extensions?.ingestion;
        if (isPlainObject(destinationIngestion)) {
            baseDocument.extensions = {
                ...(isPlainObject(baseDocument.extensions) ? baseDocument.extensions : {}),
                ingestion: deepClone(destinationIngestion),
            };
        } else if (isPlainObject(baseDocument.extensions)) {
            delete baseDocument.extensions.ingestion;
        }
    }
    if (Object.keys(nif.unknownFields || {}).length) {
        const existingNif = isPlainObject(baseDocument.extensions?.nif) ? baseDocument.extensions.nif : {};
        baseDocument.extensions = {
            ...(isPlainObject(baseDocument.extensions) ? baseDocument.extensions : {}),
            nif: {
                ...existingNif,
                unknownFields: deepClone(nif.unknownFields),
                importedAt: isoNow(now),
                source: deepClone(nif.source || null),
            },
        };
    }
    const normalizedDocument = normalizeDocumentInput(baseDocument, canonical);
    const docValidation = validateDocumentWith(canonical, normalizedDocument);
    if (!docValidation.ok) {
        throw new NexusError('Imported NIF document failed canonical validation', {
            code: ErrorCodes.VALIDATION_ERROR,
            details: { errors: docValidation.errors },
        });
    }
    const existingSettings = isPlainObject(options.existingSettings) ? options.existingSettings : {};
    let settings;
    if (mode === 'replace') settings = deepClone(nif.settings || {});
    else if (conflictPolicy === 'preserve') settings = deepMerge(nif.settings || {}, existingSettings);
    else settings = deepMerge(existingSettings, nif.settings || {});
    const existingCheckpoints = Array.isArray(options.existingCheckpoints) ? options.existingCheckpoints : [];
    const checkpointMap = new Map(existingCheckpoints.map(checkpoint => [checkpoint?.id, checkpoint]));
    const checkpoints = mode === 'replace' ? [] : existingCheckpoints.map(deepClone);
    for (const rawCheckpoint of nif.checkpoints || []) {
        const checkpoint = normalizeCheckpoint(rawCheckpoint);
        if (!checkpoint) continue;
        const existing = checkpointMap.get(checkpoint.id);
        if (!existing) {
            checkpoints.push(checkpoint);
            checkpointMap.set(checkpoint.id, checkpoint);
            continue;
        }
        if (stableStringify(existing) === stableStringify(checkpoint)) continue;
        if (conflictPolicy === 'error') throw new NexusError(`NIF checkpoint conflict for "${checkpoint.id}"`, { code: ErrorCodes.VALIDATION_ERROR });
        if (conflictPolicy === 'incoming') {
            const index = checkpoints.findIndex(item => item.id === checkpoint.id);
            checkpoints[index] = checkpoint;
            conflicts.push({ type: 'checkpoint_conflict', checkpointId: checkpoint.id, resolution: 'incoming' });
        } else {
            conflicts.push({ type: 'checkpoint_conflict', checkpointId: checkpoint.id, resolution: conflictPolicy === 'skip' ? 'skip' : 'preserve' });
        }
    }
    const lorebookResult = mergeLorebook(options.existingLorebook, nif.lorebook, { mode, conflictPolicy });
    conflicts.push(...lorebookResult.conflicts);
    const existingV1 = isPlainObject(options.existingV1) ? options.existingV1 : {};
    const v1 = mode === 'replace' ? deepClone(nif.v1 || {}) : deepMerge(existingV1, nif.v1 || {});
    return {
        document: normalizedDocument,
        settings,
        checkpoints,
        lorebook: lorebookResult.lorebook,
        v1,
        report: {
            mode,
            conflictPolicy,
            importedRecords,
            skippedRecords,
            replacedRecords,
            duplicateRecords,
            conflicts,
            warnings: validation.warnings,
            unknownFields: deepClone(nif.unknownFields || {}),
            summary: validation.summary,
        },
    };
}

export class NifCodec {
    constructor({ canonical = null, store = null, logger = createLogger({ name: 'nexus:nif', level: 'silent' }), clock = Date.now } = {}) {
        this.canonical = canonical;
        this.store = store;
        this.logger = logger;
        this.clock = clock;
    }

    export(input = {}, options = {}) {
        return exportNif(input, { ...options, canonical: this.canonical, now: options.now ?? this.clock() });
    }

    createBackup(input = {}, options = {}) {
        return this.export(input, { ...options, kind: options.kind || 'backup' });
    }

    serialize(nif, options = {}) {
        return serializeNif(nif, options);
    }

    parse(input) {
        return parseNif(input);
    }

    validate(input, options = {}) {
        return validateNif(input, { ...options, canonical: this.canonical });
    }

    previewImport(input, options = {}) {
        return previewNifImport(input, { ...options, canonical: this.canonical });
    }

    import(input, options = {}) {
        return importNif(input, { ...options, canonical: this.canonical, now: options.now ?? this.clock() });
    }

    computeChecksum(nif) {
        return computeNifChecksum(nif);
    }

    async exportFromStore(chatId, options = {}) {
        if (!this.store || typeof this.store.load !== 'function') {
            throw new NexusError('Canonical persistence is not available for NIF export', { code: ErrorCodes.NOT_INITIALIZED });
        }
        const now = Number.isFinite(options.now) ? options.now : this.clock();
        const document = await this.store.load(chatId, { now });
        if (!document) throw new NexusError(`No canonical document exists for chat "${chatId}"`, { code: ErrorCodes.STORAGE_ERROR });
        const v1 = isPlainObject(document.extensions?.v1) ? document.extensions.v1 : {};
        return this.export({
            document,
            settings: options.settings ?? v1.settings ?? {},
            checkpoints: options.checkpoints ?? v1.checkpoints ?? [],
            lorebook: options.lorebook ?? v1.lorebook ?? {},
            v1: options.v1 ?? v1,
            source: options.source,
            kind: options.kind || 'backup',
        }, { ...options, now });
    }

    async importToStore(chatId, input, options = {}) {
        if (!this.store || typeof this.store.load !== 'function' || typeof this.store.save !== 'function') {
            throw new NexusError('Canonical persistence is not available for NIF import', { code: ErrorCodes.NOT_INITIALIZED });
        }
        const now = Number.isFinite(options.now) ? options.now : this.clock();
        const existingDocument = await this.store.load(chatId, { now });
        const preview = this.previewImport(input, { ...options, existingDocument });
        if (!preview.ok) {
            throw new NexusError('NIF import preview failed', { code: ErrorCodes.VALIDATION_ERROR, details: { errors: preview.errors } });
        }
        if (options.conflictPolicy === 'error' && preview.conflicts.length) {
            throw new NexusError('NIF import has unresolved conflicts', { code: ErrorCodes.VALIDATION_ERROR, details: { conflicts: preview.conflicts } });
        }
        let backupSnapshotId = null;
        if (existingDocument && typeof this.store.createSnapshot === 'function') {
            try {
                const snapshot = await this.store.createSnapshot(chatId, existingDocument, { label: 'pre-nif-import', reason: 'nif-import', now });
                backupSnapshotId = snapshot?.id || null;
            } catch {
                backupSnapshotId = null;
            }
        }
        const result = this.import(input, { ...options, existingDocument, now });
        try {
            await this.store.save(chatId, result.document, { now, reason: 'nif-import' });
            const saved = await this.store.load(chatId, { now, useCache: false });
            const validation = validateDocumentWith(this.canonical, saved);
            if (!validation.ok) throw new NexusError('Saved NIF document failed verification', { code: ErrorCodes.STORAGE_ERROR, details: { errors: validation.errors } });
            return { ...result, saved: true, backupSnapshotId };
        } catch (error) {
            if (existingDocument) {
                try { await this.store.save(chatId, existingDocument, { now, reason: 'nif-import-rollback' }); } catch { /* best effort */ }
            } else if (typeof this.store.remove === 'function') {
                try { await this.store.remove(chatId); } catch { /* best effort */ }
            }
            throw error;
        }
    }

    dispose() {
        /* no persistent resources */
    }
}

export function createNifModule() {
    return defineModule({
        id: 'interchange.nif',
        layer: 'persistence',
        version: '2.0.0',
        description: 'Standalone versioned NIF interchange and backup format',
        dependencies: ['domain.canonical'],
        optionalDependencies: ['persistence.canonical'],
        provides: ['interchange.nif'],
        requires: ['domain.canonical'],
        init(ctx) {
            const codec = new NifCodec({
                canonical: ctx.getService('domain.canonical'),
                store: ctx.hasService('persistence.canonical') ? ctx.getService('persistence.canonical') : null,
                logger: ctx.logger,
                clock: ctx.clock,
            });
            ctx.provide('interchange.nif', codec);
        },
        dispose(ctx) {
            if (ctx.hasService('interchange.nif')) ctx.getService('interchange.nif').dispose();
        },
    });
}
