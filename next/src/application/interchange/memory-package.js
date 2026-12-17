import {
    createMemoryDocument,
    createMemoryRecord,
    validateMemoryDocument,
} from '../../domain/memory-document.js';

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
    const conflicts = [];
    for (const record of incoming) {
        const existingIndex = byId.get(record.id);
        if (existingIndex === undefined) {
            next.records.push(record);
            byId.set(record.id, next.records.length - 1);
            added.push(record.id);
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
        warnings,
        assets: payload.assets.map(asset => ({
            ...asset,
            data: Uint8Array.from(asset.data || []),
        })),
    };
}

export const memoryPackageInternals = Object.freeze({ checksum, stripRuntimeState, validatePackage });
