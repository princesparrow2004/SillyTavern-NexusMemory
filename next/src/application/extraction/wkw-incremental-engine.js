function positiveInteger(value, fallback, max = Number.MAX_SAFE_INTEGER) {
    const number = Math.trunc(Number(value));
    return Number.isFinite(number) && number > 0 ? Math.min(max, number) : fallback;
}

export function planWkwBatch(snapshot, checkpoint = null, settings = {}, { force = false, selectedMessageIds = null, automatic = false, rawMessageLag = 0 } = {}) {
    const scopeId = String(snapshot?.scope?.id ?? '').trim();
    if (!scopeId) throw new TypeError('WKW requires an explicit chat scope');
    const messages = Array.isArray(snapshot.messages) ? snapshot.messages : [];
    const triggerEvery = positiveInteger(settings.triggerEveryMessages, 4, 500);
    const configuredContext = positiveInteger(settings.maxContextMessages, 80, 10000);
    const batchSize = Math.min(positiveInteger(settings.batchSize, 4, 500), configuredContext);
    const maxTracked = positiveInteger(settings.maxTrackedMessages, 10000, 100000);
    const hasPositional = messages.some(message => message.identityQuality === 'position')
        || Object.values(checkpoint?.processedRevisions || {}).some(entry => entry?.identityQuality === 'position');
    const structuralShift = Boolean(checkpoint && hasPositional
        && checkpoint.structuralSignature !== snapshot.structuralSignature);
    const prior = structuralShift ? {} : (checkpoint?.processedRevisions || {});
    const incremental = settings.incremental !== false;
    const selectedSet = Array.isArray(selectedMessageIds) ? new Set(selectedMessageIds.map(String)) : null;
    const lagCount = selectedSet || !automatic ? 0 : Math.max(0, Math.min(100, Math.trunc(Number(rawMessageLag) || 0)));
    const eligibleEnd = Math.max(0, messages.length - lagCount);
    const eligibleMessages = lagCount ? messages.slice(0, eligibleEnd) : messages;
    const pending = selectedSet
        ? messages.filter(message => selectedSet.has(String(message.id)))
        : (incremental
            ? eligibleMessages.filter(message => prior[message.id]?.revision !== message.revision)
            : eligibleMessages.slice(Math.max(0, eligibleMessages.length - configuredContext)));
    const ready = force || pending.length >= triggerEvery || checkpoint?.backlog === true;
    if (!ready || !pending.length) {
        return {
            ready: false,
            scopeId,
            structuralShift,
            pendingCount: pending.length,
            deferredLagCount: lagCount,
            selected: [],
            context: [],
            remainingPendingCount: pending.length,
        };
    }

    const selected = [];
    const firstIndex = Number(pending[0].index) || 0;
    for (const message of pending) {
        const index = Number(message.index) || 0;
        if (index - firstIndex + 1 > configuredContext || selected.length >= batchSize) break;
        selected.push(message);
    }
    if (!selected.length) {
        return { ready: false, scopeId, structuralShift, pendingCount: pending.length, selected: [], context: [], remainingPendingCount: pending.length };
    }

    const lastIndex = Number(selected[selected.length - 1].index) || 0;
    const span = lastIndex - firstIndex + 1;
    const prefixCapacity = Math.max(0, configuredContext - span);
    const contextStart = Math.max(0, firstIndex - prefixCapacity);
    const context = messages.filter(message => message.index >= contextStart && message.index <= lastIndex);
    const selectedIds = new Set(selected.map(message => message.id));
    const remainingPendingCount = pending.filter(message => !selectedIds.has(message.id)).length;
    return {
        ready: true,
        scopeId,
        structuralShift,
        pendingCount: pending.length,
        selected,
        context,
        remainingPendingCount,
        maxFactsPerRun: positiveInteger(settings.maxFactsPerRun, 100, 10000),
        maxTrackedMessages: maxTracked,
    };
}

function capExtractionResult(result, maxFacts) {
    if (Array.isArray(result)) return result.slice(0, maxFacts);
    if (!result || typeof result !== 'object') return result;
    const capped = { ...result };
    let remaining = maxFacts;
    for (const key of ['facts', 'claims', 'records', 'items']) {
        if (!Array.isArray(capped[key])) continue;
        capped[key] = capped[key].slice(0, remaining);
        remaining = Math.max(0, remaining - capped[key].length);
    }
    return capped;
}

export class WkwIncrementalEngine {
    constructor({ platform, store, extract, apply, getSettings, now = () => Date.now() } = {}) {
        if (!platform || typeof platform.getTranscriptSnapshot !== 'function') throw new TypeError('A read-only platform adapter is required');
        if (!store || typeof store.loadEngineState !== 'function' || typeof store.saveEngineState !== 'function') {
            throw new TypeError('A scoped engine-state store is required');
        }
        if (typeof extract !== 'function' || typeof apply !== 'function') throw new TypeError('WKW extract and apply callbacks are required');
        this.platform = platform;
        this.store = store;
        this.extract = extract;
        this.apply = apply;
        this.getSettings = typeof getSettings === 'function' ? getSettings : () => ({});
        this.now = now;
        this.running = new Map();
    }

    async run({ scopeId = null, force = false, characterContext = null, selectedMessageIds = null, automatic = false } = {}) {
        const snapshot = this.platform.getTranscriptSnapshot();
        const scope = String(scopeId || snapshot?.scope?.id || '').trim();
        if (!scope || snapshot?.scope?.id !== scope) {
            const error = new Error('The active chat changed or has no stable scope; WKW was not started.');
            error.code = 'WKW_SCOPE_MISMATCH';
            throw error;
        }
        if (this.running.has(scope)) {
            const active = this.running.get(scope);
            if (force || Array.isArray(selectedMessageIds)) {
                await active.catch(() => {});
                return this.run({ scopeId: scope, force, characterContext, selectedMessageIds, automatic });
            }
            return active;
        }
        const operation = this._run(scope, snapshot, force, characterContext, selectedMessageIds, automatic).finally(() => this.running.delete(scope));
        this.running.set(scope, operation);
        return operation;
    }

    async _run(scopeId, snapshot, force, characterContext, selectedMessageIds, automatic = false) {
        const rootSettings = this.getSettings();
        const settings = rootSettings.wkw || {};
        const rawMessageLag = rootSettings.ingestion?.autoExtractLagMessages ?? 4;
        if (settings.enabled === false && !force) return { scopeId, skipped: 'disabled', processed: 0 };
        const checkpoint = await this.store.loadEngineState(scopeId, 'wkw') || {
            version: 1,
            scopeId,
            structuralSignature: '',
            processedRevisions: {},
            backlog: false,
        };
        const plan = planWkwBatch(snapshot, checkpoint, settings, { force, selectedMessageIds, automatic, rawMessageLag });
        if (!plan.ready) return { scopeId, processed: 0, pending: plan.pendingCount, waitingForThreshold: true };

        const extraction = await this.extract(plan.context, {
            scopeId,
            selectedMessages: plan.selected,
            selectedMessageIds: plan.selected.map(message => message.id),
            maxFactsPerRun: plan.maxFactsPerRun,
            preserveCharacterBoundaries: settings.preserveCharacterBoundaries !== false,
            characterContext,
        });
        const capped = capExtractionResult(extraction, plan.maxFactsPerRun);
        await this.apply(capped, {
            scopeId,
            sourceMessages: plan.selected,
            sourceMessageIds: plan.selected.map(message => message.id),
            characterContext,
        });

        const processedRevisions = { ...(plan.structuralShift ? {} : checkpoint.processedRevisions) };
        for (const message of plan.selected) {
            processedRevisions[message.id] = {
                revision: message.revision,
                identityQuality: message.identityQuality,
                index: message.index,
                processedAt: this.now(),
            };
        }
        const currentIds = new Set(snapshot.messages.map(message => message.id));
        for (const id of Object.keys(processedRevisions)) if (!currentIds.has(id)) delete processedRevisions[id];
        const entries = Object.entries(processedRevisions).sort((a, b) => (b[1].processedAt || 0) - (a[1].processedAt || 0));
        for (const [id] of entries.slice(plan.maxTrackedMessages)) delete processedRevisions[id];

        const nextCheckpoint = {
            version: 1,
            scopeId,
            structuralSignature: snapshot.structuralSignature || '',
            processedRevisions,
            lastProcessedMessageId: plan.selected.at(-1).id,
            lastProcessedAt: this.now(),
            backlog: plan.remainingPendingCount > 0,
        };
        await this.store.saveEngineState(scopeId, 'wkw', nextCheckpoint);
        return {
            scopeId,
            processed: plan.selected.length,
            contextMessages: plan.context.length,
            extracted: Array.isArray(capped) ? capped.length : Array.isArray(capped?.facts) ? capped.facts.length : Array.isArray(capped?.claims) ? capped.claims.length : null,
            pending: plan.remainingPendingCount,
            backlog: nextCheckpoint.backlog,
            structuralShift: plan.structuralShift,
        };
    }
}
