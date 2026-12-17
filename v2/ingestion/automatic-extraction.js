import { ErrorCodes, NexusError } from '../core/errors.js';
import { deepMerge, isPlainObject, validateSchema } from '../core/validation.js';

export const AUTOMATIC_EXTRACTION_DEFAULTS = Object.freeze({
    enabled: true,
    messageInterval: 4,
    contextWindow: 8,
    batchSize: 4,
    maxOutputTokens: 1200,
    maxTokenBudget: 1800,
    maxRetries: 2,
    retryDelayMs: 500,
    maxBatchesPerRun: 5,
    maxMessagesPerRun: 20,
});

export const AUTOMATIC_EXTRACTION_SCHEMA = Object.freeze({
    type: 'object',
    properties: {
        enabled: { type: 'boolean' },
        messageInterval: { type: 'integer', min: 1, max: 1000 },
        contextWindow: { type: 'integer', min: 1, max: 100 },
        batchSize: { type: 'integer', min: 1, max: 100 },
        maxOutputTokens: { type: 'integer', min: 64, max: 65536 },
        maxTokenBudget: { type: 'integer', min: 100, max: 200000 },
        maxRetries: { type: 'integer', min: 0, max: 10 },
        retryDelayMs: { type: 'integer', min: 0, max: 60000 },
        maxBatchesPerRun: { type: 'integer', min: 1, max: 1000 },
        maxMessagesPerRun: { type: 'integer', min: 1, max: 10000 },
    },
    required: [
        'enabled', 'messageInterval', 'contextWindow', 'batchSize',
        'maxOutputTokens', 'maxTokenBudget', 'maxRetries', 'retryDelayMs',
        'maxBatchesPerRun', 'maxMessagesPerRun',
    ],
});

export function normalizeAutomaticExtractionSettings(raw = {}) {
    const merged = deepMerge(AUTOMATIC_EXTRACTION_DEFAULTS, isPlainObject(raw) ? raw : {});
    const result = validateSchema(AUTOMATIC_EXTRACTION_SCHEMA, merged);
    if (!result.ok) {
        throw new NexusError('Automatic extraction settings failed validation', {
            code: ErrorCodes.CONFIG_ERROR,
            details: { errors: result.errors },
        });
    }
    return result.value;
}

export const AUTOMATIC_EXTRACTION_ENGINES = Object.freeze({
    dynamicWiki: Object.freeze(['fact', 'event', 'relationship', 'rule']),
    characterStates: Object.freeze(['knowledge_claim', 'state']),
});

export function createAutomaticExtractionState() {
    return {
        version: 1,
        engines: Object.fromEntries(Object.keys(AUTOMATIC_EXTRACTION_ENGINES).map(engine => [engine, {
            pending: [],
            messagesSinceRun: 0,
            lastRunAt: null,
            lastCompletedMessageId: null,
        }])),
    };
}

export function enqueueAutomaticExtractionMessage(state, engine, message) {
    if (!AUTOMATIC_EXTRACTION_ENGINES[engine]) {
        throw new NexusError(`Unknown automatic extraction engine "${engine}"`, { code: ErrorCodes.VALIDATION_ERROR });
    }
    if (!isPlainObject(message) || !String(message.id ?? '').trim()) {
        throw new NexusError('Automatic extraction queue entries require a stable message id', { code: ErrorCodes.VALIDATION_ERROR });
    }
    const next = isPlainObject(state) ? deepMerge(createAutomaticExtractionState(), state) : createAutomaticExtractionState();
    const queue = next.engines[engine];
    const id = String(message.id);
    const existing = queue.pending.findIndex(item => item.id === id);
    const entry = {
        id,
        index: Number.isInteger(message.index) ? message.index : null,
        revision: Number.isInteger(message.revision) ? message.revision : 1,
        contentHash: String(message.contentHash ?? ''),
        queuedAt: Number.isFinite(message.queuedAt) ? message.queuedAt : Date.now(),
    };
    if (existing >= 0) queue.pending[existing] = entry;
    else {
        queue.pending.push(entry);
        queue.messagesSinceRun += 1;
    }
    return next;
}

export function takeAutomaticExtractionRun(state, engine, rawSettings = {}) {
    if (!AUTOMATIC_EXTRACTION_ENGINES[engine]) {
        throw new NexusError(`Unknown automatic extraction engine "${engine}"`, { code: ErrorCodes.VALIDATION_ERROR });
    }
    const settings = normalizeAutomaticExtractionSettings(rawSettings);
    const next = isPlainObject(state) ? deepMerge(createAutomaticExtractionState(), state) : createAutomaticExtractionState();
    const queue = next.engines[engine];
    if (!settings.enabled || queue.messagesSinceRun < settings.messageInterval || !queue.pending.length) {
        return { state: next, batches: [], eligible: false };
    }
    const runLimit = Math.min(settings.maxMessagesPerRun, settings.batchSize * settings.maxBatchesPerRun);
    const selected = queue.pending.slice(0, runLimit);
    const batches = [];
    for (let offset = 0; offset < selected.length; offset += settings.batchSize) {
        batches.push(selected.slice(offset, offset + settings.batchSize));
    }
    return { state: next, batches, eligible: batches.length > 0 };
}

export function completeAutomaticExtractionBatch(state, engine, completedMessageIds, { completedAt = Date.now() } = {}) {
    if (!AUTOMATIC_EXTRACTION_ENGINES[engine]) {
        throw new NexusError(`Unknown automatic extraction engine "${engine}"`, { code: ErrorCodes.VALIDATION_ERROR });
    }
    const next = isPlainObject(state) ? deepMerge(createAutomaticExtractionState(), state) : createAutomaticExtractionState();
    const queue = next.engines[engine];
    const completed = new Set((Array.isArray(completedMessageIds) ? completedMessageIds : []).map(String));
    if (!completed.size) return next;
    queue.pending = queue.pending.filter(item => !completed.has(item.id));
    queue.messagesSinceRun = Math.max(0, queue.messagesSinceRun - completed.size);
    const completedIds = [...completed];
    queue.lastCompletedMessageId = completedIds[completedIds.length - 1] || queue.lastCompletedMessageId;
    queue.lastRunAt = Number.isFinite(completedAt) ? completedAt : Date.now();
    return next;
}
