const MESSAGE_EVENTS = new Set([
    'messageReceived',
    'messageSent',
    'messageEdited',
    'messageDeleted',
    'messageSwiped',
]);

export class IngestionScheduler {
    constructor({
        service,
        getSettings = () => ({}),
        onStatus = () => {},
        setTimer = (callback, delay) => setTimeout(callback, delay),
        clearTimer = handle => clearTimeout(handle),
    } = {}) {
        if (!service || typeof service.ingest !== 'function') throw new TypeError('IngestionScheduler requires an ingestion service');
        this.service = service;
        this.getSettings = getSettings;
        this.onStatus = onStatus;
        this.setTimer = setTimer;
        this.clearTimer = clearTimer;
        this.unsubscribe = null;
        this.timer = null;
        this.pendingCount = 0;
        this.activeScopeId = null;
        this.inFlight = null;
        this.paused = false;
    }

    start(platform) {
        if (this.unsubscribe) return false;
        if (!platform || typeof platform.subscribe !== 'function') throw new TypeError('A platform event source is required');
        this.unsubscribe = platform.subscribe(event => this.handleEvent(event));
        this.activeScopeId = platform.getActiveScope?.()?.id || null;
        return true;
    }

    handleEvent(event) {
        const type = event?.type;
        const scopeId = event?.scope?.id || null;
        if (type === 'chatChanged' || type === 'chatLoaded') {
            this._clearTimer();
            this.pendingCount = 0;
            this.activeScopeId = scopeId;
            this.onStatus({ state: 'scope-changed', scopeId });
            const settings = this.getSettings();
            if (type === 'chatLoaded' && scopeId
                && settings.general?.enabled !== false
                && settings.ingestion?.automatic !== false
                && settings.ingestion?.fullScanOnChatLoad === true) {
                void this.service.ingest({ scopeId, forceFullScan: true, automatic: true })
                    .then(result => this.onStatus({ state: 'chat-load-scan-completed', scopeId, result }))
                    .catch(error => this.onStatus({ state: 'chat-load-scan-failed', scopeId, error: String(error?.message || error) }));
            }
            return;
        }
        if (!MESSAGE_EVENTS.has(type) || this.paused) return;
        if (!scopeId || (this.activeScopeId && scopeId !== this.activeScopeId)) return;
        this.activeScopeId = scopeId;

        const settings = this.getSettings();
        if (settings.general?.enabled === false || settings.ingestion?.automatic === false) return;
        if (type === 'messageEdited' && settings.ingestion?.processEdits === false) return;
        if (type === 'messageSwiped' && settings.ingestion?.processSwipes === false) return;
        if (type === 'messageDeleted' && settings.ingestion?.processDeletions === false) return;

        const cap = Math.max(1, Math.trunc(Number(settings.ingestion?.maxPendingMessages) || 1000));
        this.pendingCount = Math.min(cap, this.pendingCount + 1);
        const mode = settings.ingestion?.triggerMode || 'message-count';
        if (mode === 'manual') {
            this.onStatus({ state: 'pending-manual', pending: this.pendingCount, scopeId });
            return;
        }
        if (mode === 'debounce') {
            this._clearTimer();
            const delay = Math.max(100, Math.trunc(Number(settings.ingestion?.debounceMs) || 15000));
            this.timer = this.setTimer(() => {
                this.timer = null;
                void this.flush().catch(() => {});
            }, delay);
            this.onStatus({ state: 'debouncing', pending: this.pendingCount, scopeId, delay });
            return;
        }
        const threshold = Math.max(1, Math.trunc(Number(settings.ingestion?.triggerEveryMessages) || 4));
        if (this.pendingCount >= threshold) void this.flush().catch(() => {});
        else this.onStatus({ state: 'waiting-for-threshold', pending: this.pendingCount, threshold, scopeId });
    }

    async flush() {
        this._clearTimer();
        if (this.paused || !this.activeScopeId || this.pendingCount <= 0) return null;
        if (this.inFlight) return this.inFlight;
        const scopeId = this.activeScopeId;
        const requestedCount = this.pendingCount;
        this.onStatus({ state: 'running', pending: requestedCount, scopeId });
        let succeeded = false;
        this.inFlight = this.service.ingest({ scopeId, automatic: true })
            .then(result => {
                succeeded = true;
                if (this.activeScopeId === scopeId) {
                    this.pendingCount = Math.max(0, this.pendingCount - requestedCount);
                }
                this.onStatus({ state: 'completed', result, scopeId, pending: this.pendingCount });
                return result;
            })
            .catch(error => {
                this.onStatus({ state: 'failed', error: String(error?.message || error), scopeId });
                throw error;
            })
            .finally(() => {
                this.inFlight = null;
                if (succeeded) this._schedulePending();
            });
        return this.inFlight;
    }

    pause() {
        this.paused = true;
        this._clearTimer();
        this.onStatus({ state: 'paused', pending: this.pendingCount, scopeId: this.activeScopeId });
    }

    resume() {
        this.paused = false;
        this.onStatus({ state: 'resumed', pending: this.pendingCount, scopeId: this.activeScopeId });
        this._schedulePending();
    }

    stop() {
        this._clearTimer();
        this.unsubscribe?.();
        this.unsubscribe = null;
        this.pendingCount = 0;
        this.activeScopeId = null;
        this.inFlight = null;
    }

    _schedulePending() {
        if (this.paused || !this.activeScopeId || this.pendingCount <= 0 || this.inFlight) return;
        const settings = this.getSettings();
        const mode = settings.ingestion?.triggerMode || 'message-count';
        if (mode === 'manual') return;
        if (mode === 'debounce') {
            if (this.timer === null) {
                const delay = Math.max(100, Math.trunc(Number(settings.ingestion?.debounceMs) || 15000));
                this.timer = this.setTimer(() => {
                    this.timer = null;
                    void this.flush();
                }, delay);
            }
            return;
        }
        const threshold = Math.max(1, Math.trunc(Number(settings.ingestion?.triggerEveryMessages) || 4));
        if (this.pendingCount >= threshold) Promise.resolve().then(() => this.flush().catch(() => {}));
    }

    _clearTimer() {
        if (this.timer !== null) {
            this.clearTimer(this.timer);
            this.timer = null;
        }
    }
}
