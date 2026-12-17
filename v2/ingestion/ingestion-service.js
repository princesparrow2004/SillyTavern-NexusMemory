import { ErrorCodes, NexusError } from '../core/errors.js';
import { TaskQueue } from '../core/async.js';
import { defineModule } from '../core/module.js';
import { deepClone, deepMerge, isPlainObject } from '../core/validation.js';
import { PRONOUN_SET } from '../domain/identity/constants.js';
import {
    ESTABLISHED_EVIDENCE_KINDS,
    EVIDENCE_KINDS,
    INGESTION_STATE_VERSION,
} from './constants.js';
import {
    buildEvidence,
    classifyEvidenceKind,
    computeEpistemic,
    extractGenuineTimestamp,
    getEvidenceProfile,
    getMessageText,
    getSpeakerAttribution,
    hashContent,
    isEstablishedTruth,
    mergeEvidence,
} from './evidence.js';
import { extractClaimsFromMessage } from './extraction.js';
import { extractClaimsWithAi } from '../extraction/ai-extractors.js';

const STOPWORDS = new Set([
    'the', 'a', 'an', 'this', 'that', 'these', 'those', 'he', 'she', 'they', 'it',
    'we', 'you', 'i', 'there', 'here', 'someone', 'something', 'anyone', 'everyone',
    'nobody', 'no one', 'user', 'system', 'unknown', 'my', 'your', 'his', 'her',
    'their', 'our', 'its',
]);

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

function ensureUniqueId(baseId, messages, assignedIds) {
    let id = baseId;
    let counter = 2;
    while (messages[id] || assignedIds.has(id)) {
        id = `${baseId}_${counter++}`;
    }
    return id;
}

function looksLikeProperName(name) {
    const clean = String(name ?? '').trim();
    if (clean.length < 2) return false;
    const lower = clean.toLowerCase();
    if (STOPWORDS.has(lower) || PRONOUN_SET.has(lower)) return false;
    const first = clean[0];
    if (!first || first !== first.toUpperCase() || first === first.toLowerCase()) return false;
    return true;
}

export class MessageIngestionService {
    constructor({ canonical, identity, aiBackend = null, logger = null, events = null, async = null, clock = Date.now } = {}) {
        if (!canonical) throw new NexusError('Canonical model service is required', { code: ErrorCodes.VALIDATION_ERROR });
        if (!identity) throw new NexusError('Entity identity service is required', { code: ErrorCodes.VALIDATION_ERROR });
        this.canonical = canonical;
        this.identity = identity;
        this.aiBackend = aiBackend;
        this.logger = logger;
        this.events = events;
        this.async = async;
        this.clock = clock;
        this._queues = new Map();
        this._latestDocs = new Map();
    }

    _getQueue(chatId) {
        if (!this._queues.has(chatId)) {
            this._queues.set(chatId, new TaskQueue({ logger: this.logger, concurrency: 1 }));
        }
        return this._queues.get(chatId);
    }

    _resolveChatId(doc, snapshot, options) {
        if (options.chatId) return String(options.chatId);
        if (isPlainObject(snapshot) && snapshot.chatId) return String(snapshot.chatId);
        if (isPlainObject(doc) && doc.metadata?.chatId) return String(doc.metadata.chatId);
        if (isPlainObject(doc) && doc.extensions?.ingestion?.chatId) return String(doc.extensions.ingestion.chatId);
        return 'default';
    }

    async ingestChat(doc, snapshot, options = {}) {
        const chatId = this._resolveChatId(doc, snapshot, options);
        const queue = this._getQueue(chatId);
        return queue.enqueue(`ingest:${chatId}`, () => this._ingestChatInternal(doc, snapshot, options, chatId), { signal: options.signal });
    }

    async ingestMessageEvent(doc, event = {}, options = {}) {
        const chatId = this._resolveChatId(doc, event, options);
        const queue = this._getQueue(chatId);
        return queue.enqueue(`ingest-event:${chatId}`, () => this._ingestMessageEventInternal(doc, event, options, chatId), { signal: options.signal });
    }

    async _ingestMessageEventInternal(doc, event, options, chatId) {
        const now = Number.isFinite(options.now) ? options.now : this.clock();
        const iso = isoNow(now);
        const baseDoc = options.useProvidedDoc ? doc : (this._latestDocs.get(chatId) || doc);
        let workingDoc = this.canonical.normalizeCanonicalDocument(baseDoc, { now });
        const extensions = isPlainObject(workingDoc.extensions) ? workingDoc.extensions : {};
        let state = isPlainObject(extensions.ingestion) ? extensions.ingestion : null;
        if (!state || state.chatId !== chatId) {
            state = {
                version: INGESTION_STATE_VERSION,
                chatId,
                messages: {},
                order: [],
                lastObservedAt: null,
                createdAt: iso,
                updatedAt: iso,
            };
        }
        if (!isPlainObject(state.messages)) state.messages = {};
        if (!Array.isArray(state.order)) state.order = [];
        const eventType = String(event.type || event.eventType || 'received').toLowerCase();
        const rawIndex = event.index ?? event.messageIndex ?? event.messageId ?? event.id ?? event.mesid;
        const index = Number.isInteger(rawIndex)
            ? rawIndex
            : (rawIndex !== undefined && rawIndex !== null && String(rawIndex).trim() !== '' && Number.isFinite(Number(rawIndex)) ? Number(rawIndex) : null);
        const explicitId = typeof event.messageId === 'string' && event.messageId.trim()
            ? event.messageId.trim()
            : (typeof event.id === 'string' && event.id.trim() ? event.id.trim() : null);
        const message = isPlainObject(event.message)
            ? event.message
            : (event.message !== undefined && event.message !== null ? { mes: String(event.message) } : null);
        const report = {
            skipped: false,
            incremental: true,
            eventType,
            chatId,
            added: 0,
            edited: 0,
            swiped: 0,
            resurrected: 0,
            deleted: 0,
            unchanged: 0,
            processedMessageIds: [],
            deletedMessageIds: [],
            recordIds: [],
        };
        const findEntry = () => {
            if (explicitId && state.messages[explicitId]) return state.messages[explicitId];
            if (index !== null) {
                const activeByIndex = Object.values(state.messages).find(entry => isPlainObject(entry) && entry.index === index && entry.status !== 'deleted');
                if (activeByIndex) return activeByIndex;
                const anyByIndex = Object.values(state.messages).find(entry => isPlainObject(entry) && entry.index === index);
                if (anyByIndex) return anyByIndex;
            }
            if (message) {
                const text = getMessageText(message);
                const contentHash = hashContent(text);
                const speaker = getSpeakerAttribution(message);
                return Object.values(state.messages).find(entry => isPlainObject(entry)
                    && entry.contentHash === contentHash
                    && entry.speaker?.name === speaker.name
                    && Boolean(entry.isUser) === Boolean(speaker.isUser)) || null;
            }
            return null;
        };
        if (eventType === 'deleted') {
            const entry = findEntry();
            if (!entry) {
                report.skipped = true;
                report.reason = 'message-not-found';
                return { doc: workingDoc, report };
            }
            if (entry.status === 'deleted') {
                report.skipped = true;
                report.reason = 'already-deleted';
                report.unchanged = 1;
                return { doc: workingDoc, report };
            }
            entry.status = 'deleted';
            entry.deletedAt = iso;
            entry.revision = (Number.isInteger(entry.revision) ? entry.revision : 1) + 1;
            workingDoc = this._retractMessageEvidence(workingDoc, entry.id, { now, reason: 'source message deleted', status: 'archived' });
            entry.processedRevision = entry.revision;
            entry.processedAt = iso;
            state.order = state.order.filter(id => id !== entry.id);
            state.updatedAt = iso;
            workingDoc.extensions = { ...(isPlainObject(workingDoc.extensions) ? workingDoc.extensions : {}), ingestion: state };
            const validation = this.canonical.validateCanonicalDocument(workingDoc);
            if (!validation.ok) {
                throw new NexusError('Incremental ingestion produced an invalid canonical document', {
                    code: ErrorCodes.VALIDATION_ERROR,
                    details: { errors: validation.errors },
                });
            }
            this._latestDocs.set(chatId, workingDoc);
            report.deleted = 1;
            report.deletedMessageIds.push(entry.id);
            if (this.events) await this.events.emit('ingestion:completed', { chatId, report });
            return { doc: workingDoc, report };
        }
        if (!message) {
            report.skipped = true;
            report.reason = 'message-required';
            return { doc: workingDoc, report };
        }
        const text = getMessageText(message);
        const contentHash = hashContent(text);
        const speaker = getSpeakerAttribution(message);
        const timestamp = extractGenuineTimestamp(message);
        const swipeId = message?.swipe_id ?? message?.swipeId ?? null;
        const swipeCount = Array.isArray(message?.swipes) ? message.swipes.length : null;
        let entry = findEntry();
        if (entry) {
            const previousSwipeId = entry.swipeId;
            const sameContent = contentHash === entry.contentHash;
            const sameSwipe = swipeId === previousSwipeId;
            if (sameContent && entry.status === 'active' && sameSwipe && options.forceReprocess !== true) {
                report.skipped = true;
                report.reason = 'unchanged';
                report.unchanged = 1;
                return { doc: workingDoc, report };
            }
            entry.index = index !== null ? index : entry.index;
            entry.lastSeenAt = iso;
            entry.speaker = { name: speaker.name, isUser: speaker.isUser, isSystem: speaker.isSystem, entityId: entry.speaker?.entityId ?? null };
            entry.isUser = speaker.isUser;
            entry.isSystem = speaker.isSystem;
            if (timestamp) entry.timestamp = timestamp;
            entry.swipeId = swipeId;
            entry.swipeCount = swipeCount;
            if (!sameContent) {
                const previousHash = entry.contentHash;
                const previousRevision = entry.revision;
                entry.revision = previousRevision + 1;
                entry.contentHash = contentHash;
                entry.status = 'active';
                entry.edits.push({ at: iso, previousHash, newHash: contentHash, previousRevision, revision: entry.revision, swipeId });
                if (swipeId !== previousSwipeId || swipeCount !== null) {
                    entry.swipes.push({ at: iso, swipeId, swipeCount, contentHash });
                }
                workingDoc = this._retractMessageEvidence(workingDoc, entry.id, { now, reason: `source message ${eventType}`, status: 'superseded' });
                const result = await this._processMessage(workingDoc, entry, message, { chatId, now, options, messageIndex: entry.index });
                workingDoc = result.doc;
                report.recordIds.push(...result.recordIds);
                report.processedMessageIds.push(entry.id);
                report.edited = 1;
            } else if (entry.status === 'deleted') {
                const previousRevision = entry.revision;
                entry.revision = previousRevision + 1;
                entry.status = 'active';
                entry.edits.push({ at: iso, previousHash: entry.contentHash, newHash: contentHash, previousRevision, revision: entry.revision, swipeId, reason: 'resurrected' });
                const result = await this._processMessage(workingDoc, entry, message, { chatId, now, options, messageIndex: entry.index });
                workingDoc = result.doc;
                report.recordIds.push(...result.recordIds);
                report.processedMessageIds.push(entry.id);
                report.resurrected = 1;
            } else if (swipeId !== null && swipeId !== previousSwipeId) {
                entry.swipes.push({ at: iso, swipeId, swipeCount, contentHash });
                workingDoc = this._retractMessageEvidence(workingDoc, entry.id, { now, reason: 'source message swiped', status: 'superseded' });
                const result = await this._processMessage(workingDoc, entry, message, { chatId, now, options, messageIndex: entry.index });
                workingDoc = result.doc;
                report.recordIds.push(...result.recordIds);
                report.processedMessageIds.push(entry.id);
                report.swiped = 1;
            } else if (options.forceReprocess === true) {
                const result = await this._processMessage(workingDoc, entry, message, { chatId, now, options, messageIndex: entry.index });
                workingDoc = result.doc;
                report.recordIds.push(...result.recordIds);
                report.processedMessageIds.push(entry.id);
                report.unchanged = 1;
            } else {
                report.skipped = true;
                report.reason = 'unchanged';
                report.unchanged = 1;
                return { doc: workingDoc, report };
            }
        } else {
            const baseId = explicitId || `msg_${hashContent(`${chatId}:${index ?? state.order.length}:${timestamp || ''}:${speaker.name}:${speaker.isUser}:${contentHash}`)}`;
            const messageId = ensureUniqueId(baseId, state.messages, new Set());
            entry = {
                id: messageId,
                index: index !== null ? index : state.order.length,
                speaker: { name: speaker.name, isUser: speaker.isUser, isSystem: speaker.isSystem, entityId: null },
                isUser: speaker.isUser,
                isSystem: speaker.isSystem,
                timestamp: timestamp ?? null,
                contentHash,
                swipeId,
                swipeCount,
                status: 'active',
                revision: 1,
                firstSeenAt: iso,
                lastSeenAt: iso,
                processedHash: null,
                processedRevision: 0,
                processedAt: null,
                edits: [],
                swipes: [],
                claimIds: [],
            };
            state.messages[messageId] = entry;
            const result = await this._processMessage(workingDoc, entry, message, { chatId, now, options, messageIndex: entry.index });
            workingDoc = result.doc;
            report.recordIds.push(...result.recordIds);
            report.processedMessageIds.push(entry.id);
            report.added = 1;
        }
        state.order = state.order.filter(id => id !== entry.id);
        const insertAt = Number.isInteger(entry.index) && entry.index >= 0 && entry.index <= state.order.length ? entry.index : state.order.length;
        state.order.splice(insertAt, 0, entry.id);
        state.updatedAt = iso;
        workingDoc.extensions = { ...(isPlainObject(workingDoc.extensions) ? workingDoc.extensions : {}), ingestion: state };
        const validation = this.canonical.validateCanonicalDocument(workingDoc);
        if (!validation.ok) {
            throw new NexusError('Incremental ingestion produced an invalid canonical document', {
                code: ErrorCodes.VALIDATION_ERROR,
                details: { errors: validation.errors },
            });
        }
        this._latestDocs.set(chatId, workingDoc);
        if (this.events) await this.events.emit('ingestion:completed', { chatId, report });
        return { doc: workingDoc, report };
    }

    async _ingestChatInternal(doc, snapshot, options, chatId) {
        const now = Number.isFinite(options.now) ? options.now : this.clock();
        const iso = isoNow(now);
        const observedAt = Number.isFinite(options.observedAt)
            ? options.observedAt
            : (Number.isFinite(snapshot?.observedAt) ? snapshot.observedAt : null);
        const baseDoc = options.useProvidedDoc ? doc : (this._latestDocs.get(chatId) || doc);
        let workingDoc = this.canonical.normalizeCanonicalDocument(baseDoc, { now });
        const extensions = isPlainObject(workingDoc.extensions) ? workingDoc.extensions : {};
        let state = isPlainObject(extensions.ingestion) ? extensions.ingestion : null;
        if (!state || state.chatId !== chatId) {
            state = {
                version: INGESTION_STATE_VERSION,
                chatId,
                messages: {},
                order: [],
                lastObservedAt: null,
                createdAt: iso,
                updatedAt: iso,
            };
        }
        if (!isPlainObject(state.messages)) state.messages = {};
        if (!Array.isArray(state.order)) state.order = [];
        if (state.lastObservedAt !== null && observedAt !== null && observedAt < state.lastObservedAt) {
            return {
                doc: workingDoc,
                report: {
                    skipped: true,
                    reason: 'stale-snapshot',
                    chatId,
                    added: 0,
                    edited: 0,
                    swiped: 0,
                    resurrected: 0,
                    deleted: 0,
                    unchanged: 0,
                    processedMessageIds: [],
                    deletedMessageIds: [],
                    recordIds: [],
                },
            };
        }
        const rawMessages = Array.isArray(snapshot) ? snapshot : (Array.isArray(snapshot?.messages) ? snapshot.messages : []);
        const existingEntries = Object.values(state.messages).filter(isPlainObject);
        const matchedIds = new Set();
        const assignedIds = new Set();
        const incoming = [];
        for (let index = 0; index < rawMessages.length; index++) {
            const message = rawMessages[index];
            const text = getMessageText(message);
            const contentHash = hashContent(text);
            const speaker = getSpeakerAttribution(message);
            const timestamp = extractGenuineTimestamp(message);
            const swipeId = message?.swipe_id ?? message?.swipeId ?? null;
            const swipeCount = Array.isArray(message?.swipes) ? message.swipes.length : null;
            const explicitId = getExplicitMessageId(message);
            let match = null;
            if (explicitId) {
                if (state.messages[explicitId] && !matchedIds.has(explicitId)) match = state.messages[explicitId];
            } else {
                if (timestamp) {
                    match = existingEntries.find(entry => !matchedIds.has(entry.id)
                        && entry.timestamp === timestamp
                        && entry.speaker?.name === speaker.name
                        && Boolean(entry.isUser) === Boolean(speaker.isUser)) || null;
                }
                if (!match) {
                    match = existingEntries.find(entry => !matchedIds.has(entry.id)
                        && entry.contentHash === contentHash
                        && entry.speaker?.name === speaker.name
                        && Boolean(entry.isUser) === Boolean(speaker.isUser)) || null;
                }
                if (!match) {
                    match = existingEntries.find(entry => !matchedIds.has(entry.id) && entry.index === index) || null;
                }
            }
            let messageId;
            if (match) {
                messageId = match.id;
                matchedIds.add(messageId);
            } else {
                const baseId = explicitId || `msg_${hashContent(`${chatId}:${index}:${timestamp || ''}:${speaker.name}:${speaker.isUser}:${contentHash}`)}`;
                messageId = ensureUniqueId(baseId, state.messages, assignedIds);
            }
            assignedIds.add(messageId);
            incoming.push({ index, message, text, contentHash, speaker, timestamp, swipeId, swipeCount, explicitId, messageId, existing: match });
        }
        const newEntries = [];
        const changedEntries = [];
        const unchangedEntries = [];
        for (const item of incoming) {
            const { index, contentHash, speaker, timestamp, swipeId, swipeCount, messageId, existing } = item;
            if (!existing) {
                const entry = {
                    id: messageId,
                    index,
                    speaker: { name: speaker.name, isUser: speaker.isUser, isSystem: speaker.isSystem, entityId: null },
                    isUser: speaker.isUser,
                    isSystem: speaker.isSystem,
                    timestamp: timestamp ?? null,
                    contentHash,
                    swipeId,
                    swipeCount,
                    status: 'active',
                    revision: 1,
                    firstSeenAt: iso,
                    lastSeenAt: iso,
                    processedHash: null,
                    processedRevision: 0,
                    processedAt: null,
                    edits: [],
                    swipes: [],
                    claimIds: [],
                };
                state.messages[messageId] = entry;
                newEntries.push({ entry, message: item.message, item });
                continue;
            }
            existing.index = index;
            existing.lastSeenAt = iso;
            existing.speaker = { name: speaker.name, isUser: speaker.isUser, isSystem: speaker.isSystem, entityId: existing.speaker?.entityId ?? null };
            existing.isUser = speaker.isUser;
            existing.isSystem = speaker.isSystem;
            if (timestamp) existing.timestamp = timestamp;
            const previousSwipeId = existing.swipeId;
            existing.swipeId = swipeId;
            existing.swipeCount = swipeCount;
            if (contentHash !== existing.contentHash) {
                const previousHash = existing.contentHash;
                const previousRevision = existing.revision;
                existing.revision = previousRevision + 1;
                existing.contentHash = contentHash;
                existing.status = 'active';
                existing.edits.push({ at: iso, previousHash, newHash: contentHash, previousRevision, revision: existing.revision, swipeId });
                if (swipeId !== previousSwipeId || swipeCount !== null) {
                    existing.swipes.push({ at: iso, swipeId, swipeCount, contentHash });
                }
                changedEntries.push({ entry: existing, message: item.message, item, reason: 'edited' });
            } else if (existing.status === 'deleted') {
                const previousRevision = existing.revision;
                existing.revision = previousRevision + 1;
                existing.status = 'active';
                existing.edits.push({ at: iso, previousHash: existing.contentHash, newHash: contentHash, previousRevision, revision: existing.revision, swipeId, reason: 'resurrected' });
                changedEntries.push({ entry: existing, message: item.message, item, reason: 'resurrected' });
            } else if (swipeId !== null && swipeId !== previousSwipeId) {
                existing.swipes.push({ at: iso, swipeId, swipeCount, contentHash });
                changedEntries.push({ entry: existing, message: item.message, item, reason: 'swiped' });
            } else {
                unchangedEntries.push({ entry: existing, message: item.message, item });
            }
        }
        const deletedEntries = [];
        for (const entry of existingEntries) {
            if (matchedIds.has(entry.id)) continue;
            if (entry.status === 'deleted') continue;
            entry.status = 'deleted';
            entry.deletedAt = iso;
            entry.revision = (Number.isInteger(entry.revision) ? entry.revision : 1) + 1;
            deletedEntries.push(entry);
        }
        state.order = incoming.map(item => item.messageId);
        if (observedAt !== null) state.lastObservedAt = state.lastObservedAt === null ? observedAt : Math.max(state.lastObservedAt, observedAt);
        state.updatedAt = iso;
        workingDoc.extensions = { ...extensions, ingestion: state };

        const processedMessageIds = [];
        const deletedMessageIds = [];
        const recordIds = [];
        for (const { entry, message, item, reason } of changedEntries) {
            workingDoc = this._retractMessageEvidence(workingDoc, entry.id, { now, reason: `source message ${reason}`, status: 'superseded' });
            const result = await this._processMessage(workingDoc, entry, message, { chatId, now, options, messageIndex: item.index });
            workingDoc = result.doc;
            recordIds.push(...result.recordIds);
            processedMessageIds.push(entry.id);
        }
        for (const { entry, message, item } of newEntries) {
            const result = await this._processMessage(workingDoc, entry, message, { chatId, now, options, messageIndex: item.index });
            workingDoc = result.doc;
            recordIds.push(...result.recordIds);
            processedMessageIds.push(entry.id);
        }
        for (const entry of deletedEntries) {
            workingDoc = this._retractMessageEvidence(workingDoc, entry.id, { now, reason: 'source message deleted', status: 'archived' });
            entry.processedRevision = entry.revision;
            entry.processedAt = iso;
            deletedMessageIds.push(entry.id);
        }
        workingDoc.extensions = { ...workingDoc.extensions, ingestion: state };
        const validation = this.canonical.validateCanonicalDocument(workingDoc);
        if (!validation.ok) {
            throw new NexusError('Ingested document failed canonical validation', {
                code: ErrorCodes.VALIDATION_ERROR,
                details: { errors: validation.errors },
            });
        }
        this._latestDocs.set(chatId, workingDoc);
        const report = {
            skipped: false,
            chatId,
            added: newEntries.length,
            edited: changedEntries.filter(item => item.reason === 'edited').length,
            swiped: changedEntries.filter(item => item.reason === 'swiped').length,
            resurrected: changedEntries.filter(item => item.reason === 'resurrected').length,
            deleted: deletedEntries.length,
            unchanged: unchangedEntries.length,
            processedMessageIds,
            deletedMessageIds,
            recordIds: [...new Set(recordIds)],
            state: deepClone(state),
        };
        if (this.events) await this.events.emit('ingestion:completed', { chatId, report });
        return { doc: workingDoc, report };
    }

    _buildExtractionContext(entry, message, { chatId, options, messageIndex }) {
        return {
            messageId: entry.id,
            messageIndex,
            chatId,
            speaker: entry.speaker,
            timestamp: entry.timestamp,
            messageRevision: entry.revision,
            contentHash: entry.contentHash,
            swipeId: entry.swipeId,
            isUser: entry.isUser,
            isSystem: entry.isSystem,
            options,
            signal: options?.signal || null,
        };
    }

    async _processMessage(doc, entry, message, { chatId, now, options, messageIndex }) {
        const context = this._buildExtractionContext(entry, message, { chatId, options, messageIndex });
        let candidates = null;
        const allowedRecordTypes = Array.isArray(options?.recordTypes)
            ? new Set(options.recordTypes.filter(type => ['fact', 'event', 'relationship', 'knowledge_claim', 'state', 'rule'].includes(type)))
            : null;
        if (allowedRecordTypes && allowedRecordTypes.size === 0) {
            candidates = [];
        } else if (this.aiBackend) {
            candidates = await extractClaimsWithAi(this.aiBackend, {
                message,
                context: { ...context, message },
                logger: this.logger,
            });
        }
        if (candidates === null) {
            candidates = extractClaimsFromMessage(message, context);
        }
        if (allowedRecordTypes) candidates = candidates.filter(candidate => allowedRecordTypes.has(candidate.recordType));
        let workingDoc = doc;
        const recordIds = [];
        for (const candidate of candidates) {
            const applied = this._applyCandidate(workingDoc, candidate, { chatId, now, entry });
            workingDoc = applied.doc;
            if (applied.recordId) recordIds.push(applied.recordId);
        }
        entry.processedHash = entry.contentHash;
        entry.processedRevision = entry.revision;
        entry.processedAt = isoNow(now);
        entry.claimIds = Array.isArray(options?.recordTypes)
            ? [...new Set([...(Array.isArray(entry.claimIds) ? entry.claimIds : []), ...recordIds])]
            : [...new Set(recordIds)];
        entry.status = 'active';
        return { doc: workingDoc, recordIds };
    }

    _resolveName(doc, name, { evidence, now, chatId }) {
        const clean = String(name ?? '').trim();
        if (!clean) return { doc, entityId: null };
        const result = this.identity.resolveMention(doc, clean);
        if (result.status === 'resolved') return { doc, entityId: result.entityId };
        if (result.status === 'ambiguous') return { doc, entityId: null };
        if (!looksLikeProperName(clean)) return { doc, entityId: null };
        const entity = this.identity.createEntity({
            name: clean,
            scope: { kind: 'chat', id: chatId },
            sourceEvidence: [evidence],
            metadata: { createdByIngestion: true },
        }, { now });
        const updatedDoc = this.canonical.upsertRecord(doc, entity, { now });
        return { doc: updatedDoc, entityId: entity.id };
    }

    _applyCandidate(doc, candidate, { chatId, now, entry }) {
        const { recordType, data, claimKey, evidence, evidenceKind, confidence, establishedTruth } = candidate;
        let workingDoc = doc;
        const resolve = name => {
            const result = this._resolveName(workingDoc, name, { evidence, now, chatId });
            workingDoc = result.doc;
            return result.entityId;
        };
        const recordId = this.canonical.stableId(recordType, `${chatId}:${evidence.messageId}:${claimKey}`);
        const base = {
            id: recordId,
            scope: { kind: 'chat', id: chatId },
            sourceEvidence: [evidence],
            confidence,
            lifecycle: { status: 'active' },
            protection: { level: 'none', locked: false },
            revision: { number: 1 },
            metadata: { ingestedAt: isoNow(now), chatId, messageId: evidence.messageId },
            extensions: {
                epistemic: {
                    kind: evidenceKind,
                    establishedTruth,
                    requiresConfirmation: !establishedTruth,
                    evidenceKinds: [evidenceKind],
                },
                ingestion: {
                    chatId,
                    messageId: evidence.messageId,
                    messageRevision: evidence.metadata?.messageRevision ?? entry.revision,
                    contentHash: evidence.metadata?.contentHash ?? entry.contentHash,
                    claimKey,
                },
            },
        };
        let recordData;
        if (recordType === 'fact') {
            const subjectId = data.subjectName ? resolve(data.subjectName) : '';
            if (data.subjectName && !subjectId) return { doc: workingDoc, recordId: null };
            recordData = {
                ...base,
                statement: data.statement,
                subjectId: subjectId || '',
                predicate: data.predicate || '',
                value: data.value,
                qualifiers: data.qualifiers || {},
            };
        } else if (recordType === 'event') {
            const participantIds = [];
            for (const name of data.participantNames || []) {
                const id = resolve(name);
                if (id) participantIds.push(id);
            }
            const locationId = data.locationName ? resolve(data.locationName) : '';
            if ((data.participantNames?.length || 0) > 0 && participantIds.length === 0 && !locationId) {
                return { doc: workingDoc, recordId: null };
            }
            recordData = {
                ...base,
                title: data.title,
                description: data.description || '',
                participants: [...new Set(participantIds)],
                locationId: locationId || '',
                occurredAt: data.occurredAt ?? null,
                outcome: data.outcome || '',
                causes: [],
                effects: [],
            };
        } else if (recordType === 'relationship') {
            const fromId = resolve(data.fromName);
            const toId = resolve(data.toName);
            if (!fromId || !toId) return { doc: workingDoc, recordId: null };
            recordData = {
                ...base,
                fromId,
                toId,
                relationshipType: data.relationshipType,
                description: data.description || '',
                direction: 'directed',
            };
        } else if (recordType === 'knowledge_claim') {
            const holderId = data.holderName ? resolve(data.holderName) : '';
            if (data.holderName && !holderId) return { doc: workingDoc, recordId: null };
            const subjectId = data.subjectName ? resolve(data.subjectName) : '';
            recordData = {
                ...base,
                claim: data.claim,
                holderId: holderId || '',
                subjectId: subjectId || '',
                knowledgeState: data.knowledgeState || 'known',
                truthStatus: data.truthStatus || 'unknown',
                relatedRecordIds: [],
            };
        } else if (recordType === 'state') {
            const subjectId = resolve(data.subjectName);
            if (!subjectId) return { doc: workingDoc, recordId: null };
            recordData = {
                ...base,
                subjectId,
                stateType: data.stateType,
                value: data.value,
                description: data.description || '',
            };
        } else if (recordType === 'rule') {
            recordData = {
                ...base,
                name: data.name,
                description: data.description || '',
                ruleType: data.ruleType || 'world_rule',
                conditions: data.conditions || [],
                effects: data.effects || [],
                appliesToIds: [],
                enforcement: data.enforcement || 'soft',
                exceptions: [],
            };
        } else {
            return { doc: workingDoc, recordId: null };
        }

        const existing = this.canonical.getRecordById(workingDoc, recordId);
        if (existing) {
            const mergedEvidence = mergeEvidence(existing.sourceEvidence, evidence);
            const merged = deepMerge(existing, recordData);
            merged.id = existing.id;
            merged.type = existing.type;
            merged.sourceEvidence = mergedEvidence;
            merged.lifecycle = { ...(isPlainObject(existing.lifecycle) ? existing.lifecycle : {}), status: 'active' };
            const epistemic = computeEpistemic(mergedEvidence, evidenceKind);
            merged.extensions = { ...(isPlainObject(merged.extensions) ? merged.extensions : {}), epistemic };
            if (recordType === 'knowledge_claim') {
                merged.truthStatus = epistemic.evidenceKinds.includes('user_confirmed_canon')
                    ? 'true'
                    : (epistemic.evidenceKinds.includes('rumour') ? 'disputed' : 'unknown');
            }
            merged.confidence = epistemic.confidence;
            const updated = this.canonical.updateRecord(existing, merged, { now, reason: 'message ingestion', changedBy: 'ingestion' });
            workingDoc = this.canonical.upsertRecord(workingDoc, updated, { now });
            return { doc: workingDoc, recordId };
        }
        const record = this.canonical.createRecord(recordType, recordData, { now });
        workingDoc = this.canonical.upsertRecord(workingDoc, record, { now });
        return { doc: workingDoc, recordId };
    }

    _retractMessageEvidence(doc, messageId, { now, reason, status }) {
        const workingDoc = this.canonical.normalizeCanonicalDocument(doc, { now });
        const iso = isoNow(now);
        workingDoc.records = workingDoc.records.map(record => {
            if (!Array.isArray(record.sourceEvidence)) return record;
            if (!record.sourceEvidence.some(item => item?.messageId === messageId && !item.retracted)) return record;
            const newEvidence = record.sourceEvidence.map(item => (item?.messageId === messageId && !item.retracted
                ? { ...item, retracted: true, retractedAt: iso, retractionReason: reason }
                : item));
            const active = newEvidence.filter(item => isPlainObject(item) && !item.retracted);
            if (active.length === 0) {
                const lifecycle = {
                    ...(isPlainObject(record.lifecycle) ? record.lifecycle : {}),
                    status: status || 'archived',
                    changedAt: iso,
                    changedBy: 'ingestion',
                    reason,
                };
                return this.canonical.updateRecord(record, { sourceEvidence: newEvidence, lifecycle }, { now, reason, changedBy: 'ingestion' });
            }
            const epistemic = computeEpistemic(newEvidence, null);
            return this.canonical.updateRecord(record, {
                sourceEvidence: newEvidence,
                extensions: { ...(isPlainObject(record.extensions) ? record.extensions : {}), epistemic },
            }, { now, reason, changedBy: 'ingestion' });
        });
        return workingDoc;
    }

    getIngestionState(doc) {
        return deepClone(doc?.extensions?.ingestion ?? null);
    }

    getMessageLedger(doc) {
        return deepClone(doc?.extensions?.ingestion?.messages ?? {});
    }

    getEvidenceForMessage(doc, messageId) {
        if (!isPlainObject(doc) || !Array.isArray(doc.records)) return [];
        return doc.records.filter(record => Array.isArray(record.sourceEvidence) && record.sourceEvidence.some(item => item?.messageId === messageId));
    }

    getEvidenceProfile(record) {
        return getEvidenceProfile(record);
    }

    isEstablishedTruth(record) {
        return isEstablishedTruth(record);
    }

    classifyEvidenceKind(text, message, options) {
        return classifyEvidenceKind(text, message, options);
    }

    extractClaimsFromMessage(message, context) {
        return extractClaimsFromMessage(message, context);
    }

    dispose() {
        for (const queue of this._queues.values()) queue.clear('ingestion service disposed');
        this._queues.clear();
        this._latestDocs.clear();
    }
}

export function createIngestionModule() {
    return defineModule({
        id: 'ingestion.service',
        layer: 'extraction',
        version: '2.0.0',
        description: 'Incremental message ingestion and evidence extraction',
        dependencies: ['domain.canonical', 'domain.identity'],
        optionalDependencies: ['extraction.ai'],
        provides: ['ingestion.service'],
        requires: ['domain.canonical', 'domain.identity'],
        init(ctx) {
            const service = new MessageIngestionService({
                canonical: ctx.getService('domain.canonical'),
                identity: ctx.getService('domain.identity'),
                aiBackend: ctx.hasService('extraction.ai') ? ctx.getService('extraction.ai') : null,
                logger: ctx.logger,
                events: ctx.events,
                async: ctx.async,
                clock: ctx.clock,
            });
            ctx.provide('ingestion.service', service);
        },
        dispose(ctx) {
            if (ctx.hasService('ingestion.service')) ctx.getService('ingestion.service').dispose();
        },
    });
}
