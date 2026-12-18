import {
    createMemoryDocument,
    createMemoryRecord,
    validateMemoryDocument,
} from '../../domain/memory-document.js';
import { RecordReconciler } from '../reconciliation/record-reconciler.js';

const PACKAGE_FORMAT = 'nexus-memory-package';
const PACKAGE_VERSION = 1;
const FORBIDDEN_KEYS = new Set([
    'chat', 'messages', 'transcript', 'chatId', 'scopeId', 'ingestion',
    'ingestionState', 'processedMessages', 'processedHashes', 'jobs',
    'queue', 'credentials', 'apiKey', 'apiKeys', 'tokens',
]);

function clone(value) {
    return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
}


// NIF v1 checksum implementation owned by Greenfield Next. Keep this wire-compatible
// with the documented NIF v1 FNV-1a payload without importing legacy runtime code.
function stableNifStringify(value) {
    if (value === undefined || value === null) return 'null';
    if (typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(stableNifStringify).join(',') + ']';
    const keys = Object.keys(value).filter(key => value[key] !== undefined).sort();
    return '{' + keys.map(key => JSON.stringify(key) + ':' + stableNifStringify(value[key])).join(',') + '}';
}

function nifSectionHash(value) {
    let hash = 0x811c9dc5;
    const text = stableNifStringify(value);
    for (let index = 0; index < text.length; index += 1) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(36);
}

function nifObjectOrEmpty(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function computeNextNifSectionChecksums(nif) {
    return {
        document: nifSectionHash(nif?.document || null),
        checkpoints: nifSectionHash(Array.isArray(nif?.checkpoints) ? nif.checkpoints : []),
        settings: nifSectionHash(nifObjectOrEmpty(nif?.settings)),
        lorebook: nifSectionHash(nifObjectOrEmpty(nif?.lorebook)),
        v1: nifSectionHash(nifObjectOrEmpty(nif?.v1)),
    };
}

function computeNextNifChecksum(nif) {
    const payload = {
        formatVersion: 1,
        schemaVersion: nif?.schemaVersion ?? nif?.document?.schemaVersion ?? 1,
        document: nif?.document || null,
        checkpoints: Array.isArray(nif?.checkpoints) ? nif.checkpoints : [],
        settings: nifObjectOrEmpty(nif?.settings),
        lorebook: nifObjectOrEmpty(nif?.lorebook),
        v1: nifObjectOrEmpty(nif?.v1),
    };
    return nifSectionHash(payload);
}

function checksum(value) {
    const text = JSON.stringify(value);
    let hash = 2166136261;
    for (let index = 0; index < text.length; index += 1) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
}

function stripRuntimeState(value, warnings, path = '') {
    if (Array.isArray(value)) return value.map((item, index) => stripRuntimeState(item, warnings, path + '[' + index + ']'));
    if (!value || typeof value !== 'object') return value;
    const output = {};
    for (const [key, child] of Object.entries(value)) {
        if (FORBIDDEN_KEYS.has(key)) {
            warnings.push('Excluded runtime or transcript field: ' + (path ? path + '.' : '') + key);
            continue;
        }
        output[key] = stripRuntimeState(child, warnings, path ? path + '.' + key : key);
    }
    return output;
}

function portableRecord(record) {
    const result = clone(record);
    delete result.scope;
    return result;
}

function validatePackage(pkg) {
    if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)
        || pkg.format !== PACKAGE_FORMAT || pkg.version !== PACKAGE_VERSION
        || !pkg.payload || typeof pkg.payload !== 'object' || Array.isArray(pkg.payload)) {
        throw new TypeError('Unsupported or malformed Nexus Memory package');
    }
    const { checksum: supplied, warnings: packageWarnings, ...unsigned } = pkg;
    if (typeof supplied !== 'string' || checksum(unsigned) !== supplied) {
        const error = new Error('Nexus Memory package checksum validation failed');
        error.code = 'PACKAGE_CHECKSUM_FAILURE';
        throw error;
    }
    const payload = pkg.payload;
    if (!Array.isArray(payload.records) || !Array.isArray(payload.assets)) {
        throw new TypeError('Package records and assets must be arrays');
    }
    if (payload.records.length > 100000 || payload.assets.length > 10000) {
        throw new RangeError('Package exceeds supported item limits');
    }
    return payload;
}

export function createMemoryPackage(document, {
    assets = [],
    includeAssets = false,
    maxAssetBytes = 12 * 1024 * 1024,
    sourceLabel = '',
    includeCategories = null,
} = {}) {
    validateMemoryDocument(document);
    const warnings = [];
    const allowedCategories = Array.isArray(includeCategories) ? new Set(includeCategories) : null;
    const records = document.records
        .filter(record => !allowedCategories || allowedCategories.has(record.type))
        .map(portableRecord);
    const portableAssets = includeAssets
        ? (Array.isArray(assets) ? assets : []).filter(asset => asset && asset.kind === 'avatar'
            && asset.data instanceof Uint8Array && asset.data.byteLength <= Math.max(1024, Number(maxAssetBytes) || 12 * 1024 * 1024))
            .map(asset => ({
                assetId: String(asset.assetId),
                kind: 'avatar',
                assetType: String(asset.assetType || 'character_avatar'),
                characterId: String(asset.characterId || ''),
                characterName: String(asset.characterName || ''),
                variant: String(asset.variant || 'default'),
                mimeType: String(asset.mimeType || 'image/png'),
                data: Array.from(asset.data),
                filename: String(asset.filename || ''),
            }))
        : [];
    const payload = stripRuntimeState({
        schemaVersion: 1,
        sourceLabel: String(sourceLabel).slice(0, 120),
        exportedAt: Date.now(),
        records,
        assets: portableAssets,
    }, warnings);
    const unsigned = { format: PACKAGE_FORMAT, version: PACKAGE_VERSION, payload };
    return { ...unsigned, checksum: checksum(unsigned), warnings };
}


export function createMemoryPackageFromScenarioNif(nif, {
    sourceLabel = 'Scenario Importer v2',
} = {}) {
    const documentRecords = Array.isArray(nif?.document?.records) && nif.document.records.length
        ? nif.document.records
        : (Array.isArray(nif?.records) ? nif.records : null);
    if (!nif || typeof nif !== 'object' || Array.isArray(nif)
        || nif.format !== 'nexus-interchange' || nif.formatVersion !== 1
        || !nif.document || !documentRecords) {
        throw new TypeError('Unsupported Scenario Importer NIF format');
    }
    const integrity = nif.integrity;
    const sectionChecksums = integrity?.sectionChecksums;
    const expectedSections = computeNextNifSectionChecksums(nif);
    const suppliedSectionNames = sectionChecksums && typeof sectionChecksums === 'object' && !Array.isArray(sectionChecksums)
        ? Object.keys(sectionChecksums) : [];
    const sectionChecksumsInvalid = sectionChecksums !== undefined
        && (!suppliedSectionNames.length || suppliedSectionNames.some(name =>
            !Object.prototype.hasOwnProperty.call(expectedSections, name)
            || sectionChecksums[name] !== expectedSections[name]));
    if (!integrity || integrity.algorithm !== 'fnv1a' || typeof integrity.checksum !== 'string'
        || computeNextNifChecksum(nif) !== integrity.checksum
        || (nif.checksum && nif.checksum !== integrity.checksum)
        || sectionChecksumsInvalid
        || (Number.isInteger(integrity.recordCount) && integrity.recordCount !== documentRecords.length)) {
        const error = new Error('Scenario Importer NIF integrity checksum validation failed');
        error.code = 'NIF_CHECKSUM_FAILURE';
        throw error;
    }
    if (documentRecords.length > 100000) throw new RangeError('NIF contains too many memory records');
    const sourceScope = nif.document.metadata?.scenarioName || nif.source?.scenarioName || sourceLabel;
    const temporary = createMemoryDocument({ kind: 'story', id: 'scenario-import-staging' });
    const warnings = [];
    for (const raw of documentRecords) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)
            || typeof raw.id !== 'string' || !raw.id.trim()
            || typeof raw.type !== 'string') {
            warnings.push('Skipped a malformed NIF record');
            continue;
        }
        try {
            const title = String(raw.title || raw.name || raw.metadata?.sourceEntryName || raw.id).slice(0, 500);
            const content = raw.content !== undefined ? raw.content
                : (raw.description ?? raw.statement ?? raw.value ?? raw.claim ?? '');
            const originalEvidence = Array.isArray(raw.sourceEvidence) ? raw.sourceEvidence : [];
            const sourceEvidence = originalEvidence.map(item => ({
                kind: ['direct_statement','observed_event','inference','speculation','rumour','user_confirmed_canon'].includes(item?.kind)
                    ? item.kind : 'direct_statement',
                excerpt: String(item?.excerpt || ''),
                custom: true,
                metadata: { sourceKind: String(item?.kind || 'unknown'), ...(item?.metadata || {}) },
            }));
            if (!sourceEvidence.length && String(content).trim()) {
                sourceEvidence.push({ kind: 'direct_statement', excerpt: String(content).slice(0, 2000), metadata: { source: 'Scenario Importer NIF' } });
            }
            const status = raw.lifecycle?.status || raw.lifecycle;
            const lifecycle = ['active','superseded','disproved','expired','archived','quarantined'].includes(status) ? status : 'active';
            const createdAt = Date.parse(raw.revision?.createdAt || raw.createdAt || '') || Date.now();
            const updatedAt = Date.parse(raw.revision?.updatedAt || raw.updatedAt || '') || createdAt;
            const knownBy = Array.isArray(raw.knowledge?.knownBy) ? raw.knowledge.knownBy
                : (Array.isArray(raw.knownBy) ? raw.knownBy : []);
            const notKnownBy = Array.isArray(raw.knowledge?.notKnownBy) ? raw.knowledge.notKnownBy
                : (Array.isArray(raw.notKnownBy) ? raw.notKnownBy : []);
            const visibility = raw.knowledge?.visibility === 'public' ? 'public'
                : (knownBy.length ? 'character-specific' : 'unknown');
            const record = createMemoryRecord({
                id: raw.id,
                type: raw.type,
                title,
                content,
                sourceEvidence,
                confidence: raw.confidence ?? 1,
                temporalValidity: raw.temporalValidity || {},
                lifecycle,
                knowledge: { visibility, knownBy, notKnownBy, evidenceIds: raw.knowledge?.evidenceIds || [] },
                protection: {
                    pinned: raw.protection?.pinned === true || raw.protection?.locked === true,
                    manual: raw.protection?.manual === true,
                    lockedFields: Array.isArray(raw.protection?.lockedFields) ? raw.protection.lockedFields : [],
                },
                revision: Number(raw.revision?.number || raw.revision) || 1,
                createdAt,
                updatedAt,
                metadata: {
                    ...(raw.metadata || {}),
                    aliases: [...new Set([
                        ...(Array.isArray(raw.metadata?.aliases) ? raw.metadata.aliases : []),
                        ...(Array.isArray(raw.aliases) ? raw.aliases : []),
                    ].map(value => String(value ?? '').trim()).filter(Boolean))],
                    importedFrom: 'Scenario Importer v2',
                    sourceScope,
                },
                extensions: {
                    ...(raw.extensions || {}),
                    scenarioImporter: { ...(raw.extensions?.scenarioImporter || {}), originalNifRecord: clone(raw) },
                },
            }, temporary.scope);
            temporary.records.push(record);
        } catch (error) {
            warnings.push('Skipped NIF record ' + String(raw.id) + ': ' + String(error?.message || error));
        }
    }
    if (!temporary.records.length && documentRecords.length) {
        throw new TypeError('Scenario Importer NIF contained no records compatible with Nexus Memory');
    }
    temporary.metadata = {
        scenarioImporter: {
            scenarioName: String(nif.source?.scenarioName || nif.document.metadata?.scenarioName || sourceLabel),
            source: clone(nif.source || {}),
            metadata: clone(nif.document.metadata || {}),
            extensions: clone(nif.document.extensions || {}),
            lorebook: clone(nif.lorebook || { entries: {} }),
            settings: clone(nif.settings || {}),
            checkpoints: clone(nif.checkpoints || []),
            v1: clone(nif.v1 || {}),
            unknownFields: {
                ...clone(nif.unknownFields || {}),
                ...Object.fromEntries(Object.entries(nif).filter(([key]) => !['format','formatVersion','nifVersion','version','schemaVersion','exportedAt','generator','kind','source','document','records','metadata','extensions','evidence','identity','knowledge','temporal','revisions','protection','checkpoints','settings','lorebook','v1','integrity','checksum','unknownFields'].includes(key)).map(([key, value]) => [key, clone(value)])),
            },
            generator: clone(nif.generator || {}),
            kind: String(nif.kind || 'backup'),
            importedAt: Date.now(),
        },
    };
    const pkg = createMemoryPackage(temporary, { sourceLabel });
    pkg.payload.scenarioImporter = clone(temporary.metadata.scenarioImporter);
    pkg.warnings = [...pkg.warnings, ...warnings];
    const { checksum: ignored, warnings: ignoredWarnings, ...unsigned } = pkg;
    pkg.checksum = checksum(unsigned);
    return pkg;
}



/** Export a Next memory document as a checksum-compatible Scenario Importer NIF v1 file. */
export function exportScenarioNif(document, {
    source = null, settings = null, checkpoints = null, lorebook = null, v1 = null,
    kind = null, now = Date.now(),
} = {}) {
    validateMemoryDocument(document);
    const imported = document.metadata?.scenarioImporter || document.extensions?.v1Migration || {};
    const exportedDocument = clone(document);
    exportedDocument.records = document.records.map(record => {
        const original = record.extensions?.scenarioImporter?.originalNifRecord;
        if (original && typeof original === 'object' && !Array.isArray(original)) return clone(original);
        const portable = clone(record);
        delete portable.scope;
        return portable;
    });
    const nif = {
        format: 'nexus-interchange', formatVersion: 1, nifVersion: 1, version: 1,
        schemaVersion: exportedDocument.schemaVersion || 1,
        exportedAt: new Date(Number.isFinite(now) ? now : Date.now()).toISOString(),
        generator: { name: 'Nexus Memory Next', version: '3.0.0-dev' },
        kind: String(kind || imported.kind || 'backup'),
        source: clone(source || imported.source || { platform: 'sillytavern', extension: 'Nexus Memory' }),
        document: exportedDocument,
        records: clone(exportedDocument.records),
        metadata: clone(exportedDocument.metadata || {}),
        extensions: clone(exportedDocument.extensions || {}),
        checkpoints: clone(checkpoints ?? imported.checkpoints ?? []),
        settings: clone(settings ?? imported.settings ?? {}),
        lorebook: clone(lorebook ?? imported.lorebook ?? { entries: {} }),
        v1: clone(v1 ?? imported.v1 ?? imported.raw ?? {}),
    };
    for (const [key, value] of Object.entries(imported.unknownFields || {})) {
        if (!Object.prototype.hasOwnProperty.call(nif, key)) nif[key] = clone(value);
    }
    const checksumValue = computeNextNifChecksum(nif);
    nif.integrity = {
        algorithm: 'fnv1a',
        checksum: checksumValue,
        recordCount: nif.document.records.length,
        schemaVersion: nif.document.schemaVersion,
        sectionChecksums: computeNextNifSectionChecksums(nif),
    };
    nif.checksum = checksumValue;
    return nif;
}

export function previewMemoryPackage(pkg, destinationDocument, {
    mode = 'merge',
} = {}) {
    const payload = validatePackage(pkg);
    if (!['merge', 'replace'].includes(mode)) throw new TypeError('Import mode must be merge or replace');
    validateMemoryDocument(destinationDocument);
    const destinationIds = new Set(destinationDocument.records.map(record => record.id));
    const conflicts = payload.records.filter(record => destinationIds.has(String(record.id))).map(record => ({
        id: String(record.id),
        title: String(record.title || ''),
        type: String(record.type || ''),
    }));
    return {
        mode,
        sourceRecords: payload.records.length,
        destinationRecords: destinationDocument.records.length,
        assets: payload.assets.length,
        newRecords: payload.records.filter(record => !destinationIds.has(String(record.id))).length,
        idConflicts: conflicts,
        warnings: conflicts.length ? ['Records with matching IDs will be reconciled rather than blindly overwritten.'] : [],
    };
}

export function importMemoryPackage(pkg, destinationDocument, {
    mode = 'merge',
    registry = undefined,
    now = () => Date.now(),
} = {}) {
    const payload = validatePackage(pkg);
    const preview = previewMemoryPackage(pkg, destinationDocument, { mode });
    const next = mode === 'replace'
        ? createMemoryDocument(destinationDocument.scope, { now })
        : clone(destinationDocument);
    const incoming = [];
    const warnings = [];
    for (const raw of payload.records) {
        try {
            incoming.push(createMemoryRecord({
                ...raw,
                scope: next.scope,
            }, next.scope, { registry, now }));
        } catch (error) {
            warnings.push('Quarantined invalid record ' + String(raw?.id || '(unknown)') + ': ' + String(error?.message || error));
        }
    }
    const byId = new Map(next.records.map((record, index) => [record.id, index]));
    const added = [];
    const entityCandidates = [];
    const conflicts = [];
    for (const record of incoming) {
        const existingIndex = byId.get(record.id);
        if (existingIndex === undefined) {
            if (record.type === 'entity') {
                entityCandidates.push(record);
            } else {
                next.records.push(record);
                byId.set(record.id, next.records.length - 1);
                added.push(record.id);
            }
        } else {
            const existing = next.records[existingIndex];
            const same = existing.type === record.type && existing.title === record.title
                && JSON.stringify(existing.content) === JSON.stringify(record.content);
            if (same) {
                const evidence = new Map((existing.sourceEvidence || []).map(item => [JSON.stringify(item), item]));
                for (const item of record.sourceEvidence || []) evidence.set(JSON.stringify(item), item);
                existing.sourceEvidence = [...evidence.values()];
                existing.confidence = Math.max(existing.confidence, record.confidence);
                existing.updatedAt = now();
                existing.revision += 1;
            } else {
                conflicts.push({ id: record.id, existing, incoming: record });
                warnings.push('ID collision requires manual reconciliation: ' + record.id);
            }
        }
    }
    let entityReconciliation = { created: 0, merged: 0, conflicts: 0 };
    if (entityCandidates.length) {
        const reconciled = new RecordReconciler({ now }).reconcile(next, entityCandidates);
        next.records = reconciled.document.records;
        next.metadata = { ...next.metadata, ...reconciled.document.metadata };
        entityReconciliation = reconciled.stats;
        const createdIds = new Set(reconciled.document.records.filter(record => record.type === 'entity').map(record => record.id));
        for (const candidate of entityCandidates) if (createdIds.has(candidate.id)) added.push(candidate.id);
        warnings.push(...(reconciled.conflicts.length
            ? [reconciled.conflicts.length + ' ambiguous entity identity match(es) require review.'] : []));
    }
    next.revision = Math.max(1, Number(destinationDocument.revision) + 1);
    next.updatedAt = now();
    const persistedConflicts = conflicts.map(conflict => ({
        id: 'import-conflict:' + conflict.id,
        reason: 'import-id-collision',
        existingRecordId: conflict.id,
        incomingRecordId: conflict.id,
        existingValue: clone(conflict.existing.content),
        incomingValue: clone(conflict.incoming.content),
        createdAt: now(),
        status: 'pending-review',
    }));
    const existingConflictIds = new Set((next.metadata.conflicts || []).map(item => item.id));
    if (payload.scenarioImporter && typeof payload.scenarioImporter === 'object') {
        next.metadata = {
            ...next.metadata,
            scenarioImporter: clone(payload.scenarioImporter),
        };
    }
    if (payload.v1Migration && typeof payload.v1Migration === 'object') {
        next.extensions = { ...next.extensions, v1Migration: clone(payload.v1Migration) };
        next.metadata = { ...next.metadata, v1Migration: {
            sourceFormat: payload.v1Migration.sourceFormat || 'v1-legacy-backup',
            mappedEntryCount: Array.isArray(payload.v1Migration.mapping) ? payload.v1Migration.mapping.filter(item => item.recordId).length : 0,
        } };
    }
    next.metadata = {
        ...next.metadata,
        conflicts: [
            ...(Array.isArray(next.metadata.conflicts) ? next.metadata.conflicts : []),
            ...persistedConflicts.filter(item => !existingConflictIds.has(item.id)),
        ],
        lastImport: { mode, importedAt: now(), added: added.length, conflicts: conflicts.length },
    };
    validateMemoryDocument(next, registry);
    return {
        document: next,
        preview,
        added,
        conflicts,
        entityReconciliation,
        warnings,
        assets: payload.assets.map(asset => ({
            ...asset,
            data: Uint8Array.from(asset.data || []),
        })),
    };
}

export const memoryPackageInternals = Object.freeze({ checksum, stripRuntimeState, validatePackage });
