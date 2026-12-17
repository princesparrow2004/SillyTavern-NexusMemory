import { ErrorCodes, NexusError, isAbortError, toNexusError } from './errors.js';
import { createLogger } from './logger.js';

export function createDeferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

export function sleep(ms, signal = null) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(new NexusError('Sleep aborted', { code: ErrorCodes.OPERATION_ABORTED }));
            return;
        }
        const timer = setTimeout(() => {
            if (signal) signal.removeEventListener('abort', onAbort);
            resolve();
        }, Math.max(0, Number(ms) || 0));
        const onAbort = () => {
            clearTimeout(timer);
            reject(new NexusError('Sleep aborted', { code: ErrorCodes.OPERATION_ABORTED }));
        };
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
}

export async function withTimeout(promise, timeoutMs, { label = 'operation', signal = null } = {}) {
    if (!timeoutMs || timeoutMs <= 0) return promise;
    let timer = null;
    let onAbort = null;
    try {
        return await Promise.race([
            promise,
            new Promise((_, reject) => {
                timer = setTimeout(() => {
                    reject(new NexusError(`${label} timed out after ${timeoutMs}ms`, { code: ErrorCodes.OPERATION_TIMEOUT }));
                }, timeoutMs);
                if (signal) {
                    onAbort = () => reject(new NexusError(`${label} aborted`, { code: ErrorCodes.OPERATION_ABORTED }));
                    if (signal.aborted) onAbort();
                    else signal.addEventListener('abort', onAbort, { once: true });
                }
            }),
        ]);
    } finally {
        if (timer) clearTimeout(timer);
        if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    }
}

export class AsyncOperationManager {
    constructor({ logger = createLogger({ name: 'nexus:async', level: 'silent' }), clock = Date.now } = {}) {
        this.logger = logger;
        this.clock = clock;
        this._active = new Map();
        this._nextId = 1;
    }

    get activeCount() {
        return this._active.size;
    }

    isBusy() {
        return this._active.size > 0;
    }

    getActive() {
        return [...this._active.values()].map(op => ({
            id: op.id,
            label: op.label,
            startedAt: op.startedAt,
            aborted: op.controller.signal.aborted,
        }));
    }

    async run(label, fn, { signal = null, timeoutMs = 0, id = null } = {}) {
        if (typeof fn !== 'function') throw new NexusError('Operation function must be a function', { code: ErrorCodes.VALIDATION_ERROR });
        if (signal?.aborted) throw new NexusError(`${label} aborted`, { code: ErrorCodes.OPERATION_ABORTED });
        const opId = id || `op_${this._nextId++}`;
        if (this._active.has(opId)) throw new NexusError(`Operation "${opId}" is already active`, { code: ErrorCodes.LIFECYCLE_ERROR });
        const controller = new AbortController();
        let timedOut = false;
        let timer = null;
        let onParentAbort = null;
        if (signal) {
            onParentAbort = () => controller.abort(signal.reason);
            if (signal.aborted) controller.abort(signal.reason);
            else signal.addEventListener('abort', onParentAbort, { once: true });
        }
        if (timeoutMs > 0) {
            timer = setTimeout(() => {
                timedOut = true;
                controller.abort(new NexusError(`${label} timed out after ${timeoutMs}ms`, { code: ErrorCodes.OPERATION_TIMEOUT }));
            }, timeoutMs);
        }
        const record = { id: opId, label: String(label || 'operation'), controller, startedAt: this.clock() };
        this._active.set(opId, record);
        try {
            return await Promise.resolve().then(() => fn(controller.signal, { id: opId, label: record.label }));
        } catch (error) {
            if (timedOut) {
                throw new NexusError(`${record.label} timed out after ${timeoutMs}ms`, {
                    code: ErrorCodes.OPERATION_TIMEOUT,
                    cause: error,
                    recoverable: true,
                });
            }
            if (controller.signal.aborted || isAbortError(error)) {
                throw new NexusError(`${record.label} aborted`, {
                    code: ErrorCodes.OPERATION_ABORTED,
                    cause: error,
                    recoverable: true,
                });
            }
            throw error;
        } finally {
            if (timer) clearTimeout(timer);
            if (signal && onParentAbort) signal.removeEventListener('abort', onParentAbort);
            this._active.delete(opId);
        }
    }

    abort(idOrLabel, reason = 'aborted') {
        let count = 0;
        for (const op of this._active.values()) {
            if (op.id === idOrLabel || op.label === idOrLabel) {
                op.controller.abort(reason);
                count++;
            }
        }
        return count;
    }

    abortAll(reason = 'aborted') {
        let count = 0;
        for (const op of this._active.values()) {
            op.controller.abort(reason);
            count++;
        }
        return count;
    }

    dispose() {
        this.abortAll('disposed');
        this._active.clear();
    }

    debounce(fn, waitMs, { leading = false, maxWait = null, onError = null } = {}) {
        if (typeof fn !== 'function') throw new NexusError('Debounced function must be a function', { code: ErrorCodes.VALIDATION_ERROR });
        const wait = Math.max(0, Number(waitMs) || 0);
        let timer = null;
        let maxTimer = null;
        let lastArgs = null;
        let lastThis = null;
        let result;

        const invoke = () => {
            const args = lastArgs;
            const thisArg = lastThis;
            lastArgs = null;
            lastThis = null;
            if (timer) { clearTimeout(timer); timer = null; }
            if (maxTimer) { clearTimeout(maxTimer); maxTimer = null; }
            try {
                result = fn.apply(thisArg, args || []);
                if (result && typeof result.catch === 'function') {
                    result.catch(error => {
                        if (typeof onError === 'function') onError(error);
                        else this.logger.error('Debounced function failed', { error });
                    });
                }
            } catch (error) {
                if (typeof onError === 'function') onError(error);
                else this.logger.error('Debounced function failed', { error });
            }
            return result;
        };

        const debounced = function (...args) {
            lastArgs = args;
            lastThis = this;
            const callNow = leading && !timer;
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => {
                timer = null;
                if (maxTimer) { clearTimeout(maxTimer); maxTimer = null; }
                if (!leading || lastArgs) invoke();
            }, wait);
            if (maxWait && maxWait > 0 && !maxTimer) {
                maxTimer = setTimeout(() => {
                    maxTimer = null;
                    if (timer) { clearTimeout(timer); timer = null; }
                    if (lastArgs) invoke();
                }, maxWait);
            }
            if (callNow) return invoke();
            return result;
        };

        debounced.cancel = () => {
            if (timer) { clearTimeout(timer); timer = null; }
            if (maxTimer) { clearTimeout(maxTimer); maxTimer = null; }
            lastArgs = null;
            lastThis = null;
        };
        debounced.flush = () => {
            if (lastArgs) return invoke();
            return result;
        };
        debounced.pending = () => Boolean(timer || maxTimer);
        return debounced;
    }

    throttle(fn, waitMs, { leading = true, trailing = true, onError = null } = {}) {
        if (typeof fn !== 'function') throw new NexusError('Throttled function must be a function', { code: ErrorCodes.VALIDATION_ERROR });
        const wait = Math.max(0, Number(waitMs) || 0);
        let lastCall = 0;
        let timer = null;
        let lastArgs = null;
        let lastThis = null;

        const invoke = () => {
            lastCall = Date.now();
            const args = lastArgs;
            const thisArg = lastThis;
            lastArgs = null;
            lastThis = null;
            try {
                const result = fn.apply(thisArg, args || []);
                if (result && typeof result.catch === 'function') {
                    result.catch(error => {
                        if (typeof onError === 'function') onError(error);
                        else this.logger.error('Throttled function failed', { error });
                    });
                }
                return result;
            } catch (error) {
                if (typeof onError === 'function') onError(error);
                else this.logger.error('Throttled function failed', { error });
                return undefined;
            }
        };

        const throttled = function (...args) {
            const now = Date.now();
            const remaining = wait - (now - lastCall);
            lastArgs = args;
            lastThis = this;
            if (remaining <= 0 || remaining > wait) {
                if (timer) { clearTimeout(timer); timer = null; }
                if (leading) return invoke();
                lastCall = now;
                return undefined;
            }
            if (!timer && trailing) {
                timer = setTimeout(() => {
                    timer = null;
                    lastCall = Date.now();
                    if (lastArgs) invoke();
                }, remaining);
            }
            return undefined;
        };

        throttled.cancel = () => {
            if (timer) { clearTimeout(timer); timer = null; }
            lastArgs = null;
            lastThis = null;
            lastCall = 0;
        };
        return throttled;
    }
}

export class TaskQueue {
    constructor({ logger = createLogger({ name: 'nexus:queue', level: 'silent' }), concurrency = 1 } = {}) {
        this.logger = logger;
        this.concurrency = Math.max(1, Number(concurrency) || 1);
        this._queue = [];
        this._running = 0;
        this._idleWaiters = [];
        this._nextId = 1;
    }

    get size() {
        return this._queue.length;
    }

    get pending() {
        return this._queue.length + this._running;
    }

    enqueue(label, fn, { signal = null } = {}) {
        if (typeof fn !== 'function') return Promise.reject(new NexusError('Queue task must be a function', { code: ErrorCodes.VALIDATION_ERROR }));
        if (signal?.aborted) return Promise.reject(new NexusError(`${label} aborted`, { code: ErrorCodes.OPERATION_ABORTED }));
        return new Promise((resolve, reject) => {
            const task = { id: this._nextId++, label: String(label || 'task'), fn, signal, resolve, reject };
            if (signal) {
                task.onAbort = () => {
                    const index = this._queue.indexOf(task);
                    if (index >= 0) {
                        this._queue.splice(index, 1);
                        reject(new NexusError(`${task.label} aborted`, { code: ErrorCodes.OPERATION_ABORTED }));
                        this._checkIdle();
                    }
                };
                signal.addEventListener('abort', task.onAbort, { once: true });
            }
            this._queue.push(task);
            this._drain();
        });
    }

    _drain() {
        while (this._running < this.concurrency && this._queue.length) {
            const task = this._queue.shift();
            this._running++;
            Promise.resolve()
                .then(() => task.fn(task.signal, { id: task.id, label: task.label }))
                .then(result => task.resolve(result), error => task.reject(error))
                .finally(() => {
                    if (task.signal && task.onAbort) task.signal.removeEventListener('abort', task.onAbort);
                    this._running--;
                    this._drain();
                    this._checkIdle();
                });
        }
    }

    _checkIdle() {
        if (this.pending === 0) {
            const waiters = this._idleWaiters.splice(0);
            for (const resolve of waiters) resolve();
        }
    }

    onIdle() {
        if (this.pending === 0) return Promise.resolve();
        return new Promise(resolve => this._idleWaiters.push(resolve));
    }

    clear(reason = 'queue cleared') {
        const tasks = this._queue.splice(0);
        for (const task of tasks) {
            if (task.signal && task.onAbort) task.signal.removeEventListener('abort', task.onAbort);
            task.reject(new NexusError(`${task.label}: ${reason}`, { code: ErrorCodes.OPERATION_ABORTED }));
        }
        this._checkIdle();
        return tasks.length;
    }
}

export function createAsyncManager(options = {}) {
    return new AsyncOperationManager(options);
}
