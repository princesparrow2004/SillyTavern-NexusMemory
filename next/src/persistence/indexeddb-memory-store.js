const FORMAT = 'nexus-memory-next-document';
const FORMAT_VERSION = 1;
const STORES = Object.freeze(['documents', 'snapshots', 'assets', 'jobs', 'metadata']);

function assertScopeId(scopeId) {
    const value = String(scopeId ?? '').trim();
    if (!value) throw new TypeError('A non-empty chat scope ID is required');
    return value;
}

function clone(value) {
    if (typeof structuredClone === 'function') return structuredClone(value);
    return JSON.parse(JSON.stringify(value));
}

function stableStringify(value) {
    if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
    if (value && typeof value === 'object') {
        return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + stableStringify(value[key])).join(',') + '}';
    }
    return JSON.stringify(value);
}

function checksum(value) {
    const source = stableStringify(value);
    let hash = 2166136261;
    for (let index = 0; index < source.length; index += 1) {
        hash ^= source.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
}

function requestResult(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error('IndexedDB request failed'));
    });
}

function transactionDone(transaction) {
    return new Promise((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error || new Error('IndexedDB transaction failed'));
        transaction.onabort = () => reject(transaction.error || new Error('IndexedDB transaction aborted'));
    });
}

function makeEnvelope(scopeId, payload, revision, savedAt) {
    const safePayload = clone(payload);
    return {
        format: FORMAT,
        version: FORMAT_VERSION,
        scopeId,
        revision: Number.isSafeInteger(revision) && revision > 0 ? revision : 1,
        savedAt,
        checksum: checksum(safePayload),
        payload: safePayload,
    };
}

function isValidEnvelope(envelope, scopeId) {
    return Boolean(envelope
        && envelope.format === FORMAT
        && envelope.version === FORMAT_VERSION
        && envelope.scopeId === scopeId
        && envelope.payload !== undefined
        && envelope.checksum === checksum(envelope.payload));
}

export class IndexedDbMemoryStore {
    constructor({
        indexedDB = globalThis.indexedDB,
        dbName = 'nexusMemoryNext',
        version = 1,
        now = () => Date.now(),
        maxSnapshots = 8,
    } = {}) {
        if (!indexedDB || typeof indexedDB.open !== 'function') {
            throw new Error('IndexedDB is unavailable; memory storage cannot start safely.');
        }
        this.indexedDB = indexedDB;
        this.dbName = String(dbName);
        this.version = version;
        this.now = now;
        this.maxSnapshots = Math.max(1, Math.min(100, Math.trunc(Number(maxSnapshots) || 8)));
        this.databasePromise = null;
    }

    async open() {
        if (this.databasePromise) return this.databasePromise;
        this.databasePromise = new Promise((resolve, reject) => {
            const request = this.indexedDB.open(this.dbName, this.version);
            request.onupgradeneeded = () => {
                const database = request.result;
                for (const name of STORES) {
                    if (!database.objectStoreNames.contains(name)) database.createObjectStore(name);
                }
            };
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error || new Error('Unable to open Nexus Memory database'));
            request.onblocked = () => reject(new Error('Nexus Memory database upgrade is blocked by another open tab'));
        }).catch(error => {
            this.databasePromise = null;
            throw error;
        });
        return this.databasePromise;
    }

    async saveDocument(scopeId, payload, { revision = 1, snapshot = true } = {}) {
        const scope = assertScopeId(scopeId);
        const database = await this.open();
        const savedAt = this.now();
        const envelope = makeEnvelope(scope, payload, revision, savedAt);
        const stores = snapshot ? ['documents', 'snapshots'] : ['documents'];
        const transaction = database.transaction(stores, 'readwrite');
        const done = transactionDone(transaction);
        transaction.objectStore('documents').put(envelope, scope);
        if (snapshot) {
            const snapshotKey = scope + ':' + String(savedAt).padStart(16, '0') + ':' + String(envelope.revision).padStart(12, '0');
            const snapshotStore = transaction.objectStore('snapshots');
            snapshotStore.put(envelope, snapshotKey);
            const existing = await requestResult(snapshotStore.getAllKeys());
            const scopedKeys = existing.filter(key => String(key).startsWith(scope + ':')).sort();
            for (const key of scopedKeys.slice(0, Math.max(0, scopedKeys.length - this.maxSnapshots))) {
                snapshotStore.delete(key);
            }
        }
        await done;
        return clone(envelope);
    }

    async loadDocument(scopeId) {
        const scope = assertScopeId(scopeId);
        const database = await this.open();
        const transaction = database.transaction(['documents'], 'readonly');
        const done = transactionDone(transaction);
        const envelope = await requestResult(transaction.objectStore('documents').get(scope));
        await done;
        if (envelope === undefined) return null;
        if (!isValidEnvelope(envelope, scope)) {
            const error = new Error('Stored memory document failed integrity validation');
            error.code = 'MEMORY_INTEGRITY_FAILURE';
            throw error;
        }
        return clone(envelope.payload);
    }

    async listSnapshots(scopeId) {
        const scope = assertScopeId(scopeId);
        const database = await this.open();
        const transaction = database.transaction(['snapshots'], 'readonly');
        const done = transactionDone(transaction);
        const store = transaction.objectStore('snapshots');
        const [keys, values] = await Promise.all([
            requestResult(store.getAllKeys()),
            requestResult(store.getAll()),
        ]);
        await done;
        return keys.map((key, index) => ({ key, envelope: values[index] }))
            .filter(item => String(item.key).startsWith(scope + ':') && isValidEnvelope(item.envelope, scope))
            .sort((a, b) => b.envelope.savedAt - a.envelope.savedAt)
            .map(item => ({
                key: item.key,
                revision: item.envelope.revision,
                savedAt: item.envelope.savedAt,
                payload: clone(item.envelope.payload),
            }));
    }

    async restoreLatestSnapshot(scopeId) {
        const scope = assertScopeId(scopeId);
        const snapshots = await this.listSnapshots(scope);
        const latest = snapshots[0];
        if (!latest) return false;
        await this.saveDocument(scope, latest.payload, { revision: latest.revision + 1, snapshot: false });
        return true;
    }

    async putAsset(scopeId, assetId, asset) {
        const scope = assertScopeId(scopeId);
        const id = String(assetId ?? '').trim();
        if (!id) throw new TypeError('A non-empty asset ID is required');
        if (!asset || typeof asset !== 'object') throw new TypeError('Asset metadata is required');
        const database = await this.open();
        const transaction = database.transaction(['assets'], 'readwrite');
        const done = transactionDone(transaction);
        transaction.objectStore('assets').put({
            ...clone(asset),
            scopeId: scope,
            assetId: id,
            updatedAt: this.now(),
        }, scope + ':' + id);
        await done;
    }

    async listAssets(scopeId) {
        const scope = assertScopeId(scopeId);
        const database = await this.open();
        const transaction = database.transaction(['assets'], 'readonly');
        const done = transactionDone(transaction);
        const store = transaction.objectStore('assets');
        const [keys, values] = await Promise.all([
            requestResult(store.getAllKeys()),
            requestResult(store.getAll()),
        ]);
        await done;
        return keys.map((key, index) => ({ key, value: values[index] }))
            .filter(item => String(item.key).startsWith(scope + ':') && item.value?.scopeId === scope)
            .map(item => clone(item.value));
    }

    async deleteAsset(scopeId, assetId) {
        const scope = assertScopeId(scopeId);
        const id = String(assetId ?? '').trim();
        if (!id) return false;
        const database = await this.open();
        const transaction = database.transaction(['assets'], 'readwrite');
        const done = transactionDone(transaction);
        transaction.objectStore('assets').delete(scope + ':' + id);
        await done;
        return true;
    }

    async saveEngineState(scopeId, engineId, state) {
        const scope = assertScopeId(scopeId);
        const engine = String(engineId ?? '').trim();
        if (!engine || !/^[a-z0-9_-]{1,80}$/i.test(engine)) throw new TypeError('A valid engine ID is required');
        const payload = clone(state);
        const envelope = {
            kind: 'engine-state',
            scopeId: scope,
            engineId: engine,
            savedAt: this.now(),
            checksum: checksum(payload),
            payload,
        };
        const database = await this.open();
        const transaction = database.transaction(['metadata'], 'readwrite');
        const done = transactionDone(transaction);
        transaction.objectStore('metadata').put(envelope, scope + ':engine:' + engine);
        await done;
        return clone(envelope);
    }

    async loadEngineState(scopeId, engineId) {
        const scope = assertScopeId(scopeId);
        const engine = String(engineId ?? '').trim();
        if (!engine || !/^[a-z0-9_-]{1,80}$/i.test(engine)) throw new TypeError('A valid engine ID is required');
        const database = await this.open();
        const transaction = database.transaction(['metadata'], 'readonly');
        const done = transactionDone(transaction);
        const envelope = await requestResult(transaction.objectStore('metadata').get(scope + ':engine:' + engine));
        await done;
        if (!envelope) return null;
        if (envelope.kind !== 'engine-state' || envelope.scopeId !== scope || envelope.engineId !== engine
            || envelope.checksum !== checksum(envelope.payload)) {
            const error = new Error('Stored engine state failed integrity validation');
            error.code = 'ENGINE_STATE_INTEGRITY_FAILURE';
            throw error;
        }
        return clone(envelope.payload);
    }

    async saveIngestionState(scopeId, state) {
        const scope = assertScopeId(scopeId);
        const payload = clone(state);
        const envelope = {
            kind: 'ingestion-state',
            scopeId: scope,
            savedAt: this.now(),
            checksum: checksum(payload),
            payload,
        };
        const database = await this.open();
        const transaction = database.transaction(['metadata'], 'readwrite');
        const done = transactionDone(transaction);
        transaction.objectStore('metadata').put(envelope, scope + ':ingestion');
        await done;
        return clone(envelope);
    }

    async loadIngestionState(scopeId) {
        const scope = assertScopeId(scopeId);
        const database = await this.open();
        const transaction = database.transaction(['metadata'], 'readonly');
        const done = transactionDone(transaction);
        const envelope = await requestResult(transaction.objectStore('metadata').get(scope + ':ingestion'));
        await done;
        if (!envelope) return null;
        if (envelope.kind !== 'ingestion-state' || envelope.scopeId !== scope
            || envelope.checksum !== checksum(envelope.payload)) {
            const error = new Error('Stored ingestion state failed integrity validation');
            error.code = 'INGESTION_STATE_INTEGRITY_FAILURE';
            throw error;
        }
        return clone(envelope.payload);
    }

    async close() {
        if (!this.databasePromise) return;
        const database = await this.databasePromise;
        database.close();
        this.databasePromise = null;
    }
}

export const memoryStoreInternals = Object.freeze({
    checksum,
    isValidEnvelope,
    makeEnvelope,
});
