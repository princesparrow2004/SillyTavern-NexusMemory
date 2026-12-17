function clone(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function makeRequest() {
    return { result: undefined, error: null, onsuccess: null, onerror: null };
}

function keyOf(value, keyPath) {
    if (Array.isArray(keyPath)) return keyPath.map(part => value?.[part]);
    return value?.[keyPath];
}

function matchesQuery(value, keyPath, query) {
    if (query === undefined) return true;
    const key = keyOf(value, keyPath);
    if (Array.isArray(key)) return JSON.stringify(key) === JSON.stringify(query);
    return key === query;
}

class FakeObjectStore {
    constructor(db, name, keyPath) {
        this.db = db;
        this.name = name;
        this.keyPath = keyPath;
        this.data = new Map();
        this.indexes = new Map();
    }

    createIndex(name, keyPath) {
        const index = { name, keyPath };
        this.indexes.set(name, index);
        return index;
    }

    _storeFor(tx) {
        const store = this;
        return {
            get(key) {
                const request = makeRequest();
                tx._pending++;
                queueMicrotask(() => {
                    request.result = store.data.has(key) ? clone(store.data.get(key)) : undefined;
                    request.onsuccess?.();
                    tx._settle();
                });
                return request;
            },
            put(value) {
                const request = makeRequest();
                tx._pending++;
                if (tx.factory.failNextWrite) {
                    tx.factory.failNextWrite = false;
                    const error = new Error('simulated IndexedDB write failure');
                    request.error = error;
                    tx.abort(error);
                    queueMicrotask(() => {
                        request.onerror?.();
                        tx._settle();
                    });
                    return request;
                }
                const key = keyOf(value, store.keyPath);
                store.data.set(key, clone(value));
                queueMicrotask(() => {
                    request.result = key;
                    request.onsuccess?.();
                    tx._settle();
                });
                return request;
            },
            delete(key) {
                const request = makeRequest();
                tx._pending++;
                queueMicrotask(() => {
                    store.data.delete(key);
                    request.result = undefined;
                    request.onsuccess?.();
                    tx._settle();
                });
                return request;
            },
            getAll() {
                const request = makeRequest();
                tx._pending++;
                queueMicrotask(() => {
                    request.result = [...store.data.values()].map(clone);
                    request.onsuccess?.();
                    tx._settle();
                });
                return request;
            },
            getAllKeys() {
                const request = makeRequest();
                tx._pending++;
                queueMicrotask(() => {
                    request.result = [...store.data.keys()];
                    request.onsuccess?.();
                    tx._settle();
                });
                return request;
            },
            clear() {
                const request = makeRequest();
                tx._pending++;
                queueMicrotask(() => {
                    store.data.clear();
                    request.onsuccess?.();
                    tx._settle();
                });
                return request;
            },
            index(name) {
                const index = store.indexes.get(name);
                if (!index) throw new Error(`Index "${name}" not found`);
                return {
                    getAll(query) {
                        const request = makeRequest();
                        tx._pending++;
                        queueMicrotask(() => {
                            request.result = [...store.data.values()]
                                .filter(value => matchesQuery(value, index.keyPath, query))
                                .map(clone);
                            request.onsuccess?.();
                            tx._settle();
                        });
                        return request;
                    },
                };
            },
        };
    }
}

class FakeTransaction {
    constructor(db, storeNames, mode, factory) {
        this.db = db;
        this.storeNames = storeNames;
        this.mode = mode;
        this.factory = factory;
        this._pending = 0;
        this._aborted = false;
        this._completed = false;
        this.error = null;
        this.oncomplete = null;
        this.onerror = null;
        this.onabort = null;
        this._completeTimer = null;
    }

    objectStore(name) {
        if (!this.storeNames.includes(name)) throw new Error(`Store "${name}" not in transaction`);
        const store = this.db._stores.get(name);
        if (!store) throw new Error(`Store "${name}" not found`);
        return store._storeFor(this);
    }

    _settle() {
        this._pending = Math.max(0, this._pending - 1);
        if (this._pending === 0 && !this._aborted && !this._completed) {
            if (this._completeTimer) clearTimeout(this._completeTimer);
            this._completeTimer = setTimeout(() => {
                if (this._aborted || this._completed) return;
                this._completed = true;
                this.oncomplete?.();
            }, 0);
        }
    }

    abort(error = new Error('transaction aborted')) {
        if (this._aborted || this._completed) return;
        this._aborted = true;
        this.error = error;
        if (this._completeTimer) clearTimeout(this._completeTimer);
        setTimeout(() => {
            this.onabort?.();
        }, 0);
    }
}

class FakeDatabase {
    constructor(name, version, factory) {
        this.name = name;
        this.version = version;
        this.factory = factory;
        this._stores = new Map();
        this.objectStoreNames = {
            contains: name => this._stores.has(name),
        };
    }

    createObjectStore(name, { keyPath } = {}) {
        const store = new FakeObjectStore(this, name, keyPath || 'key');
        this._stores.set(name, store);
        return store;
    }

    transaction(storeNames, mode = 'readonly') {
        const names = Array.isArray(storeNames) ? storeNames : [storeNames];
        for (const name of names) {
            if (!this._stores.has(name)) throw new Error(`Object store "${name}" not found`);
        }
        return new FakeTransaction(this, names, mode, this.factory);
    }

    close() {}
}

export function createFakeIndexedDBFactory() {
    const databases = new Map();
    const factory = {
        failNextWrite: false,
        open(name, version = 1) {
            const request = makeRequest();
            setTimeout(() => {
                let db = databases.get(name);
                const needsUpgrade = !db || db.version < version;
                if (!db) {
                    db = new FakeDatabase(name, version, factory);
                    databases.set(name, db);
                }
                request.result = db;
                if (needsUpgrade) {
                    db.version = version;
                    request.onupgradeneeded?.({ oldVersion: 0, newVersion: version });
                }
                request.onsuccess?.();
            }, 0);
            return request;
        },
        deleteDatabase(name) {
            const request = makeRequest();
            setTimeout(() => {
                databases.delete(name);
                request.onsuccess?.();
            }, 0);
            return request;
        },
        getDatabase(name) {
            return databases.get(name) || null;
        },
        getStoreData(name, storeName) {
            const db = databases.get(name);
            const store = db?._stores.get(storeName);
            return store ? [...store.data.values()].map(clone) : [];
        },
        setStoreData(name, storeName, values) {
            const db = databases.get(name);
            const store = db?._stores.get(storeName);
            if (!store) throw new Error(`Store "${storeName}" not found`);
            store.data.clear();
            for (const value of values) store.data.set(keyOf(value, store.keyPath), clone(value));
        },
    };
    return factory;
}
