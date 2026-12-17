import { ErrorCodes, NexusError } from '../core/errors.js';
import { createLogger } from '../core/logger.js';
import { deepClone, isPlainObject } from '../core/validation.js';

function isoNow(now) {
    const value = Number.isFinite(now) ? now : Date.now();
    return new Date(value).toISOString();
}

function requestToPromise(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error('IndexedDB request failed'));
    });
}

function prefixRange(prefix) {
    if (typeof globalThis.IDBKeyRange === 'function') {
        return globalThis.IDBKeyRange.bound(prefix, `${prefix}\uffff`);
    }
    return null;
}

export class IndexedDBAdapter {
    constructor({ dbName = 'nexusMemoryV2', version = 1, indexedDB = globalThis.indexedDB || null, logger = createLogger({ name: 'nexus:indexeddb', level: 'silent' }), clock = Date.now } = {}) {
        this.dbName = dbName;
        this.version = version;
        this.indexedDB = indexedDB;
        this.logger = logger;
        this.clock = clock;
        this._dbPromise = null;
    }

    _requireFactory() {
        if (!this.indexedDB || typeof this.indexedDB.open !== 'function') {
            throw new NexusError('IndexedDB is not available', { code: ErrorCodes.STORAGE_ERROR });
        }
        return this.indexedDB;
    }

    _upgrade(db) {
        if (!db.objectStoreNames.contains('state')) db.createObjectStore('state', { keyPath: 'key' });
        if (!db.objectStoreNames.contains('snapshots')) {
            const store = db.createObjectStore('snapshots', { keyPath: 'id' });
            store.createIndex('byChat', 'chatId', { unique: false });
            store.createIndex('byChatCreated', ['chatId', 'createdAt'], { unique: false });
        }
        if (!db.objectStoreNames.contains('indexes')) {
            const store = db.createObjectStore('indexes', { keyPath: 'key' });
            store.createIndex('byChatIndex', ['chatId', 'indexName'], { unique: false });
        }
        if (!db.objectStoreNames.contains('assets')) {
            const store = db.createObjectStore('assets', { keyPath: 'key' });
            store.createIndex('byChat', 'chatId', { unique: false });
        }
    }

    async open() {
        if (this._dbPromise) return this._dbPromise;
        const factory = this._requireFactory();
        this._dbPromise = new Promise((resolve, reject) => {
            let request;
            try {
                request = factory.open(this.dbName, this.version);
            } catch (error) {
                reject(new NexusError(`Failed to open IndexedDB: ${error?.message || error}`, { code: ErrorCodes.STORAGE_ERROR, cause: error instanceof Error ? error : null }));
                return;
            }
            request.onupgradeneeded = () => {
                try {
                    this._upgrade(request.result);
                } catch (error) {
                    reject(new NexusError(`Failed to upgrade IndexedDB: ${error?.message || error}`, { code: ErrorCodes.STORAGE_ERROR, cause: error instanceof Error ? error : null }));
                }
            };
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(new NexusError(`Failed to open IndexedDB: ${request.error?.message || 'unknown error'}`, { code: ErrorCodes.STORAGE_ERROR }));
            request.onblocked = () => reject(new NexusError('IndexedDB open blocked', { code: ErrorCodes.STORAGE_ERROR }));
        });
        return this._dbPromise;
    }

    async _tx(storeNames, mode, fn) {
        const db = await this.open();
        const names = Array.isArray(storeNames) ? storeNames : [storeNames];
        let tx;
        try {
            tx = db.transaction(names, mode);
        } catch (error) {
            throw new NexusError(`Failed to start IndexedDB transaction: ${error?.message || error}`, { code: ErrorCodes.STORAGE_ERROR, cause: error instanceof Error ? error : null });
        }
        const txDone = new Promise((resolve, reject) => {
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
            tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
        });
        const stores = names.map(name => tx.objectStore(name));
        let result;
        try {
            result = await Promise.resolve().then(() => fn(tx, ...stores));
        } catch (error) {
            try { tx.abort(); } catch { /* ignore */ }
            txDone.catch(() => {});
            throw new NexusError(`IndexedDB transaction failed: ${error?.message || error}`, { code: ErrorCodes.STORAGE_ERROR, cause: error instanceof Error ? error : null });
        }
        try {
            await txDone;
        } catch (error) {
            throw new NexusError(`IndexedDB transaction failed: ${error?.message || error}`, { code: ErrorCodes.STORAGE_ERROR, cause: error instanceof Error ? error : null });
        }
        return result;
    }

    async _getAllByPrefix(store, prefix) {
        const range = prefixRange(prefix);
        if (range) return requestToPromise(store.getAll(range));
        const all = await requestToPromise(store.getAll());
        return all.filter(item => typeof item?.key === 'string' && item.key.startsWith(prefix));
    }

    async read(key) {
        return this._tx(['state'], 'readonly', async (_tx, state) => {
            const record = await requestToPromise(state.get(key));
            return record ? deepClone(record.value) : null;
        });
    }

    async write(key, value) {
        return this._tx(['state'], 'readwrite', async (_tx, state) => {
            await requestToPromise(state.put({ key, value: deepClone(value), updatedAt: isoNow(this.clock()) }));
            return true;
        });
    }

    async remove(key) {
        return this._tx(['state'], 'readwrite', async (_tx, state) => {
            await requestToPromise(state.delete(key));
            return true;
        });
    }

    async keys() {
        return this._tx(['state'], 'readonly', async (_tx, state) => requestToPromise(state.getAllKeys()));
    }

    async putState(key, value) {
        return this.write(key, value);
    }

    async getState(key) {
        return this.read(key);
    }

    async deleteState(key) {
        return this.remove(key);
    }

    async listState(prefix = '') {
        return this._tx(['state'], 'readonly', async (_tx, state) => {
            const records = await this._getAllByPrefix(state, prefix);
            return records.map(record => ({ key: record.key, value: deepClone(record.value), updatedAt: record.updatedAt || null }));
        });
    }

    async putSnapshot(snapshot) {
        if (!isPlainObject(snapshot) || !snapshot.id || !snapshot.chatId) throw new NexusError('Snapshot requires id and chatId', { code: ErrorCodes.VALIDATION_ERROR });
        return this._tx(['snapshots'], 'readwrite', async (_tx, snapshots) => {
            await requestToPromise(snapshots.put(deepClone(snapshot)));
            return true;
        });
    }

    async getSnapshot(id) {
        return this._tx(['snapshots'], 'readonly', async (_tx, snapshots) => {
            const record = await requestToPromise(snapshots.get(id));
            return record ? deepClone(record) : null;
        });
    }

    async listSnapshots(chatId) {
        return this._tx(['snapshots'], 'readonly', async (_tx, snapshots) => {
            let records;
            if (typeof snapshots.index === 'function') {
                const index = snapshots.index('byChat');
                records = await requestToPromise(index.getAll(chatId));
            } else {
                records = (await requestToPromise(snapshots.getAll())).filter(item => item.chatId === chatId);
            }
            return records.map(record => deepClone(record)).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
        });
    }

    async deleteSnapshot(id) {
        return this._tx(['snapshots'], 'readwrite', async (_tx, snapshots) => {
            await requestToPromise(snapshots.delete(id));
            return true;
        });
    }

    async putIndex(entry) {
        if (!isPlainObject(entry) || !entry.key || !entry.chatId || !entry.indexName) throw new NexusError('Index entry requires key, chatId and indexName', { code: ErrorCodes.VALIDATION_ERROR });
        return this._tx(['indexes'], 'readwrite', async (_tx, indexes) => {
            await requestToPromise(indexes.put(deepClone(entry)));
            return true;
        });
    }

    async getIndex(key) {
        return this._tx(['indexes'], 'readonly', async (_tx, indexes) => {
            const record = await requestToPromise(indexes.get(key));
            return record ? deepClone(record) : null;
        });
    }

    async deleteIndex(key) {
        return this._tx(['indexes'], 'readwrite', async (_tx, indexes) => {
            await requestToPromise(indexes.delete(key));
            return true;
        });
    }

    async putAsset(asset) {
        if (!isPlainObject(asset) || !asset.key || !asset.chatId) throw new NexusError('Asset requires key and chatId', { code: ErrorCodes.VALIDATION_ERROR });
        return this._tx(['assets'], 'readwrite', async (_tx, assets) => {
            await requestToPromise(assets.put(deepClone(asset)));
            return true;
        });
    }

    async getAsset(key) {
        return this._tx(['assets'], 'readonly', async (_tx, assets) => {
            const record = await requestToPromise(assets.get(key));
            return record ? deepClone(record) : null;
        });
    }

    async deleteAsset(key) {
        return this._tx(['assets'], 'readwrite', async (_tx, assets) => {
            await requestToPromise(assets.delete(key));
            return true;
        });
    }

    async listAssets(chatId) {
        return this._tx(['assets'], 'readonly', async (_tx, assets) => {
            let records;
            if (typeof assets.index === 'function') {
                const index = assets.index('byChat');
                records = await requestToPromise(index.getAll(chatId));
            } else {
                records = (await requestToPromise(assets.getAll())).filter(item => item.chatId === chatId);
            }
            return records.map(record => deepClone(record));
        });
    }

    async listAssetMetadata(chatId) {
        return this._tx(['assets'], 'readonly', async (_tx, assets) => {
            let records;
            if (typeof assets.index === 'function') {
                records = await requestToPromise(assets.index('byChat').getAll(chatId));
            } else {
                records = (await requestToPromise(assets.getAll())).filter(item => item.chatId === chatId);
            }
            return records.map(record => {
                const { data, ...metadata } = record;
                return deepClone(metadata);
            });
        });
    }

    async writeHybridState({ chatId, extensions = {}, summary = null, index = null, snapshot = null }) {
        return this._tx(['state', 'indexes', 'snapshots'], 'readwrite', async (_tx, state, indexes, snapshots) => {
            const now = isoNow(this.clock());
            for (const [key, value] of Object.entries(extensions)) {
                await requestToPromise(state.put({ key: `chat:${chatId}:ext:${key}`, value: deepClone(value), updatedAt: now }));
            }
            if (summary) {
                await requestToPromise(state.put({ key: `chat:${chatId}:summary`, value: deepClone(summary), updatedAt: now }));
            }
            if (index) {
                await requestToPromise(indexes.put({ key: `chat:${chatId}:records`, chatId, indexName: 'records', value: deepClone(index), updatedAt: now }));
            }
            if (snapshot) {
                await requestToPromise(snapshots.put(deepClone(snapshot)));
            }
            return true;
        });
    }

    async readHybridState(chatId) {
        return this._tx(['state', 'indexes', 'snapshots'], 'readonly', async (_tx, state, indexes, snapshots) => {
            const summaryRecord = await requestToPromise(state.get(`chat:${chatId}:summary`));
            const extensionRecords = await this._getAllByPrefix(state, `chat:${chatId}:ext:`);
            const extensions = {};
            for (const record of extensionRecords) {
                extensions[record.key.slice(`chat:${chatId}:ext:`.length)] = deepClone(record.value);
            }
            const indexRecord = await requestToPromise(indexes.get(`chat:${chatId}:records`));
            let snapshotRecords = [];
            if (typeof snapshots.index === 'function') {
                const index = snapshots.index('byChat');
                snapshotRecords = await requestToPromise(index.getAll(chatId));
            } else {
                snapshotRecords = (await requestToPromise(snapshots.getAll())).filter(item => item.chatId === chatId);
            }
            snapshotRecords.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
            return {
                summary: summaryRecord ? deepClone(summaryRecord.value) : null,
                extensions,
                index: indexRecord ? deepClone(indexRecord.value) : null,
                latestSnapshot: snapshotRecords.length ? deepClone(snapshotRecords[0]) : null,
            };
        });
    }

    async deleteChatData(chatId) {
        return this._tx(['state', 'indexes', 'snapshots', 'assets'], 'readwrite', async (_tx, state, indexes, snapshots, assets) => {
            const stateRecords = await this._getAllByPrefix(state, `chat:${chatId}:`);
            for (const record of stateRecords) await requestToPromise(state.delete(record.key));
            await requestToPromise(indexes.delete(`chat:${chatId}:records`));
            let snapshotRecords = [];
            if (typeof snapshots.index === 'function') {
                snapshotRecords = await requestToPromise(snapshots.index('byChat').getAll(chatId));
            } else {
                snapshotRecords = (await requestToPromise(snapshots.getAll())).filter(item => item.chatId === chatId);
            }
            for (const record of snapshotRecords) await requestToPromise(snapshots.delete(record.id));
            let assetRecords = [];
            if (typeof assets.index === 'function') {
                assetRecords = await requestToPromise(assets.index('byChat').getAll(chatId));
            } else {
                assetRecords = (await requestToPromise(assets.getAll())).filter(item => item.chatId === chatId);
            }
            for (const record of assetRecords) await requestToPromise(assets.delete(record.key));
            return true;
        });
    }

    async close() {
        if (!this._dbPromise) return;
        try {
            const db = await this._dbPromise;
            if (db && typeof db.close === 'function') db.close();
        } catch {
            /* ignore */
        }
        this._dbPromise = null;
    }
}

export function createIndexedDBAdapter(options = {}) {
    return new IndexedDBAdapter(options);
}
