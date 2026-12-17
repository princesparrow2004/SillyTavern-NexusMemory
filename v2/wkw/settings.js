import { ErrorCodes, NexusError } from '../core/errors.js';
import { deepMerge, isPlainObject, validateSchema } from '../core/validation.js';

export const WKW_DEFAULTS = Object.freeze({
    enabled: true,
    autoExtract: true,
    autoExtractOnAi: true,
    autoExtractOnUser: false,
    messageInterval: 1,
    contextWindow: 8,
    batchSize: 4,
    maxOutputTokens: 1600,
    maxTokenBudget: 2000,
    maxRetries: 2,
    retryDelayMs: 250,
    maxCyclesPerRun: 20,
    maxMessagesPerRun: 100,
    maxRecordsPerCycle: 50,
    maxRelevantRecords: 20,
});

export const WKW_SETTINGS_SCHEMA = Object.freeze({
    type: 'object',
    properties: {
        enabled: { type: 'boolean' },
        autoExtract: { type: 'boolean' },
        autoExtractOnAi: { type: 'boolean' },
        autoExtractOnUser: { type: 'boolean' },
        messageInterval: { type: 'integer', min: 1, max: 1000 },
        contextWindow: { type: 'integer', min: 1, max: 100 },
        batchSize: { type: 'integer', min: 1, max: 100 },
        maxOutputTokens: { type: 'integer', min: 64, max: 65536 },
        maxTokenBudget: { type: 'integer', min: 100, max: 200000 },
        maxRetries: { type: 'integer', min: 0, max: 10 },
        retryDelayMs: { type: 'integer', min: 0, max: 60000 },
        maxCyclesPerRun: { type: 'integer', min: 1, max: 10000 },
        maxMessagesPerRun: { type: 'integer', min: 1, max: 100000 },
        maxRecordsPerCycle: { type: 'integer', min: 1, max: 1000 },
        maxRelevantRecords: { type: 'integer', min: 0, max: 200 },
    },
    required: [
        'enabled',
        'autoExtract',
        'autoExtractOnAi',
        'autoExtractOnUser',
        'messageInterval',
        'contextWindow',
        'batchSize',
        'maxOutputTokens',
        'maxTokenBudget',
        'maxRetries',
        'retryDelayMs',
        'maxCyclesPerRun',
        'maxMessagesPerRun',
        'maxRecordsPerCycle',
        'maxRelevantRecords',
    ],
});

export function normalizeWkwSettings(raw = {}) {
    const merged = deepMerge(WKW_DEFAULTS, isPlainObject(raw) ? raw : {});
    const result = validateSchema(WKW_SETTINGS_SCHEMA, merged);
    if (!result.ok) {
        throw new NexusError('WKW settings failed validation', {
            code: ErrorCodes.CONFIG_ERROR,
            details: { errors: result.errors },
        });
    }
    return result.value;
}
