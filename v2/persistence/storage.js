import { ErrorCodes, NexusError } from '../core/errors.js';
import { deepClone, isPlainObject } from '../core/validation.js';

export function assertStorageAdapter(adapter, label = 'storage adapter') {
    if (!adapter || typeof adapter.read !== 'function' || typeof adapter.write !== 'function') {
        throw new NexusError(`${label} must implement read() and write()`, { code: ErrorCodes.VALIDATION_ERROR });
    }
    return adapter;
}

export class MemoryStorageAdapter {
    constructor(initial = {}) {
        this._data = new Map();
        if (isPlainObject(initial)) {
            for (const [key, value] of Object.entries(initial)) this._data.set(key, deepClone(value));
        }
    }

    async read(key) {
        if (key === undefined) return deepClone(Object.fromEntries(this._data.entries()));
        return this._data.has(key) ? deepClone(this._data.get(key)) : null;
    }

    async write(key, value) {
        if (key !== null && typeof key === 'object') {
            this._data.clear();
            for (const [entryKey, entryValue] of Object.entries(key)) this._data.set(entryKey, deepClone(entryValue));
            return;
        }
        this._data.set(key, deepClone(value));
    }

    async remove(key) {
        this._data.delete(key);
    }

    async keys() {
        return [...this._data.keys()];
    }

    async clear() {
        this._data.clear();
    }

    snapshot() {
        return Object.fromEntries([...this._data.entries()].map(([key, value]) => [key, deepClone(value)]));
    }
}

export class LocalStorageAdapter {
    constructor({ storage = globalThis.localStorage, prefix = 'nexusMemory:' } = {}) {
        this.storage = storage;
        this.prefix = prefix;
    }

    _requireStorage() {
        if (!this.storage || typeof this.storage.getItem !== 'function') {
            throw new NexusError('localStorage is not available', { code: ErrorCodes.STORAGE_ERROR });
        }
        return this.storage;
    }

    async read(key) {
        const storage = this._requireStorage();
        try {
            const raw = storage.getItem(`${this.prefix}${key}`);
            return raw === null ? null : JSON.parse(raw);
        } catch (error) {
            throw new NexusError(`Failed to read "${key}" from localStorage: ${error?.message || error}`, {
                code: ErrorCodes.STORAGE_ERROR,
                cause: error instanceof Error ? error : null,
            });
        }
    }

    async write(key, value) {
        const storage = this._requireStorage();
        try {
            storage.setItem(`${this.prefix}${key}`, JSON.stringify(value));
        } catch (error) {
            throw new NexusError(`Failed to write "${key}" to localStorage: ${error?.message || error}`, {
                code: ErrorCodes.STORAGE_ERROR,
                cause: error instanceof Error ? error : null,
            });
        }
    }

    async remove(key) {
        const storage = this._requireStorage();
        try {
            storage.removeItem(`${this.prefix}${key}`);
        } catch (error) {
            throw new NexusError(`Failed to remove "${key}" from localStorage: ${error?.message || error}`, {
                code: ErrorCodes.STORAGE_ERROR,
                cause: error instanceof Error ? error : null,
            });
        }
    }

    async keys() {
        const storage = this._requireStorage();
        const out = [];
        for (let i = 0; i < storage.length; i++) {
            const key = storage.key(i);
            if (typeof key === 'string' && key.startsWith(this.prefix)) out.push(key.slice(this.prefix.length));
        }
        return out;
    }
}

export function createMemoryStorage(initial = {}) {
    return new MemoryStorageAdapter(initial);
}
