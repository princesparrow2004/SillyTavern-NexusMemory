function validState(value, scopeId) {
    return Boolean(value && value.version === 1 && value.scopeId === scopeId
        && value.messages && typeof value.messages === 'object' && !Array.isArray(value.messages));
}

export class IngestionPlanner {
    plan(snapshot, previousState = null, {
        forceFullScan = false,
        processEdits = true,
        processSwipes = true,
        processDeletions = true,
        includeUserMessages = false,
        selectedMessageIds = null,
        automatic = false,
        autoExtractLagMessages = 0,
    } = {}) {
        const scopeId = String(snapshot?.scope?.id ?? '').trim();
        if (!scopeId) throw new TypeError('Snapshot must have an explicit chat scope');
        const messages = Array.isArray(snapshot.messages) ? snapshot.messages : [];
        const state = validState(previousState, scopeId) ? previousState : null;
        const previous = state?.messages || {};
        const currentIds = new Set(messages.map(message => String(message.id)));
        const selectedIds = Array.isArray(selectedMessageIds) ? new Set(selectedMessageIds.map(String)) : null;
        const lagCount = selectedIds || !automatic ? 0 : Math.max(0, Math.min(100, Math.trunc(Number(autoExtractLagMessages) || 0)));
        const eligibleEnd = Math.max(0, messages.length - lagCount);
        const deferredLagMessages = lagCount ? messages.slice(eligibleEnd) : [];
        const hasPositionalIdentity = messages.some(message => message.identityQuality === 'position')
            || Object.values(previous).some(message => message?.identityQuality === 'position');
        const structuralShift = Boolean(state && hasPositionalIdentity
            && state.structuralSignature !== snapshot.structuralSignature);
        const fullScan = forceFullScan || !state || structuralShift;

        const added = [];
        const edited = [];
        const unchanged = [];
        const skippedEdits = [];
        const skippedSwipes = [];
        const skippedUserMessages = [];
        for (let messageIndex = 0; messageIndex < messages.length; messageIndex += 1) {
            const message = messages[messageIndex];
            const id = String(message.id);
            if (lagCount && messageIndex >= eligibleEnd) continue;
            const prior = previous[id];
            if (selectedIds && !selectedIds.has(id)) continue;
            if (message.isUser && !includeUserMessages) {
                skippedUserMessages.push({ message, previous: prior || null });
                continue;
            }
            if (selectedIds?.has(id)) {
                added.push({ message, previous: prior || null, reason: 'manual-selection' });
            } else if (prior?.status === 'skipped-user-message' && includeUserMessages) {
                added.push({ message, previous: prior, reason: 'user-message-enabled' });
            } else if (fullScan || !prior) {
                added.push({ message, previous: prior || null, reason: fullScan ? 'full-scan' : 'new-message' });
            } else if (prior.revision !== message.revision) {
                const swipeChanged = String(prior.swipeId ?? '') !== String(message.swipeId ?? '');
                if (swipeChanged && !processSwipes) {
                    skippedSwipes.push({ message, previous: prior, reason: 'message-swipes-disabled' });
                } else if (processEdits) {
                    edited.push({ message, previous: prior, reason: swipeChanged ? 'swipe-changed' : 'revision-changed' });
                } else {
                    skippedEdits.push({ message, previous: prior, reason: 'message-edits-disabled' });
                }
            } else {
                unchanged.push({ message, previous: prior });
            }
        }

        const deletedCandidates = Object.entries(previous)
            .filter(([id]) => !currentIds.has(id))
            .map(([id, previousEntry]) => ({ id, previous: previousEntry }));
        const deleted = processDeletions && !selectedIds ? deletedCandidates : [];
        const skippedDeletions = processDeletions ? [] : deletedCandidates;

        return {
            scopeId,
            fullScan,
            structuralShift,
            added,
            edited,
            deleted,
            unchanged,
            skippedEdits,
            skippedSwipes,
            skippedUserMessages,
            skippedDeletions,
            deferredLagMessages,
            total: messages.length,
        };
    }
}

export class IngestionService {
    constructor({ platform, store, extractMessage, applyExtraction, retractMessage, getSettings, onProgress = () => {}, now = () => Date.now() } = {}) {
        if (!platform || typeof platform.getTranscriptSnapshot !== 'function') throw new TypeError('A read-only platform adapter is required');
        if (!store || typeof store.loadIngestionState !== 'function' || typeof store.saveIngestionState !== 'function') {
            throw new TypeError('A scoped ingestion-state store is required');
        }
        if (typeof extractMessage !== 'function' || typeof applyExtraction !== 'function') {
            throw new TypeError('Extraction and apply callbacks are required');
        }
        this.platform = platform;
        this.store = store;
        this.extractMessage = extractMessage;
        this.applyExtraction = applyExtraction;
        this.retractMessage = typeof retractMessage === 'function' ? retractMessage : async () => {};
        this.getSettings = typeof getSettings === 'function' ? getSettings : () => ({});
        this.onProgress = typeof onProgress === 'function' ? onProgress : () => {};
        this.now = now;
        this.planner = new IngestionPlanner();
        this.running = new Map();
    }

    async ingest({ scopeId = null, forceFullScan = false, selectedMessageIds = null, enabledCategories = null, automatic = false } = {}) {
        const snapshot = this.platform.getTranscriptSnapshot();
        const scope = String(scopeId || snapshot?.scope?.id || '').trim();
        if (!scope || snapshot?.scope?.id !== scope) {
            const error = new Error('The active chat changed or has no stable scope; ingestion was not started.');
            error.code = 'INGESTION_SCOPE_MISMATCH';
            throw error;
        }
        if (this.running.has(scope)) {
            const active = this.running.get(scope);
            if (forceFullScan || Array.isArray(selectedMessageIds)) {
                await active.catch(() => {});
                return this.ingest({ scopeId: scope, forceFullScan, selectedMessageIds, enabledCategories, automatic });
            }
            return active;
        }
        const operation = this._run(scope, snapshot, forceFullScan, { selectedMessageIds, enabledCategories, automatic }).finally(() => this.running.delete(scope));
        this.running.set(scope, operation);
        return operation;
    }

    async _run(scopeId, snapshot, forceFullScan, { selectedMessageIds = null, enabledCategories = null, automatic = false } = {}) {
        const settings = this.getSettings();
        const state = await this.store.loadIngestionState(scopeId) || {
            version: 1,
            scopeId,
            structuralSignature: '',
            messages: {},
            updatedAt: this.now(),
        };
        const plan = this.planner.plan(snapshot, state, {
            forceFullScan,
            processEdits: settings.ingestion?.processEdits !== false,
            processSwipes: settings.ingestion?.processSwipes !== false,
            processDeletions: settings.ingestion?.processDeletions !== false,
            includeUserMessages: settings.ingestion?.includeUserMessages === true,
            selectedMessageIds,
            automatic,
            autoExtractLagMessages: settings.ingestion?.autoExtractLagMessages ?? 4,
        });
        const nextState = {
            ...state,
            version: 1,
            scopeId,
            messages: { ...state.messages },
            structuralSignature: snapshot.structuralSignature || '',
            updatedAt: this.now(),
        };
        for (const item of plan.skippedUserMessages) {
            nextState.messages[item.message.id] = {
                revision: item.message.revision,
                swipeId: item.message.swipeId || '',
                identityQuality: item.message.identityQuality,
                status: 'skipped-user-message',
                processedAt: this.now(),
            };
        }
        const stats = {
            scopeId,
            fullScan: plan.fullScan,
            added: 0,
            edited: 0,
            deleted: 0,
            unchanged: plan.unchanged.length,
            skippedEdits: plan.skippedEdits.length,
            skippedSwipes: plan.skippedSwipes.length,
            skippedUserMessages: plan.skippedUserMessages.length,
            skippedDeletions: plan.skippedDeletions.length,
            deferred: plan.deferredLagMessages?.length || 0,
            recordsExtracted: 0,
            recordsCreated: 0,
            recordsMerged: 0,
            emptyExtractions: 0,
            failed: [],
        };

        for (const item of plan.deleted) {
            try {
                await this.retractMessage(item.id, { scopeId, previous: item.previous });
                delete nextState.messages[item.id];
                stats.deleted += 1;
            } catch (error) {
                stats.failed.push({ id: item.id, stage: 'retract', message: String(error?.message || error) });
            }
        }

        const candidates = [...plan.added, ...plan.edited];
        const maxPending = Math.max(1, Math.trunc(Number(settings.ingestion?.maxPendingMessages) || 1000));
        const batchSize = Math.max(1, Math.min(maxPending, Math.trunc(Number(settings.ingestion?.batchSize) || 20)));
        const selected = candidates.slice(0, maxPending);
        stats.deferred += Math.max(0, candidates.length - selected.length);
        const progressTotal = Array.isArray(selectedMessageIds)
            ? new Set(selectedMessageIds.map(String)).size
            : (automatic || plan.fullScan ? plan.total : candidates.length);
        const skipped = plan.skippedUserMessages.length;
        let completed = 0;
        let attempted = (automatic || plan.fullScan || Array.isArray(selectedMessageIds)) ? skipped + (plan.deferredLagMessages?.length || 0) : 0;
        const reportProgress = (state, currentMessageId = null) => {
            const progress = {
                state, scopeId, completed, attempted, total: progressTotal,
                failed: stats.failed.length,
                recordsExtracted: stats.recordsExtracted,
                recordsCreated: stats.recordsCreated,
                recordsMerged: stats.recordsMerged,
                emptyExtractions: stats.emptyExtractions,
                failureReasons: stats.failed.map(item => ({ messageId: item.id, stage: item.stage, reason: item.message })), skipped, deferred: stats.deferred, currentMessageId,
                percentage: progressTotal ? Math.round((attempted / progressTotal) * 100) : 100,
            };
            try { this.onProgress(progress); } catch { /* observers must not interrupt extraction */ }
        };
        reportProgress('running');

        for (let offset = 0; offset < selected.length; offset += batchSize) {
            const batch = selected.slice(offset, offset + batchSize);
            for (const item of batch) {
                const message = item.message;
                try {
                    const extraction = await this.extractMessage(message, {
                        scopeId,
                        revision: message.revision,
                        previous: item.previous,
                        reason: item.reason,
                        enabledCategories,
                    });
                    const extractedRecords = Array.isArray(extraction?.records) ? extraction.records.length : 0;
                    const application = await this.applyExtraction(extraction, message, {
                        scopeId,
                        revision: message.revision,
                        previous: item.previous,
                        reason: item.reason,
                    });
                    stats.recordsExtracted += extractedRecords;
                    stats.recordsCreated += Math.max(0, Number(application?.created) || 0);
                    stats.recordsMerged += Math.max(0, Number(application?.merged) || 0);
                    if (extractedRecords === 0) stats.emptyExtractions += 1;
                    nextState.messages[message.id] = {
                        revision: message.revision,
                        swipeId: message.swipeId || '',
                        identityQuality: message.identityQuality,
                        status: 'processed',
                        processedAt: this.now(),
                    };
                    if (item.previous) stats.edited += 1;
                    else stats.added += 1;
                    completed += 1;
                } catch (error) {
                    stats.failed.push({
                        id: message.id,
                        stage: 'extract-or-apply',
                        message: String(error?.message || error),
                    });
                } finally {
                    attempted += 1;
                    reportProgress('running', message.id);
                }
            }
            nextState.updatedAt = this.now();
            await this.store.saveIngestionState(scopeId, nextState);
        }

        await this.store.saveIngestionState(scopeId, nextState);
        reportProgress(stats.failed.length ? 'completed-with-errors' : 'completed');
        return stats;
    }
}
