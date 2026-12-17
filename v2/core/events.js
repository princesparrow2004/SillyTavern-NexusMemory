import { ErrorCodes, NexusError, toNexusError } from './errors.js';
import { createLogger } from './logger.js';

export class EventBus {
    constructor({ logger = createLogger({ name: 'nexus:events', level: 'silent' }) } = {}) {
        this.logger = logger;
        this._listeners = new Map();
        this._anyListeners = [];
        this._nextId = 1;
        this._disposed = false;
    }

    on(event, handler, { once = false, priority = 0 } = {}) {
        if (this._disposed) throw new NexusError('Event bus is disposed', { code: ErrorCodes.LIFECYCLE_ERROR });
        if (typeof event !== 'string' || !event.trim()) throw new NexusError('Event name is required', { code: ErrorCodes.VALIDATION_ERROR });
        if (typeof handler !== 'function') throw new NexusError('Event handler must be a function', { code: ErrorCodes.VALIDATION_ERROR });
        const record = { id: this._nextId++, event, handler, once: Boolean(once), priority: Number(priority) || 0 };
        const list = this._listeners.get(event) || [];
        list.push(record);
        list.sort((a, b) => b.priority - a.priority || a.id - b.id);
        this._listeners.set(event, list);
        return () => this.off(event, handler);
    }

    once(event, handler, options = {}) {
        return this.on(event, handler, { ...options, once: true });
    }

    onAny(handler, { once = false, priority = 0 } = {}) {
        if (this._disposed) throw new NexusError('Event bus is disposed', { code: ErrorCodes.LIFECYCLE_ERROR });
        if (typeof handler !== 'function') throw new NexusError('Event handler must be a function', { code: ErrorCodes.VALIDATION_ERROR });
        const record = { id: this._nextId++, handler, once: Boolean(once), priority: Number(priority) || 0 };
        this._anyListeners.push(record);
        this._anyListeners.sort((a, b) => b.priority - a.priority || a.id - b.id);
        return () => {
            const index = this._anyListeners.indexOf(record);
            if (index >= 0) this._anyListeners.splice(index, 1);
        };
    }

    off(event, handler) {
        if (!event) return;
        if (!handler) {
            this._listeners.delete(event);
            return;
        }
        const list = this._listeners.get(event);
        if (!list) return;
        const remaining = list.filter(record => record.handler !== handler);
        if (remaining.length) this._listeners.set(event, remaining);
        else this._listeners.delete(event);
    }

    listenerCount(event) {
        if (event) return (this._listeners.get(event) || []).length;
        let total = this._anyListeners.length;
        for (const list of this._listeners.values()) total += list.length;
        return total;
    }

    async emit(event, payload) {
        if (this._disposed) return { event, delivered: 0, errors: [] };
        if (typeof event !== 'string' || !event.trim()) throw new NexusError('Event name is required', { code: ErrorCodes.VALIDATION_ERROR });
        const exact = [...(this._listeners.get(event) || [])];
        const any = [...this._anyListeners];
        const errors = [];
        let delivered = 0;

        const invoke = async (record, args) => {
            if (record.once) {
                if (record.event) this.off(record.event, record.handler);
                else {
                    const index = this._anyListeners.indexOf(record);
                    if (index >= 0) this._anyListeners.splice(index, 1);
                }
            }
            try {
                await record.handler(...args);
                delivered++;
            } catch (error) {
                const wrapped = toNexusError(error, { code: ErrorCodes.INTERNAL });
                errors.push({ event, error: wrapped });
                this.logger.error(`Event listener failed for "${event}"`, { event, error: wrapped });
            }
        };

        for (const record of exact) await invoke(record, [payload, event]);
        for (const record of any) await invoke(record, [event, payload]);
        return { event, delivered, errors };
    }

    waitFor(event, { timeoutMs = 0, signal = null } = {}) {
        return new Promise((resolve, reject) => {
            let timer = null;
            let unsubscribe = null;
            const cleanup = () => {
                if (timer) clearTimeout(timer);
                if (unsubscribe) unsubscribe();
                if (signal && onAbort) signal.removeEventListener('abort', onAbort);
            };
            const onAbort = () => {
                cleanup();
                reject(new NexusError(`Waiting for "${event}" was aborted`, { code: ErrorCodes.OPERATION_ABORTED }));
            };
            if (signal?.aborted) {
                reject(new NexusError(`Waiting for "${event}" was aborted`, { code: ErrorCodes.OPERATION_ABORTED }));
                return;
            }
            unsubscribe = this.once(event, payload => {
                cleanup();
                resolve(payload);
            });
            if (signal) signal.addEventListener('abort', onAbort, { once: true });
            if (timeoutMs > 0) {
                timer = setTimeout(() => {
                    cleanup();
                    reject(new NexusError(`Timed out waiting for "${event}"`, { code: ErrorCodes.OPERATION_TIMEOUT }));
                }, timeoutMs);
            }
        });
    }

    removeAllListeners(event) {
        if (event) this._listeners.delete(event);
        else {
            this._listeners.clear();
            this._anyListeners.length = 0;
        }
    }

    dispose() {
        this._disposed = true;
        this.removeAllListeners();
    }
}

export function createEventBus(options = {}) {
    return new EventBus(options);
}
