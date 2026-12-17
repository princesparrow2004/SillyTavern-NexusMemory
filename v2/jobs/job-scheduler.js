import { ErrorCodes, NexusError } from '../core/errors.js';
import { defineModule } from '../core/module.js';
import { createLogger } from '../core/logger.js';
import { createEventBus } from '../core/events.js';
import { AsyncOperationManager } from '../core/async.js';
import { deepClone, isPlainObject } from '../core/validation.js';
import { MemoryStorageAdapter } from '../persistence/storage.js';
import { JobStore } from './job-store.js';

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

const TERMINAL_STATUSES = new Set(['completed', 'failed', 'cancelled']);

export class JobScheduler {
    constructor({
        adapter = new MemoryStorageAdapter(),
        namespace = 'nexusMemoryV2',
        logger = createLogger({ name: 'nexus:jobs', level: 'silent' }),
        events = createEventBus({ logger }),
        async = new AsyncOperationManager({ logger }),
        clock = Date.now,
        concurrency = 1,
        maxRetries = 3,
        retryDelayMs = 1000,
        maxBackoffMs = 30000,
        jobTimeoutMs = 0,
        maxCompletedJobs = 200,
        defaultDebounceMs = 15000,
    } = {}) {
        this.logger = logger;
        this.events = events;
        this.async = async;
        this.clock = clock;
        this.concurrency = Math.max(1, Number.isInteger(concurrency) ? concurrency : 1);
        this.defaultMaxRetries = Math.max(0, Number.isInteger(maxRetries) ? maxRetries : 3);
        this.retryDelayMs = Math.max(0, Number.isFinite(retryDelayMs) ? retryDelayMs : 1000);
        this.maxBackoffMs = Math.max(this.retryDelayMs, Number.isFinite(maxBackoffMs) ? maxBackoffMs : 30000);
        this.jobTimeoutMs = Math.max(0, Number.isFinite(jobTimeoutMs) ? jobTimeoutMs : 0);
        this.maxCompletedJobs = Math.max(1, Number.isInteger(maxCompletedJobs) ? maxCompletedJobs : 200);
        this.defaultDebounceMs = Math.max(0, Number.isFinite(defaultDebounceMs) ? defaultDebounceMs : 15000);
        this.store = new JobStore({ adapter, namespace, logger, clock });
        this._handlers = new Map();
        this._state = { version: 1, jobs: {}, order: [], updatedAt: null };
        this._loaded = false;
        this._started = false;
        this._stopping = false;
        this._draining = false;
        this._drainTimer = null;
        this._drainAt = 0;
        this._running = new Map();
        this._jobWaiters = new Map();
        this._idleWaiters = new Set();
        this._missingHandlerNotified = new Set();
        this._scopeVersions = new Map();
        this._debounced = new Map();
        this._nextId = 1;
    }

    registerHandler(type, handler, { maxRetries = null, timeoutMs = null } = {}) {
        if (typeof type !== 'string' || !type.trim()) throw new NexusError('Job type is required', { code: ErrorCodes.VALIDATION_ERROR });
        if (typeof handler !== 'function') throw new NexusError('Job handler must be a function', { code: ErrorCodes.VALIDATION_ERROR });
        this._handlers.set(type, {
            handler,
            maxRetries: Number.isInteger(maxRetries) ? Math.max(0, maxRetries) : null,
            timeoutMs: Number.isFinite(timeoutMs) ? Math.max(0, timeoutMs) : null,
        });
        return () => this.unregisterHandler(type);
    }

    unregisterHandler(type) {
        return this._handlers.delete(type);
    }

    listHandlers() {
        return [...this._handlers.keys()];
    }

    getScopeVersion(scopeKey) {
        if (!scopeKey) return 0;
        return this._scopeVersions.get(String(scopeKey)) || 0;
    }

    bumpScope(scopeKey) {
        if (!scopeKey) return 0;
        const key = String(scopeKey);
        const next = this.getScopeVersion(key) + 1;
        this._scopeVersions.set(key, next);
        return next;
    }

    _isStale(job) {
        if (!job || job.scopeVersion === null || job.scopeVersion === undefined || !job.scopeKey) return false;
        return job.scopeVersion !== this.getScopeVersion(job.scopeKey);
    }

    async _ensureLoaded({ recoverRunning = true } = {}) {
        if (this._loaded) return this._state;
        this._state = await this.store.load({ now: this.clock(), recoverRunning });
        this._loaded = true;
        return this._state;
    }

    async _persist() {
        try {
            this._state.updatedAt = isoNow(this.clock());
            await this.store.save(this._state, { now: this.clock() });
        } catch (error) {
            this.logger.error('Failed to persist job state', { error });
            await this._emit('jobs:persist:error', { error });
        }
    }

    async _emit(event, payload) {
        try {
            await this.events.emit(event, payload);
        } catch (error) {
            this.logger.error(`Failed to emit job event "${event}"`, { error });
        }
    }

    _backoff(attempts) {
        const exponent = Math.max(0, attempts - 1);
        return Math.min(this.maxBackoffMs, this.retryDelayMs * (2 ** exponent));
    }

    _isTerminal(job) {
        return TERMINAL_STATUSES.has(job?.status);
    }

    _isIdle() {
        if (this._running.size > 0) return false;
        if (this._debounced.size > 0) return false;
        for (const job of Object.values(this._state.jobs)) {
            if ((job.status === 'queued' || job.status === 'retrying') && this._handlers.has(job.type)) return false;
        }
        return true;
    }

    _notifyJob(job) {
        if (this._isTerminal(job)) {
            const waiters = this._jobWaiters.get(job.id);
            if (waiters) {
                this._jobWaiters.delete(job.id);
                for (const waiter of waiters) waiter.resolve(deepClone(job));
            }
        }
        if (this._isIdle()) {
            const waiters = [...this._idleWaiters];
            this._idleWaiters.clear();
            for (const waiter of waiters) waiter.resolve();
        }
    }

    _pruneCompleted() {
        const terminal = Object.values(this._state.jobs)
            .filter(job => this._isTerminal(job))
            .sort((a, b) => String(a.completedAt || a.updatedAt || '').localeCompare(String(b.completedAt || b.updatedAt || '')));
        let removed = 0;
        while (terminal.length > this.maxCompletedJobs) {
            const job = terminal.shift();
            delete this._state.jobs[job.id];
            removed++;
        }
        if (removed) this._state.order = this._state.order.filter(id => this._state.jobs[id]);
        return removed;
    }

    async start() {
        if (this._started) return this;
        await this._ensureLoaded({ recoverRunning: true });
        this._started = true;
        this._stopping = false;
        await this._emit('jobs:started', { handlers: this.listHandlers() });
        this._scheduleDrain(0);
        return this;
    }

    async stop({ abortRunning = true, drain = false } = {}) {
        if (!this._started) return this;
        if (drain) {
            try {
                await this.waitForIdle();
            } catch {
                /* continue stopping */
            }
        }
        this._stopping = true;
        if (this._drainTimer) {
            clearTimeout(this._drainTimer);
            this._drainTimer = null;
        }
        this.clearDebounceTimers();
        if (abortRunning) {
            for (const record of this._running.values()) {
                try { record.controller.abort('scheduler stopped'); } catch { /* ignore */ }
            }
        }
        this._started = false;
        this._stopping = false;
        await this._persist();
        await this._emit('jobs:stopped', {});
        return this;
    }

    async cleanup({ cancelAll = true, reason = 'cleanup' } = {}) {
        await this._ensureLoaded({ recoverRunning: false });
        this.clearDebounceTimers();
        let cancelled = 0;
        if (cancelAll) {
            for (const job of Object.values(this._state.jobs)) {
                if (!['queued', 'running', 'retrying'].includes(job.status)) continue;
                if (job.status === 'running') {
                    job.cancelRequested = true;
                    job.lastError = reason;
                    job.updatedAt = isoNow(this.clock());
                    const running = this._running.get(job.id);
                    if (running?.controller) {
                        try { running.controller.abort(reason); } catch { /* ignore */ }
                    }
                } else {
                    job.status = 'cancelled';
                    job.lastError = reason;
                    job.completedAt = isoNow(this.clock());
                    job.updatedAt = job.completedAt;
                    this._notifyJob(job);
                }
                cancelled++;
            }
        }
        this._pruneCompleted();
        await this._persist();
        await this._emit('jobs:cleanup', { reason, cancelled });
        return { cancelled };
    }

    async reset() {
        await this._ensureLoaded({ recoverRunning: false });
        await this.cleanup({ cancelAll: true, reason: 'reset' });
        this._state = { version: 1, jobs: {}, order: [], updatedAt: isoNow(this.clock()) };
        this._scopeVersions.clear();
        this._missingHandlerNotified.clear();
        await this._persist();
        await this._emit('jobs:reset', {});
        return this.getStats();
    }

    async dispose() {
        await this.stop({ abortRunning: true });
        await this.cleanup({ cancelAll: true, reason: 'dispose' });
        this._handlers.clear();
        this._jobWaiters.clear();
        this._idleWaiters.clear();
    }

    async enqueue(type, payload = {}, options = {}) {
        if (typeof type !== 'string' || !type.trim()) throw new NexusError('Job type is required', { code: ErrorCodes.VALIDATION_ERROR });
        await this._ensureLoaded({ recoverRunning: true });
        const dedupeKey = typeof options.dedupeKey === 'string' && options.dedupeKey.trim() ? options.dedupeKey.trim() : null;
        if (dedupeKey) {
            const existing = Object.values(this._state.jobs).find(job => job.dedupeKey === dedupeKey && ['queued', 'running', 'retrying'].includes(job.status));
            if (existing) {
                await this._emit('jobs:deduped', { jobId: existing.id, dedupeKey });
                return deepClone(existing);
            }
        }
        const now = this.clock();
        const iso = isoNow(now);
        let id = typeof options.id === 'string' && options.id.trim() ? options.id.trim() : null;
        if (!id) {
            let candidate;
            do {
                candidate = `job_${hashString(`${type}|${dedupeKey || ''}|${now}|${this._nextId++}`)}`;
            } while (this._state.jobs[candidate]);
            id = candidate;
        } else if (this._state.jobs[id]) {
            throw new NexusError(`Job "${id}" already exists`, { code: ErrorCodes.ALREADY_REGISTERED, details: { jobId: id } });
        }
        const handlerRecord = this._handlers.get(type);
        const maxRetries = Number.isInteger(options.maxRetries)
            ? Math.max(0, options.maxRetries)
            : (handlerRecord?.maxRetries ?? this.defaultMaxRetries);
        const scopeKey = options.scopeKey !== undefined && options.scopeKey !== null
            ? String(options.scopeKey)
            : (payload?.chatId ? String(payload.chatId) : null);
        const job = {
            id,
            type,
            payload: deepClone(payload),
            status: 'queued',
            priority: Number.isFinite(options.priority) ? options.priority : 0,
            attempts: 0,
            maxRetries,
            createdAt: iso,
            updatedAt: iso,
            startedAt: null,
            completedAt: null,
            nextRunAt: now + Math.max(0, Number.isFinite(options.delayMs) ? options.delayMs : 0),
            lastError: null,
            result: null,
            dedupeKey,
            orderingKey: typeof options.orderingKey === 'string' && options.orderingKey.trim() ? options.orderingKey.trim() : null,
            scopeKey,
            scopeVersion: scopeKey ? this.getScopeVersion(scopeKey) : null,
            dependsOn: Array.isArray(options.dependsOn) ? [...new Set(options.dependsOn.filter(item => typeof item === 'string' && item))] : [],
            checkpoint: options.checkpoint === undefined ? null : deepClone(options.checkpoint),
            resumable: Boolean(options.resumable),
            progress: 0,
            cancelRequested: false,
            metadata: isPlainObject(options.metadata) ? deepClone(options.metadata) : {},
        };
        this._state.jobs[id] = job;
        this._state.order.push(id);
        await this._persist();
        await this._emit('jobs:enqueued', { jobId: id, type, priority: job.priority, orderingKey: job.orderingKey, scopeKey: job.scopeKey });
        if (this._started) this._scheduleDrain(0);
        return deepClone(job);
    }

    debounceJob(type, payload = {}, options = {}) {
        if (typeof type !== 'string' || !type.trim()) throw new NexusError('Job type is required', { code: ErrorCodes.VALIDATION_ERROR });
        const scopeKey = options.scopeKey !== undefined && options.scopeKey !== null
            ? String(options.scopeKey)
            : (payload?.chatId ? String(payload.chatId) : null);
        const key = typeof options.dedupeKey === 'string' && options.dedupeKey.trim()
            ? options.dedupeKey.trim()
            : `${type}:${scopeKey || ''}`;
        const delayMs = Math.max(0, Number.isFinite(options.delayMs) ? options.delayMs : this.defaultDebounceMs);
        const existing = this._debounced.get(key);
        if (existing?.timer) clearTimeout(existing.timer);
        const entry = {
            key,
            type,
            payload: deepClone(payload),
            options: { ...options, dedupeKey: key, scopeKey, orderingKey: options.orderingKey || key },
            scopeKey,
            delayMs,
            scheduledAt: this.clock(),
            timer: null,
        };
        entry.timer = setTimeout(() => {
            const pending = this._debounced.get(key);
            if (!pending || pending.timer !== entry.timer) return;
            this._debounced.delete(key);
            void this.enqueue(entry.type, entry.payload, entry.options).catch(error => this.logger.error('Debounced job enqueue failed', { error }));
        }, delayMs);
        this._debounced.set(key, entry);
        return { scheduled: true, key, delayMs, scopeKey };
    }

    cancelDebounced(key) {
        const entry = this._debounced.get(key);
        if (!entry) return false;
        if (entry.timer) clearTimeout(entry.timer);
        this._debounced.delete(key);
        return true;
    }

    flushDebounced(key) {
        const entry = this._debounced.get(key);
        if (!entry) return null;
        if (entry.timer) clearTimeout(entry.timer);
        this._debounced.delete(key);
        return this.enqueue(entry.type, entry.payload, entry.options);
    }

    clearDebounceTimers(scopeKey = null) {
        let cleared = 0;
        for (const [key, entry] of [...this._debounced.entries()]) {
            if (scopeKey && entry.scopeKey !== String(scopeKey)) continue;
            if (entry.timer) clearTimeout(entry.timer);
            this._debounced.delete(key);
            cleared++;
        }
        return cleared;
    }

    listDebounced() {
        return [...this._debounced.values()].map(entry => ({
            key: entry.key,
            type: entry.type,
            scopeKey: entry.scopeKey,
            delayMs: entry.delayMs,
            scheduledAt: entry.scheduledAt,
        }));
    }

    async handleChatChange(chatId, { cancel = true } = {}) {
        const id = String(chatId ?? '').trim();
        if (!id) return { cancelled: 0, clearedDebounced: 0 };
        await this._ensureLoaded({ recoverRunning: false });
        this.bumpScope(id);
        const clearedDebounced = this.clearDebounceTimers(id);
        let cancelled = 0;
        if (cancel) {
            for (const job of Object.values(this._state.jobs)) {
                if (!['queued', 'running', 'retrying'].includes(job.status)) continue;
                const matches = job.scopeKey === id || job.payload?.chatId === id;
                if (!matches) continue;
                if (job.status === 'running') {
                    job.cancelRequested = true;
                    job.lastError = 'chat changed';
                    job.updatedAt = isoNow(this.clock());
                    const running = this._running.get(job.id);
                    if (running?.controller) {
                        try { running.controller.abort('chat changed'); } catch { /* ignore */ }
                    }
                } else {
                    job.status = 'cancelled';
                    job.lastError = 'chat changed';
                    job.completedAt = isoNow(this.clock());
                    job.updatedAt = job.completedAt;
                    this._notifyJob(job);
                }
                cancelled++;
            }
        }
        this._pruneCompleted();
        await this._persist();
        await this._emit('jobs:chat-changed', { chatId: id, cancelled, clearedDebounced });
        return { cancelled, clearedDebounced };
    }

    async cancel(jobId, reason = 'cancelled') {
        await this._ensureLoaded({ recoverRunning: true });
        const job = this._state.jobs[jobId];
        if (!job) return null;
        if (this._isTerminal(job)) return deepClone(job);
        const now = this.clock();
        const iso = isoNow(now);
        if (job.status === 'running') {
            job.cancelRequested = true;
            job.lastError = String(reason);
            job.updatedAt = iso;
            const running = this._running.get(jobId);
            if (running?.controller) {
                try { running.controller.abort(reason); } catch { /* ignore */ }
            }
            await this._persist();
            return deepClone(job);
        }
        job.status = 'cancelled';
        job.completedAt = iso;
        job.updatedAt = iso;
        job.lastError = String(reason);
        this._pruneCompleted();
        await this._persist();
        await this._emit('jobs:cancelled', { jobId, reason });
        this._notifyJob(job);
        return deepClone(job);
    }

    async retry(jobId) {
        await this._ensureLoaded({ recoverRunning: true });
        const job = this._state.jobs[jobId];
        if (!job) return null;
        if (!['failed', 'cancelled'].includes(job.status)) return deepClone(job);
        const now = this.clock();
        job.status = 'queued';
        job.attempts = 0;
        job.nextRunAt = now;
        job.lastError = null;
        job.completedAt = null;
        job.cancelRequested = false;
        job.updatedAt = isoNow(now);
        if (job.scopeKey) job.scopeVersion = this.getScopeVersion(job.scopeKey);
        await this._persist();
        await this._emit('jobs:retried', { jobId });
        if (this._started) this._scheduleDrain(0);
        return deepClone(job);
    }

    getJob(jobId) {
        return deepClone(this._state.jobs[jobId] || null);
    }

    listJobs({ status = null, type = null, limit = null } = {}) {
        const jobs = this._state.order
            .map(id => this._state.jobs[id])
            .filter(job => job && (!status || job.status === status) && (!type || job.type === type));
        const limited = Number.isInteger(limit) && limit >= 0 ? jobs.slice(0, limit) : jobs;
        return limited.map(job => deepClone(job));
    }

    getStats() {
        const counts = { queued: 0, running: 0, retrying: 0, completed: 0, failed: 0, cancelled: 0 };
        for (const job of Object.values(this._state.jobs)) {
            if (Object.prototype.hasOwnProperty.call(counts, job.status)) counts[job.status]++;
        }
        return {
            started: this._started,
            total: Object.keys(this._state.jobs).length,
            ...counts,
            runningNow: this._running.size,
            debounced: this._debounced.size,
            handlers: this.listHandlers(),
        };
    }

    waitForJob(jobId, { timeoutMs = 0 } = {}) {
        const job = this._state.jobs[jobId];
        if (!job) return Promise.reject(new NexusError(`Job "${jobId}" was not found`, { code: ErrorCodes.VALIDATION_ERROR }));
        if (this._isTerminal(job)) return Promise.resolve(deepClone(job));
        return new Promise((resolve, reject) => {
            let timer = null;
            const waiter = {
                resolve: value => {
                    if (timer) clearTimeout(timer);
                    resolve(value);
                },
                reject: error => {
                    if (timer) clearTimeout(timer);
                    reject(error);
                },
            };
            const waiters = this._jobWaiters.get(jobId) || new Set();
            waiters.add(waiter);
            this._jobWaiters.set(jobId, waiters);
            if (timeoutMs > 0) {
                timer = setTimeout(() => {
                    waiters.delete(waiter);
                    if (!waiters.size) this._jobWaiters.delete(jobId);
                    reject(new NexusError(`Timed out waiting for job "${jobId}"`, { code: ErrorCodes.OPERATION_TIMEOUT }));
                }, timeoutMs);
            }
        });
    }

    waitForIdle({ timeoutMs = 0 } = {}) {
        if (this._isIdle()) return Promise.resolve();
        return new Promise((resolve, reject) => {
            let timer = null;
            const waiter = {
                resolve: () => {
                    if (timer) clearTimeout(timer);
                    resolve();
                },
            };
            this._idleWaiters.add(waiter);
            if (timeoutMs > 0) {
                timer = setTimeout(() => {
                    this._idleWaiters.delete(waiter);
                    reject(new NexusError('Timed out waiting for job scheduler idle', { code: ErrorCodes.OPERATION_TIMEOUT }));
                }, timeoutMs);
            }
        });
    }

    async recover() {
        this._state = await this.store.load({ now: this.clock(), recoverRunning: true });
        this._loaded = true;
        await this._persist();
        return this.getStats();
    }

    async clearCompleted({ olderThanMs = 0 } = {}) {
        await this._ensureLoaded({ recoverRunning: true });
        const cutoff = this.clock() - Math.max(0, Number.isFinite(olderThanMs) ? olderThanMs : 0);
        let removed = 0;
        for (const [id, job] of Object.entries(this._state.jobs)) {
            if (!this._isTerminal(job)) continue;
            const completedAt = job.completedAt ? Date.parse(job.completedAt) : 0;
            if (completedAt <= cutoff) {
                delete this._state.jobs[id];
                removed++;
            }
        }
        if (removed) {
            this._state.order = this._state.order.filter(id => this._state.jobs[id]);
            await this._persist();
        }
        return removed;
    }

    _scheduleDrain(delayMs = 0) {
        if (!this._started || this._stopping) return;
        const delay = Math.max(0, Number.isFinite(delayMs) ? delayMs : 0);
        if (delay <= 0) {
            if (this._drainTimer) clearTimeout(this._drainTimer);
            this._drainAt = this.clock();
            this._drainTimer = setTimeout(() => {
                this._drainTimer = null;
                void this._drain();
            }, 0);
            return;
        }
        const target = this.clock() + delay;
        if (this._drainTimer && this._drainAt <= target) return;
        if (this._drainTimer) clearTimeout(this._drainTimer);
        this._drainAt = target;
        this._drainTimer = setTimeout(() => {
            this._drainTimer = null;
            void this._drain();
        }, delay);
    }

    async _markJobTerminal(job, status, lastError, { emitEvent = null, reason = null } = {}) {
        const iso = isoNow(this.clock());
        job.status = status;
        job.lastError = lastError || null;
        job.completedAt = iso;
        job.updatedAt = iso;
        this._pruneCompleted();
        await this._persist();
        if (emitEvent) await this._emit(emitEvent, { jobId: job.id, type: job.type, reason: reason || lastError || status });
        this._notifyJob(job);
    }

    async _findNextJob() {
        const now = this.clock();
        const candidates = [];
        let nextFuture = null;
        const runningOrderingKeys = new Set();
        for (const runningId of this._running.keys()) {
            const runningJob = this._state.jobs[runningId];
            if (runningJob?.orderingKey) runningOrderingKeys.add(runningJob.orderingKey);
        }
        for (const id of this._state.order) {
            const job = this._state.jobs[id];
            if (!job || !['queued', 'retrying'].includes(job.status)) continue;
            if (!this._handlers.has(job.type)) {
                if (!this._missingHandlerNotified.has(job.id)) {
                    this._missingHandlerNotified.add(job.id);
                    void this._emit('jobs:handler-missing', { jobId: job.id, type: job.type });
                }
                continue;
            }
            if (this._isStale(job)) {
                await this._markJobTerminal(job, 'cancelled', 'stale scope version', { emitEvent: 'jobs:cancelled', reason: 'stale scope version' });
                continue;
            }
            if (Array.isArray(job.dependsOn) && job.dependsOn.length) {
                let waiting = false;
                let failedDependency = null;
                for (const depId of job.dependsOn) {
                    const dep = this._state.jobs[depId];
                    if (!dep) {
                        failedDependency = `missing dependency ${depId}`;
                        break;
                    }
                    if (dep.status === 'failed' || dep.status === 'cancelled') {
                        failedDependency = `dependency ${depId} ${dep.status}`;
                        break;
                    }
                    if (dep.status !== 'completed') {
                        waiting = true;
                        break;
                    }
                }
                if (failedDependency) {
                    await this._markJobTerminal(job, 'failed', failedDependency, { emitEvent: 'jobs:failed', reason: failedDependency });
                    continue;
                }
                if (waiting) continue;
            }
            if (job.orderingKey && runningOrderingKeys.has(job.orderingKey)) continue;
            if (job.nextRunAt > now) {
                if (nextFuture === null || job.nextRunAt < nextFuture) nextFuture = job.nextRunAt;
                continue;
            }
            candidates.push(job);
        }
        if (!candidates.length) {
            if (nextFuture !== null) this._scheduleDrain(Math.max(1, nextFuture - now));
            return null;
        }
        const orderIndex = new Map(this._state.order.map((id, index) => [id, index]));
        candidates.sort((a, b) => (b.priority - a.priority)
            || String(a.createdAt).localeCompare(String(b.createdAt))
            || (orderIndex.get(a.id) - orderIndex.get(b.id)));
        return candidates[0];
    }

    async _drain() {
        if (!this._started || this._stopping || this._draining) return;
        this._draining = true;
        try {
            while (this._started && !this._stopping && this._running.size < this.concurrency) {
                const job = await this._findNextJob();
                if (!job) break;
                await this._startJob(job);
            }
        } finally {
            this._draining = false;
            if (this._started && !this._stopping) {
                const now = this.clock();
                const runnable = Object.values(this._state.jobs).some(job => ['queued', 'retrying'].includes(job.status)
                    && this._handlers.has(job.type)
                    && job.nextRunAt <= now);
                if (runnable && this._running.size < this.concurrency) this._scheduleDrain(0);
            }
        }
    }

    async _startJob(job) {
        const controller = new AbortController();
        const record = { controller, promise: null };
        this._running.set(job.id, record);
        const now = this.clock();
        job.status = 'running';
        job.startedAt = isoNow(now);
        job.updatedAt = isoNow(now);
        job.attempts = (Number.isInteger(job.attempts) ? job.attempts : 0) + 1;
        job.cancelRequested = false;
        await this._persist();
        await this._emit('jobs:started', { jobId: job.id, type: job.type, attempt: job.attempts });
        record.promise = this._executeJob(job, controller).finally(() => {
            this._running.delete(job.id);
            this._notifyJob(job);
            this._scheduleDrain(0);
        });
    }

    async _executeJob(job, controller) {
        const handlerRecord = this._handlers.get(job.type);
        if (!handlerRecord) {
            await this._markJobTerminal(job, 'failed', `No handler registered for job type "${job.type}"`, { emitEvent: 'jobs:failed' });
            return;
        }
        if (this._isStale(job)) {
            await this._markJobTerminal(job, 'cancelled', 'stale scope version', { emitEvent: 'jobs:cancelled', reason: 'stale scope version' });
            return;
        }
        const timeoutMs = handlerRecord.timeoutMs ?? this.jobTimeoutMs;
        let timedOut = false;
        let timer = null;
        if (timeoutMs > 0) {
            timer = setTimeout(() => {
                timedOut = true;
                try { controller.abort(new NexusError(`Job timed out after ${timeoutMs}ms`, { code: ErrorCodes.OPERATION_TIMEOUT })); } catch { /* ignore */ }
            }, timeoutMs);
        }
        try {
            const result = await handlerRecord.handler({
                job: deepClone(job),
                payload: deepClone(job.payload),
                signal: controller.signal,
                logger: this.logger,
                scheduler: this,
                isStale: () => this._isStale(job),
                updateProgress: async progress => {
                    job.progress = progress;
                    job.updatedAt = isoNow(this.clock());
                    await this._persist();
                    await this._emit('jobs:progress', { jobId: job.id, progress });
                },
                updateCheckpoint: async checkpoint => {
                    job.checkpoint = deepClone(checkpoint);
                    job.updatedAt = isoNow(this.clock());
                    await this._persist();
                    await this._emit('jobs:checkpoint', { jobId: job.id, checkpoint: deepClone(checkpoint) });
                },
            });
            if (timer) clearTimeout(timer);
            if (job.cancelRequested) {
                await this._markJobTerminal(job, 'cancelled', job.lastError || 'cancelled', { emitEvent: 'jobs:cancelled', reason: job.lastError || 'cancelled' });
                return;
            }
            if (this._isStale(job)) {
                await this._markJobTerminal(job, 'cancelled', 'stale result discarded', { emitEvent: 'jobs:cancelled', reason: 'stale result discarded' });
                return;
            }
            job.status = 'completed';
            job.result = result === undefined ? null : deepClone(result);
            job.completedAt = isoNow(this.clock());
            job.updatedAt = job.completedAt;
            job.lastError = null;
            this._pruneCompleted();
            await this._persist();
            await this._emit('jobs:completed', { jobId: job.id, type: job.type, result: job.result });
            this._notifyJob(job);
        } catch (error) {
            if (timer) clearTimeout(timer);
            const now = this.clock();
            const iso = isoNow(now);
            if (job.cancelRequested || (controller.signal.aborted && !timedOut)) {
                await this._markJobTerminal(job, 'cancelled', job.lastError || 'cancelled', { emitEvent: 'jobs:cancelled', reason: job.lastError || 'cancelled' });
                return;
            }
            const message = timedOut
                ? `Job timed out after ${timeoutMs}ms`
                : (error instanceof Error ? error.message : String(error));
            job.lastError = message;
            job.updatedAt = iso;
            if (job.attempts <= job.maxRetries) {
                const delay = this._backoff(job.attempts);
                job.status = 'retrying';
                job.nextRunAt = now + delay;
                await this._persist();
                await this._emit('jobs:retrying', { jobId: job.id, type: job.type, attempt: job.attempts, delayMs: delay, error: message });
                this._scheduleDrain(delay);
            } else {
                await this._markJobTerminal(job, 'failed', message, { emitEvent: 'jobs:failed' });
            }
        }
    }
}

export function createJobsModule({
    adapter = new MemoryStorageAdapter(),
    namespace = 'nexusMemoryV2',
    concurrency = null,
    maxRetries = null,
    retryDelayMs = null,
    maxBackoffMs = null,
    jobTimeoutMs = null,
    maxCompletedJobs = null,
    defaultDebounceMs = null,
} = {}) {
    return defineModule({
        id: 'jobs.service',
        layer: 'persistence',
        version: '2.0.0',
        description: 'Persistent background job scheduler with retries, ordering, debounce, cancellation and recovery',
        provides: ['jobs.service'],
        init(ctx) {
            const config = ctx.config?.get('jobs') || {};
            const scheduler = new JobScheduler({
                adapter,
                namespace,
                logger: ctx.logger,
                events: ctx.events,
                async: ctx.async,
                clock: ctx.clock,
                concurrency: concurrency ?? config.concurrency ?? 1,
                maxRetries: maxRetries ?? config.maxRetries ?? 3,
                retryDelayMs: retryDelayMs ?? config.retryDelayMs ?? 1000,
                maxBackoffMs: maxBackoffMs ?? config.maxBackoffMs ?? 30000,
                jobTimeoutMs: jobTimeoutMs ?? config.jobTimeoutMs ?? 0,
                maxCompletedJobs: maxCompletedJobs ?? config.maxCompletedJobs ?? 200,
                defaultDebounceMs: defaultDebounceMs ?? config.wkwDebounceMs ?? 15000,
            });
            ctx.provide('jobs.service', scheduler);
        },
        async start(ctx) {
            await ctx.getService('jobs.service').start();
        },
        async stop(ctx) {
            if (ctx.hasService('jobs.service')) await ctx.getService('jobs.service').stop({ abortRunning: true });
        },
        async dispose(ctx) {
            if (ctx.hasService('jobs.service')) await ctx.getService('jobs.service').dispose();
        },
    });
}
