import { ErrorCodes, NexusError } from '../core/errors.js';
import { defineModule } from '../core/module.js';
import { sleep } from '../core/async.js';
import { deepClone, deepMerge, isPlainObject } from '../core/validation.js';
import {
    buildEvidence,
    computeEpistemic,
    extractGenuineTimestamp,
    getMessageText,
    getSpeakerAttribution,
    hashContent,
    mergeEvidence,
} from '../ingestion/evidence.js';
import {
    buildKnowledgeIndex,
    estimateTokens,
    findRelevantKnowledge,
    getWkwFact,
    indexRecord,
    normalizeFact,
    tokenizeFact,
    updateIndexedRecord,
} from './knowledge-index.js';
import { buildWkwExtractionPrompt } from './prompt.js';
import { defaultWkwExtractor, createAiWkwExtractor } from './extractor.js';
import { normalizeWkwSettings } from './settings.js';

function isoNow(now) {
    const value = Number.isFinite(now) ? now : Date.now();
    return new Date(value).toISOString();
}

function getExplicitMessageId(message) {
    if (!isPlainObject(message)) return null;
    const raw = message.id ?? message.messageId ?? message.extra?.id;
    if (raw === undefined || raw === null) return null;
    const value = String(raw).trim();
    return value || null;
}

function conciseMemoryTitle(value) {
    const source = String(value ?? '').replace(/\s+/g, ' ').trim();
    if (!source) return '';
    const sentence = source.split(/(?<=[.!?])\s+/)[0] || source;
    const stop = new Set(['the', 'a', 'an', 'has', 'have', 'had', 'is', 'are', 'was', 'were', 'been', 'being', 'to', 'of', 'in', 'on', 'at', 'and', 'that', 'which', 'who', 'with', 'by', 'for', 'from', 'their', 'them', 'they', 'it', 'its', 'as', 'after', 'before']);
    const words = sentence.replace(/[^\p{L}\p{N}'’-]+/gu, ' ').split(/\s+/).filter(word => word && !stop.has(word.toLocaleLowerCase()));
    const compact = words.slice(0, 7).map(word => word.charAt(0).toLocaleUpperCase() + word.slice(1)).join(' ').replace(/[.!?;:,]+$/g, '');
    if (!compact) return sentence.length > 64 ? sentence.slice(0, 61).trimEnd() + '…' : sentence;
    return compact.length > 64 ? compact.slice(0, 61).trimEnd() + '…' : compact;
}

function uniqueStrings(values) {
    const seen = new Set();
    const out = [];
    for (const value of values) {
        const text = String(value ?? '').trim();
        if (!text) continue;
        const key = text.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(text);
    }
    return out;
}

function mergeFalseBeliefs(existing, incoming) {
    const out = [];
    const seen = new Set();
    for (const item of [...(Array.isArray(existing) ? existing : []), ...(Array.isArray(incoming) ? incoming : [])]) {
        if (!isPlainObject(item)) continue;
        const key = `${String(item.character ?? '').toLowerCase()}|${String(item.belief ?? '').toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(deepClone(item));
    }
    return out;
}

function jaccardTokens(left, right) {
    const a = new Set(left);
    const b = new Set(right);
    if (!a.size || !b.size) return 0;
    let intersection = 0;
    for (const token of a) if (b.has(token)) intersection++;
    const union = new Set([...a, ...b]).size;
    return union ? intersection / union : 0;
}

function skippedReport(chatId, reason, extra = {}) {
    return {
        chatId,
        skipped: true,
        reason,
        cycles: 0,
        processedMessageIds: [],
        extractedItems: 0,
        createdRecords: 0,
        updatedRecords: 0,
        recordIds: [],
        retries: 0,
        promptTokens: 0,
        deferred: 0,
        errors: [],
        ...extra,
    };
}

export class WkwExtractionEngine {
    constructor({ canonical, identity, ingestion = null, aiBackend = null, config = null, logger = null, events = null, async = null, clock = Date.now, extractor = null } = {}) {
        if (!canonical) throw new NexusError('Canonical model service is required', { code: ErrorCodes.VALIDATION_ERROR });
        if (!identity) throw new NexusError('Entity identity service is required', { code: ErrorCodes.VALIDATION_ERROR });
        this.canonical = canonical;
        this.identity = identity;
        this.ingestion = ingestion;
        this.aiBackend = aiBackend;
        this.config = config;
        this.logger = logger;
        this.events = events;
        this.async = async;
        this.clock = clock;
        this.extractor = extractor;
    }

    getSettings(overrides = {}) {
        const base = this.config?.get('wkw') || {};
        return normalizeWkwSettings(deepMerge(base, isPlainObject(overrides) ? overrides : {}));
    }

    _resolveChatId(doc, options) {
        if (options.chatId) return String(options.chatId);
        if (isPlainObject(doc) && doc.metadata?.chatId) return String(doc.metadata.chatId);
        if (isPlainObject(doc) && doc.extensions?.wkw?.chatId) return String(doc.extensions.wkw.chatId);
        return 'default';
    }

    _getState(doc, chatId, iso) {
        const existing = doc.extensions?.wkw;
        if (!isPlainObject(existing) || existing.chatId !== chatId) {
            return {
                version: 1,
                chatId,
                processedHashes: {},
                processedRevisions: {},
                messageSignatures: {},
                lastProcessedIndex: -1,
                lastProcessedMessageId: null,
                cycles: 0,
                lastRunAt: null,
                lastError: null,
                retryCount: 0,
                createdAt: iso,
            };
        }
        const state = deepClone(existing);
        if (!isPlainObject(state.processedHashes)) state.processedHashes = {};
        if (!isPlainObject(state.processedRevisions)) state.processedRevisions = {};
        if (!isPlainObject(state.messageSignatures)) state.messageSignatures = {};
        if (!Number.isInteger(state.lastProcessedIndex)) state.lastProcessedIndex = -1;
        if (!Number.isInteger(state.cycles)) state.cycles = 0;
        return state;
    }

    _buildDescriptors(messages, chatId, state) {
        const signatureCounts = new Map();
        const claimedLegacyIds = new Set();
        const knownSignatures = new Map(Object.entries(state.messageSignatures || {}));
        return messages.map((rawMessage, index) => {
            const message = isPlainObject(rawMessage) ? rawMessage : { mes: String(rawMessage ?? '') };
            const text = getMessageText(message);
            const contentHash = hashContent(text);
            const speaker = getSpeakerAttribution(message);
            const timestamp = extractGenuineTimestamp(message);
            const explicitId = getExplicitMessageId(message);
            const swipeId = message.swipe_id ?? message.swipeId ?? null;
            const identitySeed = timestamp
                ? `${chatId}|time:${timestamp}|speaker:${speaker.name}|user:${Boolean(speaker.isUser)}|system:${Boolean(speaker.isSystem)}`
                : `${chatId}|content:${contentHash}|speaker:${speaker.name}|user:${Boolean(speaker.isUser)}|system:${Boolean(speaker.isSystem)}`;
            const occurrence = signatureCounts.get(identitySeed) || 0;
            signatureCounts.set(identitySeed, occurrence + 1);
            const signature = `${identitySeed}|duplicate:${occurrence}`;
            let id = explicitId;
            if (!id) {
                const known = [...knownSignatures.entries()].find(([, value]) => value === signature);
                if (known) id = known[0];
            }
            if (!id) {
                const legacy = Object.entries(state.processedHashes || {})
                    .find(([key, hash]) => /^msg_\d+$/.test(key) && !claimedLegacyIds.has(key) && hash === contentHash);
                if (legacy) id = legacy[0];
            }
            if (!id) id = `msg_${hashContent(signature)}`;
            claimedLegacyIds.add(id);
            state.messageSignatures[id] = signature;
            let revision;
            if (Number.isInteger(message.revision)) revision = message.revision;
            else if (state.processedHashes[id] === undefined) revision = 1;
            else if (state.processedHashes[id] === contentHash) revision = state.processedRevisions[id] || 1;
            else revision = (state.processedRevisions[id] || 1) + 1;
            return {
                id,
                signature,
                index,
                message,
                text,
                contentHash,
                speaker,
                timestamp,
                revision,
                swipeId,
                isUser: speaker.isUser,
                isSystem: speaker.isSystem,
            };
        });
    }

    _pendingDescriptors(descriptors, state) {
        return descriptors.filter(descriptor => state.processedHashes[descriptor.id] !== descriptor.contentHash);
    }

    _buildFallbackEvidence(descriptor, chatId, fact, item) {
        if (!descriptor) return null;
        return buildEvidence({
            kind: item.evidenceKind || 'direct_statement',
            messageId: descriptor.id,
            messageIndex: descriptor.index,
            chatId,
            speaker: descriptor.speaker.name,
            timestamp: descriptor.timestamp,
            excerpt: fact,
            confidence: Number.isFinite(item.confidence) ? item.confidence : 0.8,
            messageRevision: descriptor.revision,
            contentHash: descriptor.contentHash,
            swipeId: descriptor.swipeId,
            isUser: descriptor.isUser,
            isSystem: descriptor.isSystem,
        });
    }

    _retractChangedMessages(workingDoc, index, batch, state, { now }) {
        const iso = isoNow(now);
        const changedIds = new Set(batch
            .filter(descriptor => state.processedHashes[descriptor.id] !== undefined && state.processedHashes[descriptor.id] !== descriptor.contentHash)
            .map(descriptor => descriptor.id));
        if (!changedIds.size) return workingDoc;
        for (const record of [...index.recordsById.values()]) {
            if (!Array.isArray(record.sourceEvidence)) continue;
            if (!record.sourceEvidence.some(item => changedIds.has(item?.messageId) && !item.retracted)) continue;
            const newEvidence = record.sourceEvidence.map(item => (changedIds.has(item?.messageId) && !item.retracted
                ? { ...item, retracted: true, retractedAt: iso, retractionReason: 'source message changed' }
                : item));
            const active = newEvidence.filter(item => isPlainObject(item) && !item.retracted);
            let updated;
            if (active.length === 0) {
                const lifecycle = {
                    ...(isPlainObject(record.lifecycle) ? record.lifecycle : {}),
                    status: 'superseded',
                    changedAt: iso,
                    changedBy: 'wkw',
                    reason: 'source message changed',
                };
                updated = this.canonical.updateRecord(record, { sourceEvidence: newEvidence, lifecycle }, { now, reason: 'source message changed', changedBy: 'wkw' });
            } else {
                const epistemic = computeEpistemic(newEvidence, null);
                updated = this.canonical.updateRecord(record, {
                    sourceEvidence: newEvidence,
                    extensions: { ...(isPlainObject(record.extensions) ? record.extensions : {}), epistemic },
                }, { now, reason: 'source message changed', changedBy: 'wkw' });
            }
            const recordIndex = index.recordIndexById.get(record.id);
            workingDoc.records[recordIndex] = updated;
            updateIndexedRecord(index, updated, recordIndex);
        }
        return workingDoc;
    }

    _applyItems(workingDoc, index, items, { chatId, now, settings, resolveCharacterId, fallbackDescriptor }) {
        const accepted = Array.isArray(items) ? items.slice(0, settings.maxRecordsPerCycle) : [];
        let createdRecords = 0;
        let updatedRecords = 0;
        const recordIds = [];
        for (const rawItem of accepted) {
            if (!isPlainObject(rawItem)) continue;
            const fact = String(rawItem.fact ?? rawItem.claim ?? '').trim();
            if (!fact) continue;
            const normalizedFact = normalizeFact(fact);
            if (!normalizedFact) continue;
            const knownBy = uniqueStrings(rawItem.knownBy);
            const unknownTo = uniqueStrings(rawItem.unknownTo);
            const suspectedBy = uniqueStrings(rawItem.suspectedBy);
            const hidingFrom = uniqueStrings(rawItem.hidingFrom);
            const falseBeliefs = Array.isArray(rawItem.falseBeliefs) ? rawItem.falseBeliefs.filter(isPlainObject).map(deepClone) : [];
            const knownByIds = knownBy.map(resolveCharacterId).filter(Boolean);
            const unknownToIds = unknownTo.map(resolveCharacterId).filter(Boolean);
            const suspectedByIds = suspectedBy.map(resolveCharacterId).filter(Boolean);
            const hidingFromIds = hidingFrom.map(resolveCharacterId).filter(Boolean);
            const subjectId = rawItem.subjectName ? resolveCharacterId(rawItem.subjectName) : null;

            let evidenceList = [];
            if (isPlainObject(rawItem.evidence)) evidenceList.push(rawItem.evidence);
            if (Array.isArray(rawItem.sourceEvidence)) evidenceList.push(...rawItem.sourceEvidence.filter(isPlainObject));
            if (!evidenceList.length) {
                const fallback = this._buildFallbackEvidence(fallbackDescriptor, chatId, fact, rawItem);
                if (fallback) evidenceList.push(fallback);
            }
            if (!evidenceList.length) continue;

            let existingId = index.byNormalizedFact.get(normalizedFact) || null;
            if (!existingId) {
                const tokens = tokenizeFact(fact);
                const candidateIds = new Set();
                for (const token of tokens) {
                    const postings = index.tokenIndex.get(token);
                    if (!postings) continue;
                    for (const id of postings) candidateIds.add(id);
                }
                let bestScore = 0;
                for (const candidateId of candidateIds) {
                    const candidateTokens = index.tokensById.get(candidateId) || [];
                    const score = jaccardTokens(tokens, candidateTokens);
                    if (score > bestScore) {
                        bestScore = score;
                        existingId = candidateId;
                    }
                }
                if (bestScore < 0.85) existingId = null;
            }
            const existing = existingId ? index.recordsById.get(existingId) : null;
            const existingWkw = isPlainObject(existing?.extensions?.wkw) ? existing.extensions.wkw : {};

            let mergedKnownBy = uniqueStrings(existingWkw.knownBy || []);
            let mergedUnknownTo = uniqueStrings(existingWkw.unknownTo || []);
            for (const name of knownBy) {
                mergedKnownBy = uniqueStrings([...mergedKnownBy, name]);
                mergedUnknownTo = mergedUnknownTo.filter(item => item.toLowerCase() !== name.toLowerCase());
            }
            for (const name of unknownTo) {
                mergedUnknownTo = uniqueStrings([...mergedUnknownTo, name]);
                mergedKnownBy = mergedKnownBy.filter(item => item.toLowerCase() !== name.toLowerCase());
            }
            let mergedKnownByIds = uniqueStrings(existingWkw.knownByIds || []);
            let mergedUnknownToIds = uniqueStrings(existingWkw.unknownToIds || []);
            for (const id of knownByIds) {
                mergedKnownByIds = uniqueStrings([...mergedKnownByIds, id]);
                mergedUnknownToIds = mergedUnknownToIds.filter(item => item !== id);
            }
            for (const id of unknownToIds) {
                mergedUnknownToIds = uniqueStrings([...mergedUnknownToIds, id]);
                mergedKnownByIds = mergedKnownByIds.filter(item => item !== id);
            }
            const mergedSuspectedBy = uniqueStrings([...(existingWkw.suspectedBy || []), ...suspectedBy]);
            const mergedHidingFrom = uniqueStrings([...(existingWkw.hidingFrom || []), ...hidingFrom]);
            const mergedFalseBeliefs = mergeFalseBeliefs(existingWkw.falseBeliefs, falseBeliefs);
            const mergedEvidence = evidenceList.reduce((list, evidence) => mergeEvidence(list, evidence), Array.isArray(existing?.sourceEvidence) ? existing.sourceEvidence : []);
            const epistemic = computeEpistemic(mergedEvidence, rawItem.evidenceKind || evidenceList[0]?.kind || 'direct_statement');
            const knowledgeState = mergedKnownBy.length ? 'known' : (mergedSuspectedBy.length ? 'suspected' : 'unknown');
            const truthStatus = epistemic.evidenceKinds.includes('user_confirmed_canon')
                ? 'true'
                : (epistemic.evidenceKinds.includes('rumour') ? 'disputed' : 'unknown');
            const holderId = mergedKnownByIds.length === 1 ? mergedKnownByIds[0] : '';
            const mergedWkw = {
                fact,
                normalizedFact,
                knownBy: mergedKnownBy,
                unknownTo: mergedUnknownTo,
                suspectedBy: mergedSuspectedBy,
                falseBeliefs: mergedFalseBeliefs,
                hidingFrom: mergedHidingFrom,
                knownByIds: mergedKnownByIds,
                unknownToIds: mergedUnknownToIds,
                suspectedByIds: uniqueStrings([...(existingWkw.suspectedByIds || []), ...suspectedByIds]),
                hidingFromIds: uniqueStrings([...(existingWkw.hidingFromIds || []), ...hidingFromIds]),
                knowledgeCategory: rawItem.knowledgeCategory || existingWkw.knowledgeCategory || 'general',
                acquisitionMethod: rawItem.acquisitionMethod || existingWkw.acquisitionMethod || 'extraction',
                manualEdited: Boolean(existingWkw.manualEdited || rawItem.manualEdited),
                status: rawItem.status || existingWkw.status || 'active',
                updateCount: (Number.isInteger(existingWkw.updateCount) ? existingWkw.updateCount : 0) + (existing ? 1 : 0),
                lastUpdatedAt: isoNow(now),
                sourceMessageIds: uniqueStrings([...(existingWkw.sourceMessageIds || []), ...evidenceList.map(item => item.messageId).filter(Boolean)]),
            };

            if (existing) {
                const changes = {
                    title: conciseMemoryTitle(rawItem.title || fact),
                    claim: fact,
                    subjectId: subjectId || existing.subjectId || '',
                    holderId,
                    knowledgeState,
                    truthStatus,
                    sourceEvidence: mergedEvidence,
                    confidence: epistemic.confidence,
                    lifecycle: { ...(isPlainObject(existing.lifecycle) ? existing.lifecycle : {}), status: 'active' },
                    extensions: {
                        ...(isPlainObject(existing.extensions) ? existing.extensions : {}),
                        wkw: mergedWkw,
                        epistemic,
                    },
                };
                const updated = this.canonical.updateRecord(existing, changes, { now, reason: 'wkw extraction', changedBy: 'wkw' });
                const recordIndex = index.recordIndexById.get(existing.id);
                workingDoc.records[recordIndex] = updated;
                updateIndexedRecord(index, updated, recordIndex);
                updatedRecords++;
                recordIds.push(updated.id);
            } else {
                const recordId = this.canonical.stableId('knowledge_claim', `wkw:${chatId}:${normalizedFact}`);
                const recordData = {
                    id: recordId,
                    title: conciseMemoryTitle(rawItem.title || fact),
                    claim: fact,
                    subjectId: subjectId || '',
                    holderId,
                    knowledgeState,
                    truthStatus,
                    relatedRecordIds: [],
                    scope: { kind: 'chat', id: chatId },
                    sourceEvidence: mergedEvidence,
                    confidence: epistemic.confidence,
                    lifecycle: { status: 'active' },
                    protection: { level: 'none', locked: false },
                    revision: { number: 1 },
                    metadata: { createdBy: 'wkw', chatId },
                    extensions: { wkw: mergedWkw, epistemic },
                };
                const record = this.canonical.createRecord('knowledge_claim', recordData, { now });
                workingDoc.records.push(record);
                const recordIndex = workingDoc.records.length - 1;
                indexRecord(index, record, recordIndex);
                createdRecords++;
                recordIds.push(record.id);
            }
        }
        return { doc: workingDoc, createdRecords, updatedRecords, acceptedItems: accepted.length, recordIds };
    }

    async runExtraction(doc, options = {}) {
        const now = Number.isFinite(options.now) ? options.now : this.clock();
        const iso = isoNow(now);
        const chatId = this._resolveChatId(doc, options);
        const settings = this.getSettings(options.settings || {});
        if (!settings.enabled && !options.manual) {
            return { doc, report: skippedReport(chatId, 'disabled') };
        }
        if (!options.manual && !settings.autoExtract) {
            return { doc, report: skippedReport(chatId, 'auto-disabled') };
        }
        let workingDoc = this.canonical.normalizeCanonicalDocument(doc, { now });
        const extensions = isPlainObject(workingDoc.extensions) ? workingDoc.extensions : {};
        const state = this._getState(workingDoc, chatId, iso);
        const rawMessages = Array.isArray(options.messages)
            ? options.messages
            : (Array.isArray(options.snapshot?.messages) ? options.snapshot.messages : []);
        if (!rawMessages.length) {
            workingDoc.extensions = { ...extensions, wkw: state };
            return { doc: workingDoc, report: skippedReport(chatId, 'no-messages') };
        }
        const descriptors = this._buildDescriptors(rawMessages, chatId, state);
        const requestedRange = isPlainObject(options.messageRange) ? options.messageRange : null;
        const rangeStart = requestedRange && Number.isFinite(Number(requestedRange.start))
            ? Math.max(0, Math.trunc(Number(requestedRange.start))) : 0;
        const rangeEnd = requestedRange && Number.isFinite(Number(requestedRange.end))
            ? Math.min(descriptors.length - 1, Math.trunc(Number(requestedRange.end))) : descriptors.length - 1;
        const hasExplicitManualRange = Boolean(options.manual && requestedRange);
        const selectedDescriptors = hasExplicitManualRange
            ? descriptors.filter(descriptor => descriptor.index >= rangeStart && descriptor.index <= rangeEnd)
            : descriptors;
        const pendingAll = hasExplicitManualRange && options.reprocessSelected === true
            ? selectedDescriptors
            : this._pendingDescriptors(selectedDescriptors, state);
        if (!pendingAll.length) {
            workingDoc.extensions = { ...extensions, wkw: state };
            return { doc: workingDoc, report: skippedReport(chatId, 'no-new-messages') };
        }
        if (!options.manual && pendingAll.length < settings.messageInterval) {
            workingDoc.extensions = { ...extensions, wkw: state };
            return { doc: workingDoc, report: skippedReport(chatId, 'interval', { pendingCount: pendingAll.length }) };
        }
        // Manual extraction honors the user's selected range; batch/context limits still
        // keep each AI request bounded, but automatic-run caps do not truncate the range.
        const pending = hasExplicitManualRange ? pendingAll : pendingAll.slice(0, settings.maxMessagesPerRun);
        const index = buildKnowledgeIndex(workingDoc);
        const charCache = new Map();
        const resolveCharacterId = name => {
            const clean = String(name ?? '').trim();
            if (!clean) return null;
            const key = clean.toLowerCase();
            if (charCache.has(key)) return charCache.get(key);
            let id = null;
            try {
                const result = this.identity.resolveMention(workingDoc, clean);
                if (result.status === 'resolved') id = result.entityId;
            } catch {
                id = null;
            }
            charCache.set(key, id);
            return id;
        };
        const batches = [];
        for (let i = 0; i < pending.length; i += settings.batchSize) {
            batches.push(pending.slice(i, i + settings.batchSize));
        }
        const maxCycles = hasExplicitManualRange ? batches.length : Math.min(batches.length, settings.maxCyclesPerRun);
        const extractorFn = options.extractor || this.extractor || (this.aiBackend ? createAiWkwExtractor(this.aiBackend, { logger: this.logger }) : defaultWkwExtractor);
        let createdRecords = 0;
        let updatedRecords = 0;
        let extractedItems = 0;
        let retriesTotal = 0;
        let processedCycles = 0;
        let lastPromptTokens = 0;
        const processedMessageIds = [];
        const recordIds = [];
        const errors = [];

        for (let cycle = 0; cycle < maxCycles; cycle++) {
            const batch = batches[cycle];
            const endIndex = batch[batch.length - 1].index;
            const startIndex = Math.max(0, endIndex - settings.contextWindow + 1);
            const rawContext = descriptors.slice(startIndex, endIndex + 1);
            const rawContextText = rawContext.map(descriptor => `${descriptor.speaker.name}: ${descriptor.text}`).join('\n');
            const relevant = findRelevantKnowledge(index, {
                contextText: rawContextText,
                limit: settings.maxRelevantRecords,
                tokenBudget: Math.floor(settings.maxTokenBudget * 0.35),
            });
            const prompt = buildWkwExtractionPrompt({ rawContext, relevantRecords: relevant.records, settings });
            lastPromptTokens = estimateTokens(prompt);
            let items = null;
            let lastError = null;
            let retries = 0;
            for (let attempt = 0; attempt <= settings.maxRetries; attempt++) {
                try {
                    const result = await extractorFn({
                        prompt,
                        messages: batch.map(descriptor => descriptor.message),
                        batch,
                        rawContext,
                        relevantRecords: relevant.records,
                        settings,
                        chatId,
                        cycle: state.cycles + cycle + 1,
                        signal: options.signal,
                    });
                    items = Array.isArray(result) ? result : (Array.isArray(result?.items) ? result.items : []);
                    lastError = null;
                    break;
                } catch (error) {
                    if (options.signal?.aborted) throw error;
                    lastError = error;
                    if (attempt < settings.maxRetries) {
                        retries++;
                        retriesTotal++;
                        if (settings.retryDelayMs > 0) await sleep(settings.retryDelayMs, options.signal);
                    }
                }
            }
            if (lastError) {
                const message = lastError instanceof Error ? lastError.message : String(lastError);
                errors.push({ cycle: state.cycles + cycle + 1, message });
                state.lastError = message;
                state.retryCount = retries;
                state.lastRunAt = iso;
                workingDoc.extensions = { ...workingDoc.extensions, wkw: state };
                return {
                    doc: workingDoc,
                    report: {
                        chatId,
                        manual: Boolean(options.manual),
                        skipped: false,
                        cycles: processedCycles,
                        processedMessageIds,
                        extractedItems,
                        createdRecords,
                        updatedRecords,
                        recordIds: [...new Set(recordIds)],
                        retries: retriesTotal,
                        promptTokens: lastPromptTokens,
                        deferred: pendingAll.length - processedMessageIds.length,
                        errors,
                        state: deepClone(state),
                    },
                };
            }
            workingDoc = this._retractChangedMessages(workingDoc, index, batch, state, { now });
            const fallbackDescriptor = batch[batch.length - 1];
            const applied = this._applyItems(workingDoc, index, items, {
                chatId,
                now,
                settings,
                resolveCharacterId,
                fallbackDescriptor,
            });
            workingDoc = applied.doc;
            createdRecords += applied.createdRecords;
            updatedRecords += applied.updatedRecords;
            extractedItems += applied.acceptedItems;
            recordIds.push(...applied.recordIds);
            for (const descriptor of batch) {
                state.processedHashes[descriptor.id] = descriptor.contentHash;
                state.processedRevisions[descriptor.id] = descriptor.revision;
                state.messageSignatures[descriptor.id] = descriptor.signature;
                state.lastProcessedIndex = Math.max(state.lastProcessedIndex, descriptor.index);
                state.lastProcessedMessageId = descriptor.id;
                processedMessageIds.push(descriptor.id);
            }
            state.cycles = (Number.isInteger(state.cycles) ? state.cycles : 0) + 1;
            state.lastRunAt = iso;
            state.lastError = null;
            state.retryCount = 0;
            processedCycles++;
            if (typeof options.onProgress === 'function') {
                await options.onProgress({
                    processedMessages: processedMessageIds.length,
                    totalMessages: pending.length,
                    cycle: processedCycles,
                    totalCycles: batches.length,
                });
            }
        }

        workingDoc.extensions = { ...workingDoc.extensions, wkw: state };
        const validation = this.canonical.validateCanonicalDocument(workingDoc);
        if (!validation.ok) {
            throw new NexusError('WKW extraction produced an invalid canonical document', {
                code: ErrorCodes.VALIDATION_ERROR,
                details: { errors: validation.errors },
            });
        }
        const report = {
            chatId,
            manual: Boolean(options.manual),
            skipped: false,
            cycles: processedCycles,
            processedMessageIds,
            extractedItems,
            createdRecords,
            updatedRecords,
            recordIds: [...new Set(recordIds)],
            retries: retriesTotal,
            promptTokens: lastPromptTokens,
            deferred: pendingAll.length - processedMessageIds.length,
            errors,
            state: deepClone(state),
        };
        if (this.events) await this.events.emit('wkw:completed', { chatId, report });
        return { doc: workingDoc, report };
    }

    async maybeExtract(doc, options = {}) {
        return this.runExtraction(doc, { ...options, manual: false });
    }

    async extractManual(doc, options = {}) {
        return this.runExtraction(doc, { ...options, manual: true });
    }

    getWkwState(doc) {
        return deepClone(doc?.extensions?.wkw ?? null);
    }

    getWkwRecords(doc) {
        if (!isPlainObject(doc) || !Array.isArray(doc.records)) return [];
        return doc.records.filter(record => record?.type === 'knowledge_claim' && isPlainObject(record.extensions?.wkw));
    }

    isKnownBy(record, character) {
        const wkw = record?.extensions?.wkw;
        if (!isPlainObject(wkw)) return false;
        const value = String(character ?? '').trim();
        if (!value) return false;
        const lower = value.toLowerCase();
        return (Array.isArray(wkw.knownBy) && wkw.knownBy.some(name => String(name).toLowerCase() === lower))
            || (Array.isArray(wkw.knownByIds) && wkw.knownByIds.includes(value));
    }

    isUnknownTo(record, character) {
        const wkw = record?.extensions?.wkw;
        if (!isPlainObject(wkw)) return false;
        const value = String(character ?? '').trim();
        if (!value) return false;
        const lower = value.toLowerCase();
        return (Array.isArray(wkw.unknownTo) && wkw.unknownTo.some(name => String(name).toLowerCase() === lower))
            || (Array.isArray(wkw.unknownToIds) && wkw.unknownToIds.includes(value));
    }

    filterKnowledgeForCharacter(records, character) {
        const list = Array.isArray(records) ? records : this.getWkwRecords(records);
        return list.filter(record => this.isKnownBy(record, character) && !this.isUnknownTo(record, character));
    }

    getRelevantKnowledge(doc, query, { limit = 20, tokenBudget = Infinity } = {}) {
        const index = buildKnowledgeIndex(doc);
        return findRelevantKnowledge(index, { contextText: query, limit, tokenBudget });
    }

    dispose() {
        /* no persistent resources */
    }
}

export function createWkwModule() {
    return defineModule({
        id: 'wkw.service',
        layer: 'extraction',
        version: '2.0.0',
        description: 'Incremental WKW extraction integrated with canonical knowledge records',
        dependencies: ['domain.canonical', 'domain.identity', 'ingestion.service'],
        optionalDependencies: ['extraction.ai'],
        provides: ['wkw.service'],
        requires: ['domain.canonical', 'domain.identity', 'ingestion.service'],
        init(ctx) {
            const engine = new WkwExtractionEngine({
                canonical: ctx.getService('domain.canonical'),
                identity: ctx.getService('domain.identity'),
                ingestion: ctx.getService('ingestion.service'),
                aiBackend: ctx.hasService('extraction.ai') ? ctx.getService('extraction.ai') : null,
                config: ctx.config,
                logger: ctx.logger,
                events: ctx.events,
                async: ctx.async,
                clock: ctx.clock,
            });
            ctx.provide('wkw.service', engine);
        },
        dispose(ctx) {
            if (ctx.hasService('wkw.service')) ctx.getService('wkw.service').dispose();
        },
    });
}
