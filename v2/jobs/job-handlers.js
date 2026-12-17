import { ErrorCodes, NexusError } from '../core/errors.js';
import { defineModule } from '../core/module.js';
import { deepClone, isPlainObject } from '../core/validation.js';
import { buildRecapPrompt, normalizeAiRecap, aiReconcileParams } from '../extraction/ai-extractors.js';

function requireChatId(payload) {
    const chatId = String(payload?.chatId ?? '').trim();
    if (!chatId) throw new NexusError('Job payload requires chatId', { code: ErrorCodes.VALIDATION_ERROR });
    return chatId;
}

function storyScope(storyId) {
    return { kind: 'story', id: storyId, label: storyId, metadata: { owner: storyId, shared: false } };
}

function collectEvidence(records) {
    const out = [];
    const seen = new Set();
    for (const record of records) {
        for (const evidence of Array.isArray(record?.sourceEvidence) ? record.sourceEvidence : []) {
            if (!isPlainObject(evidence)) continue;
            const key = `${evidence.ref || ''}|${evidence.messageId || ''}|${evidence.kind || ''}|${evidence.excerpt || ''}`;
            if (seen.has(key)) continue;
            seen.add(key);
            out.push(deepClone(evidence));
        }
    }
    return out;
}

export function createJobHandlersModule() {
    let unbinders = [];
    return defineModule({
        id: 'jobs.handlers',
        layer: 'ui',
        version: '2.0.0',
        description: 'Built-in job handlers integrating persistence, ingestion, WKW, reconciliation, recaps, indexing, maintenance and views',
        dependencies: ['domain.canonical', 'persistence.canonical', 'jobs.service', 'ingestion.service', 'wkw.service', 'reconciliation.service', 'views.service'],
        optionalDependencies: ['extraction.ai'],
        provides: ['jobs.handlers'],
        requires: ['domain.canonical', 'persistence.canonical', 'jobs.service', 'ingestion.service', 'wkw.service', 'reconciliation.service', 'views.service'],
        init(ctx) {
            const canonical = ctx.getService('domain.canonical');
            const store = ctx.getService('persistence.canonical');
            const jobs = ctx.getService('jobs.service');
            const ingestion = ctx.getService('ingestion.service');
            const wkw = ctx.getService('wkw.service');
            const reconciliation = ctx.getService('reconciliation.service');
            const views = ctx.getService('views.service');
            const aiBackend = ctx.hasService('extraction.ai') ? ctx.getService('extraction.ai') : null;

            const loadDoc = async (chatId, now) => {
                const existing = await store.load(chatId, { now });
                return existing || canonical.createCanonicalDocument({ metadata: { chatId } }, { now });
            };

            const updateViews = async (doc, { storyId, changedRecordIds, includeGlobal = false, now }) => {
                if (!storyId) return null;
                try {
                    return views.updateViews(doc, { storyId, changedRecordIds, includeGlobal, now });
                } catch (error) {
                    ctx.logger.warn('View update after job failed', { error });
                    return null;
                }
            };

            unbinders = [
                jobs.registerHandler('ingestion.ingestChat', async ({ payload, signal, logger, isStale, updateCheckpoint }) => {
                    const chatId = requireChatId(payload);
                    const now = Number.isFinite(payload.now) ? payload.now : ctx.clock();
                    const doc = await loadDoc(chatId, now);
                    const platformChat = payload.usePlatformChat && typeof ctx.platform?.getChat === 'function' ? ctx.platform.getChat() : null;
                    const snapshot = payload.snapshot || (platformChat ? { chatId, messages: platformChat } : null);
                    if (!snapshot) throw new NexusError('ingestion.ingestChat requires a snapshot or platform chat', { code: ErrorCodes.VALIDATION_ERROR });
                    const result = await ingestion.ingestChat(doc, snapshot, { ...(payload.options || {}), signal, now });
                    if (isStale?.()) return { stale: true };
                    await store.save(chatId, result.doc, { now });
                    await updateCheckpoint?.({ processedMessageIds: result.report.processedMessageIds, added: result.report.added, edited: result.report.edited });
                    const storyId = payload.storyId || payload.snapshot?.chatId || chatId;
                    await updateViews(result.doc, { storyId, changedRecordIds: result.report.recordIds, includeGlobal: Boolean(payload.includeGlobal), now });
                    logger.debug('Ingestion job completed', { chatId, added: result.report.added, edited: result.report.edited });
                    return { report: result.report };
                }),
                jobs.registerHandler('ingestion.ingestMessage', async ({ payload, signal, logger, isStale, updateCheckpoint }) => {
                    const chatId = requireChatId(payload);
                    const now = Number.isFinite(payload.now) ? payload.now : ctx.clock();
                    const doc = await loadDoc(chatId, now);
                    const event = isPlainObject(payload.event) ? payload.event : {};
                    const result = await ingestion.ingestMessageEvent(doc, { ...event, chatId }, { ...(payload.options || {}), signal, now });
                    if (isStale?.()) return { stale: true };
                    await store.save(chatId, result.doc, { now });
                    await updateCheckpoint?.({
                        processedMessageIds: result.report.processedMessageIds,
                        deletedMessageIds: result.report.deletedMessageIds,
                        eventType: result.report.eventType,
                    });
                    const storyId = payload.storyId || chatId;
                    await updateViews(result.doc, { storyId, changedRecordIds: result.report.recordIds, includeGlobal: Boolean(payload.includeGlobal), now });
                    logger.debug('Incremental ingestion job completed', { chatId, eventType: result.report.eventType, added: result.report.added, edited: result.report.edited, deleted: result.report.deleted });
                    return { report: result.report };
                }),
                jobs.registerHandler('memory.manualExtract', async ({ payload, signal, logger, isStale, updateCheckpoint }) => {
                    const chatId = requireChatId(payload);
                    const now = Number.isFinite(payload.now) ? payload.now : ctx.clock();
                    const platformChat = payload.usePlatformChat && typeof ctx.platform?.getChat === 'function' ? ctx.platform.getChat() : null;
                    const messages = Array.isArray(payload.messages) ? payload.messages : (platformChat || []);
                    const range = isPlainObject(payload.messageRange) ? payload.messageRange : {};
                    const start = Number.isInteger(range.start) ? range.start : 0;
                    const end = Number.isInteger(range.end) ? range.end : messages.length - 1;
                    if (!messages.length || start < 0 || end < start || end >= messages.length) {
                        throw new NexusError('Manual extraction requires a valid, non-empty message range', { code: ErrorCodes.VALIDATION_ERROR });
                    }
                    const allowedCategories = new Set(['dynamic_wiki', 'character_states', 'wkw']);
                    const categories = [...new Set(Array.isArray(payload.categories) ? payload.categories : [])];
                    if (!categories.length || categories.some(category => !allowedCategories.has(category))) {
                        throw new NexusError('Manual extraction requires at least one valid memory category', { code: ErrorCodes.VALIDATION_ERROR });
                    }
                    const selectedMessages = messages.slice(start, end + 1);
                    const recordTypes = [];
                    if (categories.includes('dynamic_wiki')) recordTypes.push('fact', 'event', 'relationship', 'rule');
                    if (categories.includes('character_states')) recordTypes.push('state', 'knowledge_claim');
                    let doc = await loadDoc(chatId, now);
                    const changedRecordIds = new Set();
                    const ingestionReports = [];
                    const engineErrors = [];
                    await updateCheckpoint?.({
                        stage: recordTypes.length ? 'canonical' : 'wkw',
                        processed: 0,
                        total: selectedMessages.length,
                        categories,
                    });
                    if (recordTypes.length) {
                        try {
                            for (let offset = 0; offset < selectedMessages.length; offset++) {
                                if (signal?.aborted) throw signal.reason || new Error('Manual extraction cancelled');
                                if (isStale?.()) return { stale: true };
                                const message = selectedMessages[offset];
                                const absoluteIndex = start + offset;
                                const messageId = message?.id ?? message?.messageId ?? message?.extra?.id;
                                const result = await ingestion.ingestMessageEvent(doc, {
                                    type: 'received',
                                    index: absoluteIndex,
                                    ...(messageId !== undefined && messageId !== null ? { messageId: String(messageId) } : {}),
                                    message,
                                }, {
                                    now, signal, useProvidedDoc: true, forceReprocess: true, recordTypes,
                                });
                                doc = result.doc;
                                ingestionReports.push(result.report);
                                for (const id of result.report.recordIds || []) changedRecordIds.add(id);
                                await updateCheckpoint?.({
                                    stage: 'canonical',
                                    processed: offset + 1,
                                    total: selectedMessages.length,
                                    categories,
                                    processedMessageIds: ingestionReports.flatMap(item => item.processedMessageIds || []),
                                });
                            }
                        } catch (error) {
                            if (signal?.aborted) throw error;
                            engineErrors.push({ engine: categories.filter(category => category !== 'wkw').join('+'), message: String(error?.message || error) });
                            logger.warn('Manual canonical extraction engine failed; continuing with other selected engines', { error });
                        }
                    }
                    let wkwReport = null;
                    if (categories.includes('wkw')) {
                        try {
                            await updateCheckpoint?.({
                                stage: 'wkw',
                                processed: 0,
                                total: selectedMessages.length,
                                categories,
                            });
                            const result = await wkw.extractManual(doc, {
                                chatId, messages, now, signal, manual: true,
                                reprocessSelected: true, messageRange: { start, end },
                                onProgress: async progress => updateCheckpoint?.({
                                    stage: 'wkw',
                                    processed: progress.processedMessages,
                                    total: selectedMessages.length,
                                    categories,
                                    cycle: progress.cycle,
                                    totalCycles: progress.totalCycles,
                                }),
                            });
                            doc = result.doc;
                            wkwReport = result.report;
                            for (const id of result.report.recordIds || []) changedRecordIds.add(id);
                        } catch (error) {
                            if (signal?.aborted) throw error;
                            engineErrors.push({ engine: 'wkw', message: String(error?.message || error) });
                            logger.warn('Manual WKW extraction failed; preserving other engine results', { error });
                        }
                    }
                    if (isStale?.()) return { stale: true };
                    await updateCheckpoint?.({
                        stage: 'saving',
                        processed: selectedMessages.length,
                        total: selectedMessages.length,
                        categories,
                    });
                    await store.save(chatId, doc, { now });
                    await updateViews(doc, {
                        storyId: payload.storyId || chatId,
                        changedRecordIds: [...changedRecordIds],
                        includeGlobal: Boolean(payload.includeGlobal),
                        now,
                    });
                    logger.debug('Manual memory extraction completed', { chatId, categories, start, end, wkwCycles: wkwReport?.cycles || 0 });
                    return {
                        categories,
                        messageRange: { start, end },
                        messageCount: selectedMessages.length,
                        ingestion: {
                            processedMessages: ingestionReports.reduce((sum, item) => sum + (item.processedMessageIds || []).length, 0),
                            recordIds: [...changedRecordIds],
                            reports: ingestionReports,
                        },
                        wkw: wkwReport,
                        errors: engineErrors,
                        partial: engineErrors.length > 0,
                    };
                }),
                jobs.registerHandler('wkw.extract', async ({ payload, signal, logger, isStale, updateCheckpoint }) => {
                    const chatId = requireChatId(payload);
                    const now = Number.isFinite(payload.now) ? payload.now : ctx.clock();
                    const doc = await loadDoc(chatId, now);
                    const platformChat = payload.usePlatformChat && typeof ctx.platform?.getChat === 'function' ? ctx.platform.getChat() : null;
                    const messages = Array.isArray(payload.messages) ? payload.messages : (platformChat || undefined);
                    const snapshot = payload.snapshot || (platformChat ? { chatId, messages: platformChat } : undefined);
                    const extractionOptions = {
                        ...(payload.options || {}),
                        chatId,
                        messages,
                        snapshot,
                        signal,
                        now,
                        manual: payload.manual === true || payload.options?.manual === true,
                        messageRange: payload.messageRange || payload.options?.messageRange,
                        reprocessSelected: payload.reprocessSelected === true || payload.options?.reprocessSelected === true,
                    };
                    const result = extractionOptions.manual
                        ? await wkw.extractManual(doc, extractionOptions)
                        : await wkw.runExtraction(doc, extractionOptions);
                    if (isStale?.()) return { stale: true };
                    await store.save(chatId, result.doc, { now });
                    await updateCheckpoint?.({ processedMessageIds: result.report.processedMessageIds, cycles: result.report.cycles });
                    const storyId = payload.storyId || chatId;
                    await updateViews(result.doc, { storyId, changedRecordIds: result.report.recordIds, includeGlobal: Boolean(payload.includeGlobal), now });
                    logger.debug('WKW job completed', { chatId, cycles: result.report.cycles, created: result.report.createdRecords });
                    return { report: result.report };
                }),
                jobs.registerHandler('reconciliation.reconcile', async ({ payload, signal, logger, isStale, updateCheckpoint }) => {
                    const chatId = requireChatId(payload);
                    const now = Number.isFinite(payload.now) ? payload.now : ctx.clock();
                    const doc = await loadDoc(chatId, now);
                    let params = isPlainObject(payload.params) ? { ...payload.params } : {};
                    if (aiBackend && payload.useAi !== false && aiBackend.isFeatureEnabled('reconciliation') && params.recordId) {
                        const record = canonical.getRecordById(doc, params.recordId);
                        if (record) {
                            params = await aiReconcileParams(aiBackend, { record, params, logger, signal });
                        }
                    }
                    const result = reconciliation.reconcileRecord(doc, { ...params, now });
                    if (isStale?.()) return { stale: true };
                    await store.save(chatId, result.doc, { now });
                    await updateCheckpoint?.({ decisionId: result.result?.decisionId || null });
                    const changedRecordIds = (result.result?.affectedRecords || []).map(record => record.recordId).filter(Boolean);
                    const storyId = payload.storyId || chatId;
                    await updateViews(result.doc, { storyId, changedRecordIds, includeGlobal: Boolean(payload.includeGlobal), now });
                    logger.debug('Reconciliation job completed', { chatId, decision: result.result?.decision });
                    return { result: result.result };
                }),
                jobs.registerHandler('recap.generate', async ({ payload, signal, logger, isStale, updateCheckpoint }) => {
                    const chatId = requireChatId(payload);
                    const now = Number.isFinite(payload.now) ? payload.now : ctx.clock();
                    const storyId = String(payload.storyId || chatId);
                    const doc = await loadDoc(chatId, now);
                    const recapView = views.getView(doc, 'rolling_recaps', { storyId, includeGlobal: Boolean(payload.includeGlobal) });
                    const events = recapView.sections?.events || [];
                    const relationships = recapView.sections?.relationships || [];
                    const developments = recapView.sections?.characterDevelopments || [];
                    const lines = [
                        ...events.map(entry => entry.text || entry.title),
                        ...relationships.map(entry => entry.title),
                        ...developments.map(entry => entry.text),
                    ].filter(Boolean).slice(0, 20);
                    const sequence = Number.isFinite(payload.sequence) ? payload.sequence : (doc.records.filter(record => record.type === 'recap').length + 1);
                    let title = payload.title || `Recap ${sequence}`;
                    let summary = String(payload.summary || lines.join(' ') || 'No new recap content.').trim();
                    if (aiBackend && payload.useAi !== false && aiBackend.isFeatureEnabled('recaps') && !payload.summary) {
                        try {
                            const recentMessages = typeof ctx.platform?.getChat === 'function' ? ctx.platform.getChat().slice(-12) : [];
                            const prompt = buildRecapPrompt({ events, relationships, developments, recentMessages, storyId, sequence });
                            const parsed = await aiBackend.generateJson({
                                messages: [
                                    { role: 'system', content: 'You are a precise continuity recap writer. Output strict JSON only.' },
                                    { role: 'user', content: prompt },
                                ],
                                signal,
                            });
                            const aiRecap = normalizeAiRecap(parsed, { title, sequence });
                            if (aiRecap) {
                                title = payload.title || aiRecap.title;
                                summary = aiRecap.summary;
                            }
                        } catch (error) {
                            if (signal?.aborted || error?.name === 'AbortError' || error?.cause?.name === 'AbortError') throw error;
                            logger.warn('AI recap generation failed; using deterministic recap', { error });
                        }
                    }
                    const eventIds = Array.isArray(payload.eventIds) ? payload.eventIds : events.map(entry => entry.recordId).filter(Boolean);
                    const actorIds = Array.isArray(payload.actorIds) ? payload.actorIds : [];
                    const recapId = payload.recapId || canonical.stableId('recap', `job:${chatId}:${storyId}:${sequence}:${eventIds.join(',')}`);
                    const referenced = eventIds.map(id => canonical.getRecordById(doc, id)).filter(Boolean);
                    const evidence = Array.isArray(payload.evidence) ? payload.evidence.filter(isPlainObject) : collectEvidence(referenced);
                    const existing = canonical.getRecordById(doc, recapId);
                    let recap;
                    if (existing) {
                        recap = canonical.updateRecord(existing, {
                            title: payload.title || existing.title || title,
                            summary,
                            eventIds,
                            actorIds,
                            sequence,
                            sourceEvidence: evidence.length ? evidence : existing.sourceEvidence,
                        }, { now, reason: 'recap generation', changedBy: 'jobs' });
                        const index = doc.records.findIndex(record => record.id === recapId);
                        doc.records[index] = recap;
                    } else {
                        recap = canonical.createRecord('recap', {
                            id: recapId,
                            title,
                            summary,
                            eventIds,
                            actorIds,
                            sequence,
                            scope: storyScope(storyId),
                            sourceEvidence: evidence,
                            confidence: 0.8,
                            lifecycle: { status: 'active' },
                            protection: { level: 'none', locked: false },
                            revision: { number: 1 },
                            metadata: { createdBy: 'jobs' },
                            extensions: { epistemic: { kind: 'direct_statement', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['direct_statement'] } },
                        }, { now });
                        doc.records.push(recap);
                    }
                    if (isStale?.()) return { stale: true };
                    await store.save(chatId, doc, { now });
                    await updateCheckpoint?.({ recapId });
                    await updateViews(doc, { storyId, changedRecordIds: [recapId], includeGlobal: Boolean(payload.includeGlobal), now });
                    logger.debug('Recap generation job completed', { chatId, recapId, sequence });
                    return { recapId, title, summary, created: !existing };
                }),
                jobs.registerHandler('indexing.rebuild', async ({ payload, isStale }) => {
                    const chatId = requireChatId(payload);
                    const now = Number.isFinite(payload.now) ? payload.now : ctx.clock();
                    const doc = await store.load(chatId, { now });
                    if (!doc) return { ok: false, reason: 'no-document' };
                    if (typeof store.rebuildIndexes !== 'function') return { ok: false, reason: 'indexing-unavailable' };
                    if (isStale?.()) return { stale: true };
                    const index = await store.rebuildIndexes(chatId, doc, { now });
                    return { ok: true, recordCount: index?.recordCount ?? doc.records.length };
                }),
                jobs.registerHandler('maintenance.run', async ({ payload }) => {
                    const chatId = payload?.chatId ? String(payload.chatId) : null;
                    const report = { prunedSnapshots: 0, clearedJobs: 0 };
                    if (chatId && typeof store.pruneSnapshots === 'function') {
                        report.prunedSnapshots = await store.pruneSnapshots(chatId, { maxSnapshots: payload.maxSnapshots });
                    }
                    report.clearedJobs = await jobs.clearCompleted({ olderThanMs: Number.isFinite(payload?.olderThanMs) ? payload.olderThanMs : 0 });
                    return report;
                }),
                jobs.registerHandler('views.update', async ({ payload }) => {
                    const chatId = requireChatId(payload);
                    const now = Number.isFinite(payload.now) ? payload.now : ctx.clock();
                    const doc = await store.load(chatId, { now });
                    if (!doc) return { ok: false, reason: 'no-document' };
                    const storyId = payload.storyId || chatId;
                    return views.updateViews(doc, {
                        storyId,
                        changedRecordIds: payload.changedRecordIds || [],
                        includeGlobal: Boolean(payload.includeGlobal),
                        now,
                    });
                }),
            ];
            const service = {
                handlers: jobs.listHandlers(),
                scheduleWkwExtraction(payload, options = {}) {
                    const chatId = requireChatId(payload);
                    const delayMs = Number.isFinite(options.delayMs)
                        ? options.delayMs
                        : (ctx.config?.get('jobs.wkwDebounceMs') ?? 15000);
                    return jobs.debounceJob('wkw.extract', payload, {
                        ...options,
                        delayMs,
                        dedupeKey: options.dedupeKey || `wkw:${chatId}`,
                        orderingKey: options.orderingKey || `wkw:${chatId}`,
                        scopeKey: chatId,
                    });
                },
                handleChatChange(chatId, options = {}) {
                    return jobs.handleChatChange(chatId, options);
                },
                cleanup(options = {}) {
                    return jobs.cleanup(options);
                },
            };
            ctx.provide('jobs.handlers', service);
        },
        dispose() {
            for (const unbind of unbinders.splice(0)) {
                try { unbind(); } catch { /* ignore */ }
            }
        },
    });
}
