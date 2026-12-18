function positiveInteger(value, fallback, max) {
    const number = Math.trunc(Number(value));
    return Number.isFinite(number) && number > 0 ? Math.min(max, number) : fallback;
}

function nonNegativeInteger(value, fallback, max) {
    const number = Math.trunc(Number(value));
    return Number.isFinite(number) && number >= 0 ? Math.min(max, number) : fallback;
}

function withTimeout(promise, timeoutMs, type, signal = null) {
    let timer;
    let abortHandler;
    const guards = [new Promise((_, reject) => {
        timer = setTimeout(() => {
            const error = new Error('Job timed out: ' + type);
            error.code = 'JOB_TIMEOUT';
            reject(error);
        }, timeoutMs);
    })];
    if (signal) guards.push(new Promise((_, reject) => {
        abortHandler = () => {
            const error = new Error('Job was cancelled: ' + type);
            error.code = 'JOB_CANCELLED';
            reject(error);
        };
        if (signal.aborted) abortHandler();
        else signal.addEventListener('abort', abortHandler, { once: true });
    }));
    return Promise.race([promise, ...guards]).finally(() => {
        clearTimeout(timer);
        if (signal && abortHandler) signal.removeEventListener('abort', abortHandler);
    });
}

export class DurableJobRunner {
    constructor({
        store,
        getSettings = () => ({}),
        workerId = 'nexus-memory-worker',
        onStatus = () => {},
        now = () => Date.now(),
    } = {}) {
        if (!store || typeof store.enqueueJob !== 'function' || typeof store.claimNextJob !== 'function') {
            throw new TypeError('DurableJobRunner requires a durable job store');
        }
        this.store = store;
        this.getSettings = getSettings;
        this.workerId = String(workerId);
        this.onStatus = onStatus;
        this.now = now;
        this.handlers = new Map();
        this.paused = false;
        this.active = new Map();
    }

    register(type, handler) {
        const key = String(type ?? '').trim();
        if (!key || !/^[a-z0-9_-]{1,80}$/i.test(key)) throw new TypeError('Job type is invalid');
        if (typeof handler !== 'function') throw new TypeError('Job handler must be a function');
        if (this.handlers.has(key)) throw new Error('Job handler already registered: ' + key);
        this.handlers.set(key, handler);
        return () => this.handlers.delete(key);
    }

    async enqueue(scopeId, type, payload = {}) {
        const settings = this.getSettings().jobs || {};
        const job = await this.store.enqueueJob(scopeId, {
            type,
            payload,
            maxRetries: nonNegativeInteger(settings.maxRetries, 3, 20),
        }, {
            maxQueueLength: positiveInteger(settings.maxQueueLength, 500, 100000),
        });
        this.onStatus({ state: 'queued', job });
        return job;
    }

    async runNext(scopeId) {
        if (this.paused) return null;
        const settings = this.getSettings().jobs || {};
        const timeoutMs = positiveInteger(settings.timeoutMs, 120000, 3600000);
        const job = await this.store.claimNextJob(scopeId, this.workerId, {
            leaseMs: Math.max(timeoutMs + 5000, 60000),
        });
        if (!job) return null;
        const handler = this.handlers.get(job.type);
        if (!handler) {
            const error = new Error('No handler registered for job type: ' + job.type);
            await this.store.failJob(scopeId, job.id, error, { maxRetries: 0 });
            this.onStatus({ state: 'failed', job, error });
            return { job, error };
        }
        const controller = new AbortController();
        this.active.set(job.id, { job, controller });
        this.onStatus({ state: 'running', job });
        try {
            const result = await withTimeout(
                Promise.resolve().then(() => handler(job.payload, { scopeId: String(scopeId), job, workerId: this.workerId, signal: controller.signal })),
                timeoutMs,
                job.type,
                controller.signal,
            );
            const completed = await this.store.completeJob(scopeId, job.id, {
                value: result ?? null,
                completedAt: this.now(),
            });
            await this.store.pruneCompletedJobs(scopeId, nonNegativeInteger(settings.maxCompletedJobs, 200, 10000));
            this.onStatus({ state: 'completed', job: completed, result });
            return { job: completed, result };
        } catch (error) {
            const latestJobs = await this.store.listJobs(scopeId, { limit: 1000 });
            const latest = latestJobs.find(item => item.id === job.id);
            if (latest?.status === 'cancelled' || error?.code === 'JOB_CANCELLED') {
                this.onStatus({ state: 'cancelled', job: latest || job, error });
                return { job: latest || job, cancelled: true };
            }
            const failed = await this.store.failJob(scopeId, job.id, error, {
                maxRetries: job.maxRetries,
                baseDelayMs: positiveInteger(settings.retryDelayMs, 1000, 600000),
                maxBackoffMs: positiveInteger(settings.maxBackoffMs, 30000, 3600000),
            });
            this.onStatus({ state: failed?.status || 'failed', job: failed, error });
            return { job: failed, error };
        } finally {
            this.active.delete(job.id);
        }
    }

    async runAvailable(scopeId, { maxJobs = 100 } = {}) {
        if (this.paused) return [];
        const settings = this.getSettings().jobs || {};
        const concurrency = positiveInteger(settings.concurrency, 1, 16);
        const limit = positiveInteger(maxJobs, 1000, 10000);
        const results = [];
        let processed = 0;
        while (!this.paused && processed < limit) {
            const slots = Math.min(concurrency, limit - processed);
            const batch = await Promise.all(Array.from({ length: slots }, () => this.runNext(scopeId)));
            const claimed = batch.filter(Boolean);
            if (!claimed.length) break;
            results.push(...claimed);
            processed += claimed.length;
            if (claimed.length < slots) break;
        }
        return results;
    }

    async cancel(scopeId, jobId) {
        const result = await this.store.cancelJob(scopeId, jobId);
        this.active.get(String(jobId))?.controller.abort();
        if (result) this.onStatus({ state: 'cancelled', job: result });
        return result;
    }

    pause() {
        this.paused = true;
        this.onStatus({ state: 'paused', active: this.active.size });
    }

    resume() {
        this.paused = false;
        this.onStatus({ state: 'resumed', active: this.active.size });
    }
}

export const durableJobRunnerInternals = Object.freeze({ withTimeout, positiveInteger, nonNegativeInteger });
