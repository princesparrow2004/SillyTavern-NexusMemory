import { ErrorCodes, NexusError } from '../core/errors.js';
import { defineModule } from '../core/module.js';
import { createLogger } from '../core/logger.js';
import { assertNonEmptyString, deepClone, isPlainObject } from '../core/validation.js';
import { assertStorageAdapter, MemoryStorageAdapter } from './storage.js';

function hashString(input) {
    let hash = 0x811c9dc5;
    const text = String(input);
    for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(36);
}

function isoNow(now) {
    const value = Number.isFinite(now) ? now : Date.now();
    return new Date(value).toISOString();
}

const PORTABLE_EXTENSION_KEYS = new Set(['identity', 'v1', 'unsupportedRecords', 'migration']);

function scopeKey(record) {
    const scope = isPlainObject(record?.scope) ? record.scope : {};
    const kind = typeof scope.kind === 'string' ? scope.kind.toLowerCase() : '';
    const id = scope.id !== undefined && scope.id !== null ? String(scope.id).trim() : '';
    const metadata = isPlainObject(scope.metadata) ? scope.metadata : {};
    if ((kind === 'story' || kind === 'chat') && id) return id;
    if (kind === 'global' && (scope.shared === true || metadata.shared === true)) return 'global';
    return 'invalid';
}

function addToIndex(map, key, recordId) {
    if (!key) return;
    const list = map[key] || [];
    if (!list.includes(recordId)) list.push(recordId);
    map[key] = list;
}

function buildRecordIndex(chatId, doc, now) {
    const index = {
        chatId,
        updatedAt: isoNow(now),
        recordCount: doc.records.length,
        byType: {},
        byStory: {},
        byLifecycle: {},
        byEntityName: {},
        byCharacter: {},
        revisions: {},
    };
    for (const record of doc.records) {
        addToIndex(index.byType, record.type, record.id);
        addToIndex(index.byStory, scopeKey(record), record.id);
        addToIndex(index.byLifecycle, record.lifecycle?.status || 'active', record.id);
        index.revisions[record.id] = record.revision?.number ?? 1;
        if (record.type === 'entity' && record.name) {
            addToIndex(index.byEntityName, String(record.name).toLowerCase(), record.id);
        }
        const characters = new Set();
        if (record.holderId) characters.add(record.holderId);
        if (record.subjectId && record.type === 'knowledge_claim') characters.add(record.subjectId);
        if (Array.isArray(record.participants)) for (const id of record.participants) if (typeof id === 'string') characters.add(id);
        const states = record.extensions?.wkw?.characterStates;
        if (isPlainObject(states)) {
            for (const [key, state] of Object.entries(states)) {
                if (key) characters.add(key);
                if (state?.characterId) characters.add(state.characterId);
            }
        }
        const sceneParticipants = record.extensions?.scene?.participants;
        if (isPlainObject(sceneParticipants)) {
            for (const [key, participant] of Object.entries(sceneParticipants)) {
                if (key) characters.add(key);
                if (participant?.characterId) characters.add(participant.characterId);
            }
        }
        for (const character of characters) addToIndex(index.byCharacter, character, record.id);
    }
    return index;
}

export class CanonicalDocumentStore {
    constructor({
        adapter = new MemoryStorageAdapter(),
        indexedDB = null,
        namespace = 'nexusMemoryV2',
        canonical = null,
        logger = createLogger({ name: 'nexus:canonical-store', level: 'silent' }),
        clock = Date.now,
        maxSnapshots = 5,
        autoSnapshotEvery = 5,
    } = {}) {
        this.adapter = assertStorageAdapter(adapter, 'canonical document adapter');
        this.indexedDB = indexedDB;
        this.namespace = namespace;
        this.canonical = canonical;
        this.logger = logger;
        this.clock = clock;
        this.maxSnapshots = Math.max(1, Number.isInteger(maxSnapshots) ? maxSnapshots : 5);
        this.autoSnapshotEvery = Math.max(0, Number.isInteger(autoSnapshotEvery) ? autoSnapshotEvery : 5);
        this._cache = new Map();
        this._saveCounts = new Map();
        this._activeChatId = null;
    }

    get hybrid() {
        return Boolean(this.indexedDB);
    }

    _key(chatId) {
        assertNonEmptyString(chatId, 'chatId');
        return `${this.namespace}:canonical:${chatId}`;
    }

    _backupKey(chatId) {
        return `${this._key(chatId)}:backup`;
    }

    _requireCanonical() {
        if (!this.canonical) throw new NexusError('Canonical model service is required for document persistence', { code: ErrorCodes.NOT_INITIALIZED });
        return this.canonical;
    }

    _validateDocument(doc, now) {
        const canonical = this._requireCanonical();
        const normalized = canonical.normalizeCanonicalDocument(doc, { now });
        const validation = canonical.validateCanonicalDocument(normalized);
        if (!validation.ok) {
            throw new NexusError('Canonical document failed validation before persistence', {
                code: ErrorCodes.VALIDATION_ERROR,
                details: { errors: validation.errors },
            });
        }
        return normalized;
    }

    _envelope(doc, now) {
        const normalized = this._validateDocument(doc, now);
        return {
            format: 'nexus-canonical',
            version: 1,
            savedAt: isoNow(now),
            checksum: hashString(JSON.stringify(normalized)),
            document: normalized,
        };
    }

    _decode(raw, now) {
        if (raw === null || raw === undefined) return { ok: true, doc: null, envelope: null };
        const canonical = this._requireCanonical();
        let document = raw;
        let envelope = null;
        if (isPlainObject(raw) && raw.format === 'nexus-canonical') {
            envelope = raw;
            if (raw.version !== 1) return { ok: false, error: `Unsupported canonical storage version ${raw.version}` };
            if (!isPlainObject(raw.document)) return { ok: false, error: 'Canonical storage envelope is missing document' };
            const checksum = hashString(JSON.stringify(raw.document));
            if (raw.checksum && raw.checksum !== checksum) return { ok: false, error: 'Canonical storage checksum mismatch' };
            document = raw.document;
        }
        try {
            const normalized = canonical.normalizeCanonicalDocument(document, { now });
            const validation = canonical.validateCanonicalDocument(normalized);
            if (!validation.ok) return { ok: false, error: 'Canonical document failed validation', errors: validation.errors };
            return { ok: true, doc: normalized, envelope };
        } catch (error) {
            return { ok: false, error: error?.message || String(error) };
        }
    }

    _buildPortableBundle(doc, now) {
        const normalized = this._validateDocument(doc, now);
        const portableExtensions = {};
        const largeExtensions = {};
        for (const [key, value] of Object.entries(isPlainObject(normalized.extensions) ? normalized.extensions : {})) {
            if (PORTABLE_EXTENSION_KEYS.has(key)) portableExtensions[key] = deepClone(value);
            else largeExtensions[key] = deepClone(value);
        }
        const revisionLedger = normalized.records.map(record => ({
            id: record.id,
            type: record.type,
            revision: record.revision?.number ?? 1,
            lifecycle: record.lifecycle?.status || 'active',
            updatedAt: record.revision?.updatedAt ?? null,
        }));
        const evidenceRefs = {};
        for (const record of normalized.records) {
            const refs = (Array.isArray(record.sourceEvidence) ? record.sourceEvidence : [])
                .map(item => item?.ref || (item?.messageId ? `message:${item.messageId}` : null))
                .filter(Boolean);
            if (refs.length) evidenceRefs[record.id] = refs;
        }
        const redirects = isPlainObject(portableExtensions.identity?.redirects) ? deepClone(portableExtensions.identity.redirects) : {};
        const migration = portableExtensions.v1 || normalized.metadata?.migration || null;
        const integrity = {
            algorithm: 'fnv1a',
            checksum: hashString(JSON.stringify({ records: normalized.records, metadata: normalized.metadata, extensions: portableExtensions })),
            recordCount: normalized.records.length,
            schemaVersion: normalized.schemaVersion,
        };
        const bundle = {
            format: 'nexus-canonical-portable',
            version: 2,
            schemaVersion: normalized.schemaVersion,
            savedAt: isoNow(now),
            records: normalized.records,
            metadata: normalized.metadata,
            extensions: portableExtensions,
            redirects,
            revisionLedger,
            evidenceRefs,
            migration,
            integrity,
            checksum: integrity.checksum,
        };
        return { bundle, largeExtensions, normalized };
    }

    _decodePortable(raw, now) {
        if (raw === null || raw === undefined) return { ok: true, bundle: null, doc: null, legacy: false };
        if (isPlainObject(raw) && raw.format === 'nexus-canonical-portable') {
            if (raw.version !== 2) return { ok: false, error: `Unsupported portable canonical version ${raw.version}` };
            if (!Array.isArray(raw.records)) return { ok: false, error: 'Portable canonical bundle is missing records' };
            const checksum = hashString(JSON.stringify({ records: raw.records, metadata: raw.metadata || {}, extensions: raw.extensions || {} }));
            const expected = raw.integrity?.checksum || raw.checksum;
            if (expected && expected !== checksum) return { ok: false, error: 'Portable canonical checksum mismatch' };
            try {
                const doc = this._validateDocument({
                    schemaVersion: raw.schemaVersion,
                    records: raw.records,
                    metadata: raw.metadata || {},
                    extensions: raw.extensions || {},
                }, now);
                return { ok: true, bundle: raw, doc, legacy: false };
            } catch (error) {
                return { ok: false, error: error?.message || String(error) };
            }
        }
        const legacy = this._decode(raw, now);
        if (!legacy.ok) return { ok: false, error: legacy.error, errors: legacy.errors };
        return { ok: true, bundle: null, doc: legacy.doc, legacy: true };
    }

    _summary(chatId, bundle, largeExtensions, index, now) {
        const storyIds = Object.keys(index.byStory).filter(key => key !== 'invalid');
        return {
            chatId,
            savedAt: bundle.savedAt,
            updatedAt: isoNow(now),
            schemaVersion: bundle.schemaVersion,
            checksum: bundle.checksum,
            recordCount: bundle.records.length,
            revision: Math.max(0, ...Object.values(index.revisions)),
            storyIds,
            types: Object.keys(index.byType),
            largeExtensionKeys: Object.keys(largeExtensions),
            redirectCount: Object.keys(bundle.redirects || {}).length,
            revisionLedgerCount: bundle.revisionLedger.length,
        };
    }

    _makeSnapshot(chatId, doc, { label = 'snapshot', reason = 'manual', now = this.clock() } = {}) {
        const normalized = this._validateDocument(doc, now);
        const createdAt = isoNow(now);
        return {
            id: `snap_${hashString(`${chatId}|${createdAt}|${label}|${reason}|${Math.random()}`)}`,
            chatId,
            createdAt,
            label: String(label || 'snapshot'),
            reason: String(reason || 'manual'),
            checksum: hashString(JSON.stringify(normalized)),
            recordCount: normalized.records.length,
            schemaVersion: normalized.schemaVersion,
            document: normalized,
        };
    }

    async _readRaw(key) {
        try {
            return await this.adapter.read(key);
        } catch (error) {
            throw new NexusError(`Failed to read canonical storage key "${key}": ${error?.message || error}`, {
                code: ErrorCodes.STORAGE_ERROR,
                cause: error instanceof Error ? error : null,
            });
        }
    }

    async _writeRaw(key, value) {
        try {
            await this.adapter.write(key, value);
        } catch (error) {
            throw new NexusError(`Failed to write canonical storage key "${key}": ${error?.message || error}`, {
                code: ErrorCodes.STORAGE_ERROR,
                cause: error instanceof Error ? error : null,
            });
        }
    }

    async loadWithRecovery(chatId, { now = this.clock(), repair = true, useCache = true } = {}) {
        if (!this.hybrid) return this._loadLegacyWithRecovery(chatId, { now, repair });
        if (useCache && this._cache.has(chatId)) {
            return { doc: this._cache.get(chatId).doc, recovered: false, source: 'cache', warnings: [] };
        }
        const warnings = [];
        const key = this._key(chatId);
        let portableRaw = null;
        let portableReadError = null;
        try {
            portableRaw = await this._readRaw(key);
        } catch (error) {
            portableReadError = error;
            warnings.push(`Chat metadata canonical read failed: ${error?.message || error}`);
        }
        let portable = this._decodePortable(portableRaw, now);
        let recoveredFromMirror = false;
        // Chat metadata is the portable authority, but keep a durable IndexedDB mirror
        // so a failed/omitted SillyTavern metadata save cannot make records disappear.
        if ((!portable.ok || !portable.doc) && typeof this.indexedDB?.read === 'function') {
            try {
                const mirroredRaw = await this.indexedDB.read(key);
                const mirrored = this._decodePortable(mirroredRaw, now);
                if (mirrored.ok && mirrored.doc) {
                    portableRaw = mirroredRaw;
                    portable = mirrored;
                    recoveredFromMirror = true;
                    warnings.push('Recovered canonical records from the durable IndexedDB mirror.');
                    if (repair) {
                        try { await this._writeRaw(key, mirroredRaw); }
                        catch (error) { warnings.push(`Failed to repair chat metadata from IndexedDB mirror: ${error?.message || error}`); }
                    }
                }
            } catch (error) {
                warnings.push(`IndexedDB canonical mirror read failed: ${error?.message || error}`);
            }
        }
        if (portableReadError && (portableRaw === null || portableRaw === undefined) && (!portable.ok || !portable.doc)) {
            throw portableReadError;
        }
        if (!portable.ok || !portable.doc) {
            if (portableRaw !== null && portableRaw !== undefined && !portable.ok) warnings.push(`Portable canonical bundle invalid: ${portable.error}`);
            const snapshots = await this.indexedDB.listSnapshots(chatId);
            for (const snapshot of snapshots) {
                const decoded = this._decodeSnapshot(snapshot, now);
                if (!decoded.ok) continue;
                warnings.push(`Recovered canonical document from IndexedDB snapshot "${snapshot.id}".`);
                if (repair) {
                    try {
                        const { bundle, largeExtensions } = this._buildPortableBundle(decoded.doc, now);
                        await this._writeRaw(key, bundle);
                        const index = buildRecordIndex(chatId, decoded.doc, now);
                        await this.indexedDB.writeHybridState({
                            chatId,
                            extensions: largeExtensions,
                            summary: this._summary(chatId, bundle, largeExtensions, index, now),
                            index,
                        });
                    } catch (error) {
                        warnings.push(`Failed to repair canonical storage: ${error?.message || error}`);
                    }
                }
                this._cache.set(chatId, { doc: decoded.doc, checksum: hashString(JSON.stringify(decoded.doc)), loadedAt: now });
                return { doc: decoded.doc, recovered: true, source: 'snapshot', warnings };
            }
            if (portableRaw === null || portableRaw === undefined) return { doc: null, recovered: false, source: 'none', warnings };
            throw new NexusError(`Canonical document for "${chatId}" is corrupt and no valid snapshot exists`, {
                code: ErrorCodes.STORAGE_ERROR,
                details: { chatId, error: portable.error },
            });
        }
        if (portable.legacy) {
            const doc = portable.doc;
            if (repair) {
                try {
                    const { bundle, largeExtensions } = this._buildPortableBundle(doc, now);
                    await this._writeRaw(key, bundle);
                    const index = buildRecordIndex(chatId, doc, now);
                    await this.indexedDB.writeHybridState({
                        chatId,
                        extensions: largeExtensions,
                        summary: this._summary(chatId, bundle, largeExtensions, index, now),
                        index,
                    });
                } catch (error) {
                    warnings.push(`Failed to migrate legacy canonical document: ${error?.message || error}`);
                }
            }
            this._cache.set(chatId, { doc, checksum: hashString(JSON.stringify(doc)), loadedAt: now });
            return { doc, recovered: false, source: 'legacy', warnings };
        }
        const bundle = portable.bundle;
        const portableDoc = portable.doc;
        const hybridState = await this.indexedDB.readHybridState(chatId);
        let largeExtensions = {};
        let recovered = recoveredFromMirror;
        let source = recoveredFromMirror ? 'mirror' : 'hybrid';
        let canRepairSupportingState = false;
        if (hybridState.summary && hybridState.summary.checksum === bundle.checksum) {
            largeExtensions = hybridState.extensions || {};
            canRepairSupportingState = true;
        } else {
            recovered = true;
            const snapshot = hybridState.latestSnapshot;
            if (snapshot) {
                const decodedSnapshot = this._decodeSnapshot(snapshot, now);
                if (decodedSnapshot.ok) {
                    const snapshotPortable = this._buildPortableBundle(decodedSnapshot.doc, now);
                    if (snapshotPortable.bundle.checksum === bundle.checksum) {
                        largeExtensions = snapshotPortable.largeExtensions;
                        source = 'snapshot-state';
                        canRepairSupportingState = true;
                        warnings.push('Recovered large supporting state from IndexedDB snapshot.');
                    } else {
                        largeExtensions = isPlainObject(hybridState.extensions) ? hybridState.extensions : {};
                        source = 'portable-with-preserved-support';
                        warnings.push('IndexedDB state did not match the portable bundle. The last known supporting extensions were retained to prevent data loss; their consistency should be reviewed.');
                    }
                } else {
                    largeExtensions = isPlainObject(hybridState.extensions) ? hybridState.extensions : {};
                    source = 'portable-with-preserved-support';
                    warnings.push('The latest IndexedDB snapshot was invalid. The last known supporting extensions were retained to prevent data loss.');
                }
            } else {
                largeExtensions = isPlainObject(hybridState.extensions) ? hybridState.extensions : {};
                source = Object.keys(largeExtensions).length ? 'portable-with-preserved-support' : 'portable-only';
                canRepairSupportingState = !hybridState.summary && Object.keys(largeExtensions).length === 0;
                warnings.push(Object.keys(largeExtensions).length
                    ? 'IndexedDB supporting state was missing or mismatched. The last known supporting extensions were retained to prevent data loss.'
                    : 'IndexedDB supporting state missing; using portable canonical records with empty supporting state.');
            }
            if (repair && canRepairSupportingState) {
                try {
                    const merged = this._validateDocument({ ...portableDoc, extensions: { ...portableDoc.extensions, ...largeExtensions } }, now);
                    const index = buildRecordIndex(chatId, merged, now);
                    await this.indexedDB.writeHybridState({
                        chatId,
                        extensions: largeExtensions,
                        summary: this._summary(chatId, bundle, largeExtensions, index, now),
                        index,
                    });
                } catch (error) {
                    warnings.push(`Failed to repair IndexedDB supporting state: ${error?.message || error}`);
                }
            }
        }
        const mergedDoc = this._validateDocument({ ...portableDoc, extensions: { ...portableDoc.extensions, ...largeExtensions } }, now);
        this._cache.set(chatId, { doc: mergedDoc, checksum: bundle.checksum, loadedAt: now });
        return { doc: mergedDoc, recovered, source, warnings };
    }

    async _loadLegacyWithRecovery(chatId, { now = this.clock(), repair = true } = {}) {
        const key = this._key(chatId);
        const backupKey = this._backupKey(chatId);
        const warnings = [];
        const primaryRaw = await this._readRaw(key);
        const primary = this._decode(primaryRaw, now);
        if (primary.ok && primary.doc) {
            return { doc: primary.doc, recovered: false, source: 'primary', warnings };
        }
        if (primaryRaw !== null && primaryRaw !== undefined && !primary.ok) {
            warnings.push(`Primary canonical document invalid: ${primary.error}`);
        }
        const backupRaw = await this._readRaw(backupKey);
        const backup = this._decode(backupRaw, now);
        if (backup.ok && backup.doc) {
            warnings.push('Recovered canonical document from backup.');
            if (repair) {
                try {
                    await this._writeRaw(key, this._envelope(backup.doc, now));
                } catch (error) {
                    warnings.push(`Failed to repair primary canonical document: ${error?.message || error}`);
                }
            }
            return { doc: backup.doc, recovered: true, source: 'backup', warnings };
        }
        if (primaryRaw === null || primaryRaw === undefined) {
            if (backupRaw === null || backupRaw === undefined) {
                return { doc: null, recovered: false, source: 'none', warnings };
            }
            throw new NexusError(`Canonical document for "${chatId}" is corrupt and backup is invalid`, {
                code: ErrorCodes.STORAGE_ERROR,
                details: { chatId, primaryError: primary.error, backupError: backup.error },
            });
        }
        throw new NexusError(`Canonical document for "${chatId}" is corrupt and no valid backup exists`, {
            code: ErrorCodes.STORAGE_ERROR,
            details: { chatId, primaryError: primary.error, backupError: backup.error },
        });
    }

    async load(chatId, options = {}) {
        const result = await this.loadWithRecovery(chatId, options);
        return result.doc;
    }

    async save(chatId, doc, { now = this.clock(), snapshot = false, reason = 'save' } = {}) {
        if (!this.hybrid) return this._saveLegacy(chatId, doc, { now });
        const key = this._key(chatId);
        const { bundle, largeExtensions, normalized } = this._buildPortableBundle(doc, now);
        let mirrorSaved = false;
        let metadataSaved = false;
        let mirrorError = null;
        let metadataError = null;
        try {
            await this._writeRaw(key, bundle);
            metadataSaved = true;
        } catch (error) {
            metadataError = error;
            this.logger.warn('Canonical chat metadata write failed', { chatId, error });
        }
        const index = buildRecordIndex(chatId, normalized, now);
        const summary = this._summary(chatId, bundle, largeExtensions, index, now);
        const count = (this._saveCounts.get(chatId) || 0) + 1;
        this._saveCounts.set(chatId, count);
        const shouldSnapshot = snapshot || (this.autoSnapshotEvery > 0 && count % this.autoSnapshotEvery === 0);
        const snapshotRecord = shouldSnapshot ? this._makeSnapshot(chatId, normalized, { label: 'auto', reason, now }) : null;
        try {
            await this.indexedDB.writeHybridState({ chatId, extensions: largeExtensions, summary, index, snapshot: snapshotRecord });
        } catch (error) {
            throw new NexusError(`Canonical records saved to chat metadata: ${metadataSaved}, but IndexedDB supporting state failed: ${error?.message || error}`, {
                code: ErrorCodes.STORAGE_ERROR,
                cause: error instanceof Error ? error : null,
                details: { chatId, portableSaved: metadataSaved },
            });
        }
        // Mirror the complete portable bundle only after the hybrid state transaction
        // succeeds, so a failed supporting-state write keeps its original failure signal.
        if (typeof this.indexedDB?.write === 'function') {
            try {
                await this.indexedDB.write(key, bundle);
                mirrorSaved = true;
            } catch (error) {
                mirrorError = error;
                this.logger.warn('Canonical IndexedDB mirror write failed', { chatId, error });
            }
        }
        if (!metadataSaved && !mirrorSaved) {
            throw new NexusError('Canonical document could not be saved to either durable storage location', {
                code: ErrorCodes.STORAGE_ERROR,
                cause: metadataError || mirrorError,
                details: { chatId, metadataError: metadataError?.message || null, mirrorError: mirrorError?.message || null },
            });
        }
        if (!metadataSaved) this.logger.warn('Canonical document is saved in IndexedDB but its portable chat metadata copy failed', { chatId, error: metadataError });
        if (!mirrorSaved) this.logger.warn('Canonical document is saved in chat metadata but its IndexedDB mirror failed', { chatId, error: mirrorError });
        this._cache.set(chatId, { doc: normalized, checksum: bundle.checksum, loadedAt: now });
        if (snapshotRecord) await this.pruneSnapshots(chatId, { maxSnapshots: this.maxSnapshots });
        return normalized;
    }

    async _saveLegacy(chatId, doc, { now = this.clock() } = {}) {
        const key = this._key(chatId);
        const backupKey = this._backupKey(chatId);
        const envelope = this._envelope(doc, now);
        const previousRaw = await this._readRaw(key);
        const previous = this._decode(previousRaw, now);
        if (previous.ok && previous.doc) {
            await this._writeRaw(backupKey, this._envelope(previous.doc, now));
        }
        try {
            await this._writeRaw(key, envelope);
        } catch (error) {
            if (previous.ok && previous.doc) {
                try {
                    await this._writeRaw(key, this._envelope(previous.doc, now));
                } catch {
                    /* best effort restore */
                }
            }
            throw error;
        }
        return envelope.document;
    }

    async update(chatId, updater, { now = this.clock(), repair = true } = {}) {
        if (typeof updater !== 'function') throw new NexusError('Canonical document updater must be a function', { code: ErrorCodes.VALIDATION_ERROR });
        const current = await this.load(chatId, { now, repair });
        const base = current || this._requireCanonical().createCanonicalDocument({ metadata: { chatId } }, { now });
        const next = await updater(deepClone(base));
        if (!isPlainObject(next)) throw new NexusError('Canonical document updater must return a document object', { code: ErrorCodes.VALIDATION_ERROR });
        return this.save(chatId, next, { now });
    }

    async remove(chatId) {
        const key = this._key(chatId);
        const backupKey = this._backupKey(chatId);
        if (typeof this.adapter.remove === 'function') {
            await this.adapter.remove(key);
            await this.adapter.remove(backupKey);
        } else {
            await this._writeRaw(key, null);
            await this._writeRaw(backupKey, null);
        }
        if (this.hybrid) {
            await this.indexedDB.deleteChatData(chatId);
            if (typeof this.indexedDB.remove === 'function') await this.indexedDB.remove(key);
        }
        this._cache.delete(chatId);
        this._saveCounts.delete(chatId);
        return true;
    }

    async listChatIds() {
        if (typeof this.adapter.keys !== 'function') return [];
        const keys = await this.adapter.keys();
        const prefix = `${this.namespace}:canonical:`;
        return keys
            .filter(key => typeof key === 'string' && key.startsWith(prefix) && !key.endsWith(':backup'))
            .map(key => key.slice(prefix.length));
    }

    async has(chatId) {
        const key = this._key(chatId);
        const raw = await this._readRaw(key);
        return raw !== null && raw !== undefined;
    }

    async backup(chatId, { now = this.clock() } = {}) {
        if (this.hybrid) {
            const doc = await this.load(chatId, { now, repair: false });
            if (!doc) return false;
            const snapshot = await this.createSnapshot(chatId, doc, { label: 'backup', reason: 'backup', now });
            return Boolean(snapshot);
        }
        const doc = await this.load(chatId, { now, repair: false });
        if (!doc) return false;
        await this._writeRaw(this._backupKey(chatId), this._envelope(doc, now));
        return true;
    }

    async restoreBackup(chatId, { now = this.clock() } = {}) {
        if (this.hybrid) {
            const snapshots = await this.listSnapshots(chatId);
            if (!snapshots.length) throw new NexusError(`No canonical snapshot exists for "${chatId}"`, { code: ErrorCodes.STORAGE_ERROR });
            const doc = await this.loadSnapshot(chatId, snapshots[0].id, { now });
            await this.save(chatId, doc, { now, snapshot: true, reason: 'restore-backup' });
            return doc;
        }
        const backupRaw = await this._readRaw(this._backupKey(chatId));
        const backup = this._decode(backupRaw, now);
        if (!backup.ok || !backup.doc) {
            throw new NexusError(`No valid canonical backup exists for "${chatId}"`, {
                code: ErrorCodes.STORAGE_ERROR,
                details: { chatId, error: backup.error || 'missing backup' },
            });
        }
        await this._writeRaw(this._key(chatId), this._envelope(backup.doc, now));
        return backup.doc;
    }

    _decodeSnapshot(snapshot, now) {
        if (!isPlainObject(snapshot) || !isPlainObject(snapshot.document)) return { ok: false, error: 'Snapshot is missing document' };
        const checksum = hashString(JSON.stringify(snapshot.document));
        if (snapshot.checksum && snapshot.checksum !== checksum) return { ok: false, error: 'Snapshot checksum mismatch' };
        try {
            const doc = this._validateDocument(snapshot.document, now);
            return { ok: true, doc };
        } catch (error) {
            return { ok: false, error: error?.message || String(error) };
        }
    }

    async createSnapshot(chatId, doc, { label = 'snapshot', reason = 'manual', now = this.clock() } = {}) {
        if (!this.hybrid) throw new NexusError('Snapshots require IndexedDB hybrid persistence', { code: ErrorCodes.NOT_INITIALIZED });
        const snapshot = this._makeSnapshot(chatId, doc, { label, reason, now });
        await this.indexedDB.putSnapshot(snapshot);
        await this.pruneSnapshots(chatId, { maxSnapshots: this.maxSnapshots });
        return {
            id: snapshot.id,
            chatId: snapshot.chatId,
            createdAt: snapshot.createdAt,
            label: snapshot.label,
            reason: snapshot.reason,
            checksum: snapshot.checksum,
            recordCount: snapshot.recordCount,
            schemaVersion: snapshot.schemaVersion,
        };
    }

    async listSnapshots(chatId) {
        if (!this.hybrid) return [];
        const snapshots = await this.indexedDB.listSnapshots(chatId);
        return snapshots.map(snapshot => ({
            id: snapshot.id,
            chatId: snapshot.chatId,
            createdAt: snapshot.createdAt,
            label: snapshot.label,
            reason: snapshot.reason,
            checksum: snapshot.checksum,
            recordCount: snapshot.recordCount,
            schemaVersion: snapshot.schemaVersion,
        }));
    }

    async loadSnapshot(chatId, snapshotId, { now = this.clock() } = {}) {
        if (!this.hybrid) throw new NexusError('Snapshots require IndexedDB hybrid persistence', { code: ErrorCodes.NOT_INITIALIZED });
        const snapshot = await this.indexedDB.getSnapshot(snapshotId);
        if (!snapshot || snapshot.chatId !== chatId) throw new NexusError(`Snapshot "${snapshotId}" was not found for chat "${chatId}"`, { code: ErrorCodes.STORAGE_ERROR });
        const decoded = this._decodeSnapshot(snapshot, now);
        if (!decoded.ok) throw new NexusError(`Snapshot "${snapshotId}" is invalid: ${decoded.error}`, { code: ErrorCodes.STORAGE_ERROR });
        return decoded.doc;
    }

    async deleteSnapshot(chatId, snapshotId) {
        if (!this.hybrid) return false;
        const snapshot = await this.indexedDB.getSnapshot(snapshotId);
        if (!snapshot || snapshot.chatId !== chatId) return false;
        await this.indexedDB.deleteSnapshot(snapshotId);
        return true;
    }

    async pruneSnapshots(chatId, { maxSnapshots = this.maxSnapshots } = {}) {
        if (!this.hybrid) return 0;
        const limit = Math.max(1, Number.isInteger(maxSnapshots) ? maxSnapshots : this.maxSnapshots);
        const snapshots = await this.indexedDB.listSnapshots(chatId);
        let removed = 0;
        for (const snapshot of snapshots.slice(limit)) {
            await this.indexedDB.deleteSnapshot(snapshot.id);
            removed++;
        }
        return removed;
    }

    async rebuildIndexes(chatId, doc = null, { now = this.clock() } = {}) {
        if (!this.hybrid) return null;
        const current = doc || await this.load(chatId, { now, useCache: true });
        if (!current) return null;
        const normalized = this._validateDocument(current, now);
        const { bundle, largeExtensions } = this._buildPortableBundle(normalized, now);
        const index = buildRecordIndex(chatId, normalized, now);
        const summary = this._summary(chatId, bundle, largeExtensions, index, now);
        await this.indexedDB.writeHybridState({ chatId, extensions: largeExtensions, summary, index });
        return index;
    }

    async queryIndex(chatId, indexName, key) {
        if (!this.hybrid) return [];
        let record = await this.indexedDB.getIndex(`chat:${chatId}:records`);
        if (!record || !isPlainObject(record.value)) {
            const doc = await this.load(chatId, { useCache: true });
            if (!doc) return [];
            record = { value: await this.rebuildIndexes(chatId, doc) };
        }
        const index = record.value;
        const bucket = index?.[indexName];
        if (!isPlainObject(bucket)) return [];
        const value = bucket[key];
        return Array.isArray(value) ? [...value] : [];
    }

    async loadRecordsByType(chatId, type) {
        const ids = await this.queryIndex(chatId, 'byType', type);
        const doc = await this.load(chatId, { useCache: true });
        if (!doc) return [];
        const byId = new Map(doc.records.map(record => [record.id, record]));
        return ids.map(id => byId.get(id)).filter(Boolean);
    }

    async loadStory(chatId, storyId, { includeGlobal = false } = {}) {
        const ids = await this.queryIndex(chatId, 'byStory', storyId);
        if (includeGlobal) ids.push(...await this.queryIndex(chatId, 'byStory', 'global'));
        const unique = [...new Set(ids)];
        const doc = await this.load(chatId, { useCache: true });
        if (!doc) return [];
        const byId = new Map(doc.records.map(record => [record.id, record]));
        return unique.map(id => byId.get(id)).filter(Boolean);
    }

    async loadRecordsByCharacter(chatId, characterId) {
        const ids = await this.queryIndex(chatId, 'byCharacter', characterId);
        const doc = await this.load(chatId, { useCache: true });
        if (!doc) return [];
        const byId = new Map(doc.records.map(record => [record.id, record]));
        return ids.map(id => byId.get(id)).filter(Boolean);
    }

    async getSummary(chatId) {
        if (!this.hybrid) return this.getMetadata(chatId);
        return this.indexedDB.getState(`chat:${chatId}:summary`);
    }

    async getMetadata(chatId, { now = this.clock() } = {}) {
        if (this.hybrid) {
            const raw = await this._readRaw(this._key(chatId));
            if (raw === null || raw === undefined) return null;
            const decoded = this._decodePortable(raw, now);
            if (!decoded.ok || !decoded.doc) return { valid: false, error: decoded.error || 'invalid document' };
            const bundle = decoded.bundle;
            return {
                valid: true,
                hybrid: true,
                savedAt: bundle?.savedAt || null,
                checksum: bundle?.checksum || null,
                schemaVersion: decoded.doc.schemaVersion,
                recordCount: decoded.doc.records.length,
                revisionLedgerCount: bundle?.revisionLedger?.length ?? 0,
                redirectCount: Object.keys(bundle?.redirects || {}).length,
                migration: bundle?.migration || null,
                integrity: bundle?.integrity || null,
            };
        }
        const raw = await this._readRaw(this._key(chatId));
        if (raw === null || raw === undefined) return null;
        const decoded = this._decode(raw, now);
        if (!decoded.ok || !decoded.doc) return { valid: false, error: decoded.error || 'invalid document' };
        return {
            valid: true,
            savedAt: decoded.envelope?.savedAt || null,
            checksum: decoded.envelope?.checksum || null,
            schemaVersion: decoded.doc.schemaVersion,
            recordCount: decoded.doc.records.length,
        };
    }

    async validateStored(chatId, { now = this.clock() } = {}) {
        if (this.hybrid) {
            const raw = await this._readRaw(this._key(chatId));
            if (raw === null || raw === undefined) return { ok: true, exists: false, errors: [], warnings: [] };
            const decoded = this._decodePortable(raw, now);
            if (!decoded.ok || !decoded.doc) return { ok: false, exists: true, errors: [decoded.error || 'invalid portable bundle'], warnings: [] };
            const errors = [];
            const warnings = [];
            if (decoded.bundle) {
                const state = await this.indexedDB.readHybridState(chatId);
                if (!state.summary) warnings.push('IndexedDB summary missing');
                else if (state.summary.checksum !== decoded.bundle.checksum) errors.push('IndexedDB summary checksum mismatch');
                if (!state.index) warnings.push('IndexedDB record index missing');
            }
            return { ok: errors.length === 0, exists: true, errors, warnings };
        }
        const raw = await this._readRaw(this._key(chatId));
        if (raw === null || raw === undefined) return { ok: true, exists: false, errors: [] };
        const decoded = this._decode(raw, now);
        return { ok: decoded.ok, exists: true, errors: decoded.errors || (decoded.error ? [decoded.error] : []) };
    }

    async putCache(chatId, cacheKey, value) {
        if (!this.hybrid) throw new NexusError('Caches require IndexedDB hybrid persistence', { code: ErrorCodes.NOT_INITIALIZED });
        const key = `chat:${chatId}:cache:${cacheKey}`;
        await this.indexedDB.putState(key, { chatId, cacheKey, value: deepClone(value), updatedAt: isoNow(this.clock()) });
        return key;
    }

    async getCache(chatId, cacheKey) {
        if (!this.hybrid) return null;
        const record = await this.indexedDB.getState(`chat:${chatId}:cache:${cacheKey}`);
        return record ? deepClone(record.value) : null;
    }

    async deleteCache(chatId, cacheKey) {
        if (!this.hybrid) return false;
        await this.indexedDB.deleteState(`chat:${chatId}:cache:${cacheKey}`);
        return true;
    }

    async listCaches(chatId) {
        if (!this.hybrid) return [];
        const records = await this.indexedDB.listState(`chat:${chatId}:cache:`);
        return records.map(record => ({ cacheKey: record.key.slice(`chat:${chatId}:cache:`.length), updatedAt: record.updatedAt || null }));
    }

    async putAsset(chatId, assetId, data, metadata = {}) {
        if (!this.hybrid) throw new NexusError('Assets require IndexedDB hybrid persistence', { code: ErrorCodes.NOT_INITIALIZED });
        const key = `chat:${chatId}:asset:${assetId}`;
        await this.indexedDB.putAsset({ key, chatId, assetId, data: deepClone(data), metadata: deepClone(metadata), updatedAt: isoNow(this.clock()) });
        return key;
    }

    async getAsset(chatId, assetId) {
        if (!this.hybrid) return null;
        return this.indexedDB.getAsset(`chat:${chatId}:asset:${assetId}`);
    }

    async deleteAsset(chatId, assetId) {
        if (!this.hybrid) return false;
        await this.indexedDB.deleteAsset(`chat:${chatId}:asset:${assetId}`);
        return true;
    }

    async listAssets(chatId) {
        if (!this.hybrid) return [];
        return this.indexedDB.listAssets(chatId);
    }

    clearCache(chatId = null) {
        if (chatId) this._cache.delete(chatId);
        else this._cache.clear();
    }

    setActiveChat(chatId) {
        this._activeChatId = chatId || null;
        return this._activeChatId;
    }

    getActiveChat() {
        return this._activeChatId;
    }

    async close() {
        if (this.hybrid && typeof this.indexedDB.close === 'function') await this.indexedDB.close();
    }
}

export function createCanonicalPersistenceModule({ adapter = new MemoryStorageAdapter(), indexedDB = null, namespace = 'nexusMemoryV2', maxSnapshots = 5, autoSnapshotEvery = 5 } = {}) {
    return defineModule({
        id: 'persistence.canonical',
        layer: 'persistence',
        version: '2.0.0',
        description: 'Hybrid canonical document persistence with chat metadata authority and IndexedDB supporting state',
        dependencies: ['domain.canonical'],
        provides: ['persistence.canonical'],
        requires: ['domain.canonical'],
        init(ctx) {
            const store = new CanonicalDocumentStore({
                adapter,
                indexedDB,
                namespace,
                canonical: ctx.getService('domain.canonical'),
                logger: ctx.logger,
                clock: ctx.clock,
                maxSnapshots,
                autoSnapshotEvery,
            });
            ctx.provide('persistence.canonical', store);
        },
        async dispose(ctx) {
            if (ctx.hasService('persistence.canonical')) await ctx.getService('persistence.canonical').close();
        },
    });
}
