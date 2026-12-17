import { ErrorCodes, NexusError } from '../core/errors.js';
import { createLogger } from '../core/logger.js';
import { deepClone, isPlainObject } from '../core/validation.js';
import { assertStorageAdapter, MemoryStorageAdapter } from '../persistence/storage.js';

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

function emptyState() {
    return { version: 1, jobs: {}, order: [], updatedAt: null };
}

function normalizeState(raw, { now = Date.now(), recoverRunning = true } = {}) {
    const state = isPlainObject(raw) ? deepClone(raw) : emptyState();
    if (!isPlainObject(state.jobs)) state.jobs = {};
    if (!Array.isArray(state.order)) state.order = Object.keys(state.jobs);
    state.version = 1;
    for (const [id, job] of Object.entries(state.jobs)) {
        if (!isPlainObject(job)) {
            delete state.jobs[id];
            continue;
        }
        if (!job.id) job.id = id;
        if (!Array.isArray(state.order) || !state.order.includes(id)) state.order.push(id);
        if (job.status === 'running' && recoverRunning) {
            job.status = 'queued';
            job.nextRunAt = now;
            job.lastError = 'Recovered after interrupted run';
            job.updatedAt = isoNow(now);
        }
    }
    state.order = state.order.filter(id => state.jobs[id]);
    return state;
}

export class JobStore {
    constructor({ adapter = new MemoryStorageAdapter(), namespace = 'nexusMemoryV2', logger = createLogger({ name: 'nexus:job-store', level: 'silent' }), clock = Date.now } = {}) {
        this.adapter = assertStorageAdapter(adapter, 'job store adapter');
        this.namespace = namespace;
        this.logger = logger;
        this.clock = clock;
    }

    _key() {
        return `${this.namespace}:jobs:state`;
    }

    _backupKey() {
        return `${this._key()}:backup`;
    }

    _envelope(state, now) {
        const normalized = normalizeState(state, { now, recoverRunning: false });
        return {
            format: 'nexus-jobs',
            version: 1,
            savedAt: isoNow(now),
            checksum: hashString(JSON.stringify(normalized)),
            state: normalized,
        };
    }

    _decode(raw, { now, recoverRunning }) {
        if (raw === null || raw === undefined) return { ok: true, state: emptyState() };
        let state = raw;
        if (isPlainObject(raw) && raw.format === 'nexus-jobs') {
            if (raw.version !== 1) return { ok: false, error: `Unsupported job storage version ${raw.version}` };
            if (!isPlainObject(raw.state)) return { ok: false, error: 'Job storage envelope is missing state' };
            const checksum = hashString(JSON.stringify(raw.state));
            if (raw.checksum && raw.checksum !== checksum) return { ok: false, error: 'Job storage checksum mismatch' };
            state = raw.state;
        }
        if (!isPlainObject(state)) return { ok: false, error: 'Job state must be an object' };
        return { ok: true, state: normalizeState(state, { now, recoverRunning }) };
    }

    async _readRaw(key) {
        try {
            return await this.adapter.read(key);
        } catch (error) {
            throw new NexusError(`Failed to read job storage: ${error?.message || error}`, { code: ErrorCodes.STORAGE_ERROR, cause: error instanceof Error ? error : null });
        }
    }

    async _writeRaw(key, value) {
        try {
            await this.adapter.write(key, value);
        } catch (error) {
            throw new NexusError(`Failed to write job storage: ${error?.message || error}`, { code: ErrorCodes.STORAGE_ERROR, cause: error instanceof Error ? error : null });
        }
    }

    async load({ now = this.clock(), recoverRunning = true, repair = true } = {}) {
        const primaryRaw = await this._readRaw(this._key());
        const primary = this._decode(primaryRaw, { now, recoverRunning });
        if (primary.ok) return primary.state;
        const backupRaw = await this._readRaw(this._backupKey());
        const backup = this._decode(backupRaw, { now, recoverRunning });
        if (backup.ok) {
            if (repair) {
                try {
                    await this._writeRaw(this._key(), this._envelope(backup.state, now));
                } catch (error) {
                    this.logger.warn('Failed to repair job state from backup', { error });
                }
            }
            return backup.state;
        }
        throw new NexusError('Job state is corrupt and no valid backup exists', {
            code: ErrorCodes.STORAGE_ERROR,
            details: { primaryError: primary.error, backupError: backup.error },
        });
    }

    async save(state, { now = this.clock() } = {}) {
        const envelope = this._envelope(state, now);
        const previousRaw = await this._readRaw(this._key());
        const previous = this._decode(previousRaw, { now, recoverRunning: false });
        if (previous.ok) {
            await this._writeRaw(this._backupKey(), this._envelope(previous.state, now));
        }
        try {
            await this._writeRaw(this._key(), envelope);
        } catch (error) {
            if (previous.ok) {
                try {
                    await this._writeRaw(this._key(), this._envelope(previous.state, now));
                } catch {
                    /* best effort restore */
                }
            }
            throw error;
        }
        return envelope.state;
    }

    async remove() {
        if (typeof this.adapter.remove === 'function') {
            await this.adapter.remove(this._key());
            await this.adapter.remove(this._backupKey());
        } else {
            await this._writeRaw(this._key(), null);
            await this._writeRaw(this._backupKey(), null);
        }
        return true;
    }
}
