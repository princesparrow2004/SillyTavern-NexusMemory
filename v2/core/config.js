import { ErrorCodes, NexusError, toNexusError } from './errors.js';
import { createLogger } from './logger.js';
import { deepClone, deepMerge, getByPath, isPlainObject, setByPath, validateSchema } from './validation.js';

export class ConfigStore {
    constructor({
        defaults = {},
        schema = null,
        storage = null,
        namespace = 'nexusMemory',
        logger = createLogger({ name: 'nexus:config', level: 'silent' }),
        migrations = [],
        strict = false,
    } = {}) {
        this.defaults = deepClone(defaults);
        this.schema = schema;
        this.storage = storage;
        this.namespace = namespace;
        this.logger = logger;
        this.migrations = Array.isArray(migrations) ? [...migrations] : [];
        this.strict = Boolean(strict);
        this._state = deepClone(defaults);
        this._loaded = false;
        this._listeners = new Set();
    }

    get namespaceName() {
        return this.namespace;
    }

    isLoaded() {
        return this._loaded;
    }

    _validate(candidate) {
        if (!this.schema) return { ok: true, value: deepClone(candidate), errors: [] };
        return validateSchema(this.schema, candidate);
    }

    _applyMigrations(state) {
        let current = deepClone(state);
        let version = Number(current.version ?? this.defaults.version ?? 1);
        const migrations = [...this.migrations].sort((a, b) => Number(a.to) - Number(b.to));
        let guard = 0;
        while (guard++ < 100) {
            const migration = migrations.find(item => Number(item.from) === version);
            if (!migration) break;
            if (typeof migration.migrate !== 'function') {
                throw new NexusError(`Migration ${migration.from}->${migration.to} is not a function`, { code: ErrorCodes.CONFIG_ERROR });
            }
            try {
                const migrated = migration.migrate(deepClone(current));
                if (!isPlainObject(migrated)) throw new Error('Migration must return an object');
                current = migrated;
                current.version = Number(migration.to);
                version = Number(migration.to);
            } catch (error) {
                throw new NexusError(`Configuration migration ${migration.from}->${migration.to} failed: ${error?.message || error}`, {
                    code: ErrorCodes.CONFIG_ERROR,
                    cause: error instanceof Error ? error : null,
                });
            }
        }
        return current;
    }

    async load() {
        let raw = null;
        if (this.storage && typeof this.storage.read === 'function') {
            try {
                raw = await this.storage.read();
            } catch (error) {
                const wrapped = toNexusError(error, { code: ErrorCodes.CONFIG_ERROR });
                this.logger.warn('Failed to read persisted configuration; using defaults', { error: wrapped });
                if (this.strict) throw wrapped;
                raw = null;
            }
        }
        if (typeof raw === 'string') {
            try {
                raw = JSON.parse(raw);
            } catch (error) {
                this.logger.warn('Persisted configuration is not valid JSON; using defaults', { error });
                raw = null;
            }
        }
        let merged = deepMerge(this.defaults, isPlainObject(raw) ? raw : {});
        try {
            merged = this._applyMigrations(merged);
        } catch (error) {
            if (this.strict) throw error;
            this.logger.warn('Configuration migration failed; using defaults', { error });
            merged = deepClone(this.defaults);
        }
        let result = this._validate(merged);
        if (!result.ok) {
            const wrapped = new NexusError('Persisted configuration failed validation', {
                code: ErrorCodes.CONFIG_ERROR,
                details: { errors: result.errors },
                recoverable: true,
            });
            if (this.strict) throw wrapped;
            this.logger.warn('Persisted configuration failed validation; using defaults', { errors: result.errors });
            result = this._validate(deepClone(this.defaults));
            if (!result.ok) {
                throw new NexusError('Default configuration failed validation', {
                    code: ErrorCodes.CONFIG_ERROR,
                    details: { errors: result.errors },
                });
            }
        }
        this._state = result.value;
        this._loaded = true;
        this._notify('load');
        return this.get();
    }

    get(path) {
        if (path === undefined || path === null || path === '') return deepClone(this._state);
        return deepClone(getByPath(this._state, path));
    }

    set(path, value) {
        const candidate = deepClone(this._state);
        setByPath(candidate, path, deepClone(value));
        const result = this._validate(candidate);
        if (!result.ok) {
            throw new NexusError(`Invalid configuration value for "${path}"`, {
                code: ErrorCodes.CONFIG_ERROR,
                details: { errors: result.errors },
            });
        }
        this._state = result.value;
        this._notify('set');
        return this.get(path);
    }

    update(patch) {
        if (!isPlainObject(patch)) throw new NexusError('Configuration patch must be an object', { code: ErrorCodes.VALIDATION_ERROR });
        const candidate = deepMerge(this._state, patch);
        const result = this._validate(candidate);
        if (!result.ok) {
            throw new NexusError('Invalid configuration update', {
                code: ErrorCodes.CONFIG_ERROR,
                details: { errors: result.errors },
            });
        }
        this._state = result.value;
        this._notify('update');
        return this.get();
    }

    reset() {
        const result = this._validate(deepClone(this.defaults));
        if (!result.ok) {
            throw new NexusError('Default configuration failed validation', {
                code: ErrorCodes.CONFIG_ERROR,
                details: { errors: result.errors },
            });
        }
        this._state = result.value;
        this._notify('reset');
        return this.get();
    }

    validate() {
        return this._validate(this._state);
    }

    async save() {
        const result = this._validate(this._state);
        if (!result.ok) {
            throw new NexusError('Configuration failed validation before save', {
                code: ErrorCodes.CONFIG_ERROR,
                details: { errors: result.errors },
            });
        }
        this._state = result.value;
        if (this.storage && typeof this.storage.write === 'function') {
            try {
                await this.storage.write(this.get());
            } catch (error) {
                throw toNexusError(error, { code: ErrorCodes.CONFIG_ERROR });
            }
        }
        return this.get();
    }

    subscribe(listener) {
        if (typeof listener !== 'function') throw new NexusError('Config listener must be a function', { code: ErrorCodes.VALIDATION_ERROR });
        this._listeners.add(listener);
        return () => this._listeners.delete(listener);
    }

    _notify(reason) {
        for (const listener of [...this._listeners]) {
            try {
                listener({ state: this.get(), reason });
            } catch (error) {
                this.logger.error('Configuration listener failed', { error });
            }
        }
    }
}

export function createConfigStore(options = {}) {
    return new ConfigStore(options);
}
