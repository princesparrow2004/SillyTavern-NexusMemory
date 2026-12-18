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
        maxAssetBytes = 33554432,
        maxTotalAssetBytes = 268435456,
    } = {}) {
        if (!indexedDB || typeof indexedDB.open !== 'function') {
            throw new Error('IndexedDB is unavailable; memory storage cannot start safely.');
        }
        this.indexedDB = indexedDB;
        this.dbName = String(dbName);
        this.version = version;
        this.now = now;
        this.maxSnapshots = Math.max(1, Math.min(100, Math.trunc(Number(maxSnapshots) || 8)));
        this.maxAssetBytes = Math.max(1, Math.trunc(Number(maxAssetBytes) || 33554432));
        this.maxTotalAssetBytes = Math.max(1, Math.trunc(Number(maxTotalAssetBytes) || 268435456));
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
        const data = asset.data;
        const byteLength = data instanceof ArrayBuffer ? data.byteLength
            : ArrayBuffer.isView(data) ? data.byteLength
                : typeof data === 'string' ? new TextEncoder().encode(data).byteLength : 0;
        if (byteLength > this.maxAssetBytes) throw new RangeError('Asset exceeds the configured per-asset storage limit');
        const database = await this.open();
        const transaction = database.transaction(['assets'], 'readwrite');
        const done = transactionDone(transaction);
        const assetStore = transaction.objectStore('assets');
        const key = scope + ':' + id;
        const [existing, values] = await Promise.all([
            requestResult(assetStore.get(key)),
            requestResult(assetStore.getAll()),
        ]);
        const storedBytes = value => {
            const payload = value?.data;
            if (payload instanceof ArrayBuffer) return payload.byteLength;
            if (ArrayBuffer.isView(payload)) return payload.byteLength;
            if (typeof payload === 'string') return new TextEncoder().encode(payload).byteLength;
            return 0;
        };
        const currentTotal = values.filter(value => value?.scopeId === scope).reduce((sum, value) => sum + storedBytes(value), 0);
        const nextTotal = currentTotal - storedBytes(existing) + byteLength;
        if (nextTotal > this.maxTotalAssetBytes) {
            transaction.abort();
            await done.catch(() => {});
            throw new RangeError('Assets exceed the configured per-chat storage quota');
        }
        assetStore.put({
            ...clone(asset),
            scopeId: scope,
            assetId: id,
            updatedAt: this.now(),
        }, key);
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

    async enqueueJob(scopeId, jobInput, { maxQueueLength = 500 } = {}) {
        const scope = assertScopeId(scopeId);
        if (!jobInput || typeof jobInput !== 'object') throw new TypeError('Job payload is required');
        const id = String(jobInput.id || (globalThis.crypto?.randomUUID?.() || ('job_' + this.now() + '_' + Math.random().toString(36).slice(2, 8)))).trim();
        const type = String(jobInput.type || '').trim();
        if (!type) throw new TypeError('Job type is required');
        const database = await this.open();
        const transaction = database.transaction(['jobs'], 'readwrite');
        const done = transactionDone(transaction);
        const store = transaction.objectStore('jobs');
        const keys = await requestResult(store.getAllKeys());
        const values = await requestResult(store.getAll());
        const scoped = values.filter(job => job?.scopeId === scope
            && ['queued', 'running', 'retrying'].includes(job.status));
        if (scoped.length >= Math.max(1, Math.trunc(Number(maxQueueLength) || 500))) {
            await done;
            const error = new Error('The configured job queue limit has been reached');
            error.code = 'JOB_QUEUE_LIMIT';
            throw error;
        }
        const key = scope + ':' + id;
        if (await requestResult(store.get(key))) {
            await done;
            const error = new Error('A job with this ID already exists in the active chat scope');
            error.code = 'JOB_ID_COLLISION';
            throw error;
        }
        const now = this.now();
        const job = {
            id,
            scopeId: scope,
            type,
            payload: clone(jobInput.payload ?? {}),
            status: 'queued',
            attempts: 0,
            maxRetries: Math.max(0, Math.min(20, Math.trunc(Number(jobInput.maxRetries) || 0))),
            nextRunAt: now,
            leaseOwner: null,
            leaseUntil: 0,
            createdAt: now,
            updatedAt: now,
            result: null,
            lastError: null,
        };
        store.put(job, key);
        await done;
        return clone(job);
    }

    async listJobs(scopeId, { statuses = null, limit = 200 } = {}) {
        const scope = assertScopeId(scopeId);
        const database = await this.open();
        const transaction = database.transaction(['jobs'], 'readonly');
        const done = transactionDone(transaction);
        const store = transaction.objectStore('jobs');
        const [keys, values] = await Promise.all([
            requestResult(store.getAllKeys()),
            requestResult(store.getAll()),
        ]);
        await done;
        const allowed = Array.isArray(statuses) ? new Set(statuses) : null;
        return keys.map((key, index) => values[index])
            .filter(job => job?.scopeId === scope && (!allowed || allowed.has(job.status)))
            .sort((a, b) => a.createdAt - b.createdAt)
            .slice(0, Math.max(1, Math.trunc(Number(limit) || 200)))
            .map(clone);
    }

    async claimNextJob(scopeId, workerId, { leaseMs = 60000 } = {}) {
        const scope = assertScopeId(scopeId);
        const worker = String(workerId ?? '').trim();
        if (!worker) throw new TypeError('Worker ID is required');
        const database = await this.open();
        const transaction = database.transaction(['jobs'], 'readwrite');
        const done = transactionDone(transaction);
        const store = transaction.objectStore('jobs');
        const [keys, values] = await Promise.all([
            requestResult(store.getAllKeys()),
            requestResult(store.getAll()),
        ]);
        const now = this.now();
        const candidates = keys.map((key, index) => ({ key, job: values[index] }))
            .filter(item => item.job?.scopeId === scope && (
                (['queued', 'retrying'].includes(item.job.status) && Number(item.job.nextRunAt || 0) <= now)
                || (item.job.status === 'running' && Number(item.job.leaseUntil || 0) <= now)
            ))
            .sort((a, b) => a.job.createdAt - b.job.createdAt);
        const selected = candidates[0];
        if (!selected) {
            await done;
            return null;
        }
        const claimed = {
            ...selected.job,
            status: 'running',
            leaseOwner: worker,
            leaseUntil: now + Math.max(1000, Math.trunc(Number(leaseMs) || 60000)),
            updatedAt: now,
        };
        store.put(claimed, selected.key);
        await done;
        return clone(claimed);
    }

    async updateJob(scopeId, jobId, patch = {}) {
        const scope = assertScopeId(scopeId);
        const id = String(jobId ?? '').trim();
        if (!id) throw new TypeError('Job ID is required');
        const database = await this.open();
        const transaction = database.transaction(['jobs'], 'readwrite');
        const done = transactionDone(transaction);
        const store = transaction.objectStore('jobs');
        const key = scope + ':' + id;
        const current = await requestResult(store.get(key));
        if (!current) {
            await done;
            return null;
        }
        const updated = { ...current, ...clone(patch), id, scopeId: scope, updatedAt: this.now() };
        store.put(updated, key);
        await done;
        return clone(updated);
    }

    async completeJob(scopeId, jobId, result = null) {
        return this.updateJob(scopeId, jobId, {
            status: 'completed',
            result: clone(result),
            leaseOwner: null,
            leaseUntil: 0,
            lastError: null,
        });
    }

    async failJob(scopeId, jobId, error, { maxRetries = null, baseDelayMs = 1000, maxBackoffMs = 30000 } = {}) {
        const scope = assertScopeId(scopeId);
        const id = String(jobId ?? '').trim();
        if (!id) throw new TypeError('Job ID is required');
        const database = await this.open();
        const transaction = database.transaction(['jobs'], 'readwrite');
        const done = transactionDone(transaction);
        const store = transaction.objectStore('jobs');
        const key = scope + ':' + id;
        const current = await requestResult(store.get(key));
        if (!current) {
            await done;
            return null;
        }
        const attempts = Number(current.attempts || 0) + 1;
        const retries = maxRetries === null ? Number(current.maxRetries || 0) : Math.max(0, Number(maxRetries));
        const retry = attempts <= retries;
        const delay = Math.min(
            Math.max(100, Number(maxBackoffMs) || 30000),
            Math.max(100, Number(baseDelayMs) || 1000) * (2 ** Math.max(0, attempts - 1)),
        );
        const updated = {
            ...current,
            attempts,
            status: retry ? 'retrying' : 'failed',
            nextRunAt: retry ? this.now() + delay : 0,
            leaseOwner: null,
            leaseUntil: 0,
            lastError: String(error?.message || error || 'Unknown job error').slice(0, 2000),
            updatedAt: this.now(),
        };
        store.put(updated, key);
        await done;
        return clone(updated);
    }

    async cancelJob(scopeId, jobId) {
        return this.updateJob(scopeId, jobId, {
            status: 'cancelled',
            leaseOwner: null,
            leaseUntil: 0,
        });
    }

    async pruneCompletedJobs(scopeId, maxCompleted = 200) {
        const scope = assertScopeId(scopeId);
        const database = await this.open();
        const transaction = database.transaction(['jobs'], 'readwrite');
        const done = transactionDone(transaction);
        const store = transaction.objectStore('jobs');
        const [keys, values] = await Promise.all([
            requestResult(store.getAllKeys()),
            requestResult(store.getAll()),
        ]);
        const completed = keys.map((key, index) => ({ key, job: values[index] }))
            .filter(item => item.job?.scopeId === scope && ['completed', 'failed', 'cancelled'].includes(item.job.status))
            .sort((a, b) => b.job.updatedAt - a.job.updatedAt);
        for (const item of completed.slice(Math.max(0, Math.trunc(Number(maxCompleted) || 0)))) store.delete(item.key);
        await done;
        return Math.max(0, completed.length - Math.max(0, Math.trunc(Number(maxCompleted) || 0)));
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

    async clearWorkspaceData({ scopeId = null } = {}) {
        const scope = scopeId === null ? null : assertScopeId(scopeId);
        const database = await this.open();
        const transaction = database.transaction(STORES, 'readwrite');
        const done = transactionDone(transaction);
        const counts = { documents: 0, snapshots: 0, assets: 0, jobs: 0, metadata: 0 };
        let scopes = new Set();
        for (const name of STORES) {
            const objectStore = transaction.objectStore(name);
            const keys = await requestResult(objectStore.getAllKeys());
            const values = await requestResult(objectStore.getAll());
            for (let index = 0; index < keys.length; index += 1) {
                const key = keys[index];
                const value = values[index];
                const belongs = scope === null
                    || (name === 'documents' ? String(key) === scope : String(key).startsWith(scope + ':'));
                if (!belongs) continue;
                counts[name] += 1;
                const owner = name === 'documents' ? String(key)
                    : String(value?.scopeId || String(key).split(':', 1)[0]);
                if (owner) scopes.add(owner);
                objectStore.delete(key);
            }
        }
        await done;
        return {
            scopeId: scope,
            scopeCount: scope === null ? scopes.size : (Object.values(counts).some(Boolean) ? 1 : 0),
            counts,
            total: Object.values(counts).reduce((sum, count) => sum + count, 0),
        };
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
