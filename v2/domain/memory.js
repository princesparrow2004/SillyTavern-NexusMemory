import { ErrorCodes, NexusError } from '../core/errors.js';
import { defineModule } from '../core/module.js';
import { deepClone, isPlainObject } from '../core/validation.js';

export const MEMORY_TIERS = Object.freeze(['recaps', 'chapters', 'wiki', 'states', 'secrets', 'pinned']);
export const MEMORY_SCHEMA_VERSION = 1;

export function createDefaultChatMemory() {
    return {
        version: MEMORY_SCHEMA_VERSION,
        lastProcessedMsgIdx: -1,
        lastProcessedMsgHash: 'empty',
        lastContentHash: 'empty',
        tiers: {
            recaps: [],
            chapters: [],
            wiki: [],
            states: [],
            secrets: [],
            pinned: [],
        },
        cacheLock: {
            snapshotText: '',
            snapshotHash: '',
            settingsSig: '',
            turnsRemaining: 0,
            hits: 0,
            lockedAtMsgIdx: -1,
        },
        checkpoints: [],
        stats: { done: 0, skip: 0, dedup: 0 },
    };
}

export function normalizeChatMemory(raw) {
    const base = createDefaultChatMemory();
    if (!isPlainObject(raw)) return base;
    const out = deepClone(raw);
    out.version = Number.isInteger(raw.version) ? raw.version : MEMORY_SCHEMA_VERSION;
    out.lastProcessedMsgIdx = Number.isInteger(raw.lastProcessedMsgIdx) ? raw.lastProcessedMsgIdx : -1;
    out.lastProcessedMsgHash = typeof raw.lastProcessedMsgHash === 'string' ? raw.lastProcessedMsgHash : 'empty';
    out.lastContentHash = typeof raw.lastContentHash === 'string' ? raw.lastContentHash : 'empty';
    const rawTiers = isPlainObject(raw.tiers) ? raw.tiers : {};
    out.tiers = { ...rawTiers };
    for (const tier of MEMORY_TIERS) {
        const entries = Array.isArray(rawTiers[tier]) ? rawTiers[tier] : [];
        out.tiers[tier] = entries.filter(isPlainObject).map(deepClone);
    }
    out.cacheLock = { ...base.cacheLock, ...(isPlainObject(raw.cacheLock) ? deepClone(raw.cacheLock) : {}) };
    out.checkpoints = Array.isArray(raw.checkpoints) ? raw.checkpoints.filter(isPlainObject).map(deepClone) : [];
    out.stats = { ...base.stats, ...(isPlainObject(raw.stats) ? deepClone(raw.stats) : {}) };
    return out;
}

export function validateChatMemory(raw) {
    const errors = [];
    if (!isPlainObject(raw)) {
        errors.push('memory must be a plain object');
        return { ok: false, errors };
    }
    if (raw.version !== undefined && !Number.isInteger(raw.version)) errors.push('version must be an integer');
    if (raw.lastProcessedMsgIdx !== undefined && !Number.isInteger(raw.lastProcessedMsgIdx)) errors.push('lastProcessedMsgIdx must be an integer');
    if (raw.lastProcessedMsgHash !== undefined && typeof raw.lastProcessedMsgHash !== 'string') errors.push('lastProcessedMsgHash must be a string');
    if (raw.lastContentHash !== undefined && typeof raw.lastContentHash !== 'string') errors.push('lastContentHash must be a string');
    if (raw.tiers !== undefined) {
        if (!isPlainObject(raw.tiers)) errors.push('tiers must be a plain object');
        else {
            for (const tier of MEMORY_TIERS) {
                if (raw.tiers[tier] !== undefined && !Array.isArray(raw.tiers[tier])) errors.push(`tiers.${tier} must be an array`);
            }
        }
    }
    if (raw.cacheLock !== undefined && !isPlainObject(raw.cacheLock)) errors.push('cacheLock must be a plain object');
    if (raw.checkpoints !== undefined && !Array.isArray(raw.checkpoints)) errors.push('checkpoints must be an array');
    if (raw.stats !== undefined && !isPlainObject(raw.stats)) errors.push('stats must be a plain object');
    return { ok: errors.length === 0, errors };
}

export function assertValidChatMemory(raw) {
    const result = validateChatMemory(raw);
    if (!result.ok) {
        throw new NexusError('Chat memory failed validation', {
            code: ErrorCodes.VALIDATION_ERROR,
            details: { errors: result.errors },
        });
    }
    return raw;
}

export function createMemoryDomainModule() {
    return defineModule({
        id: 'domain.memory',
        layer: 'domain',
        version: '2.0.0',
        description: 'Memory domain model, tiers, defaults and validation',
        provides: ['domain.memory'],
        init(ctx) {
            ctx.provide('domain.memory', {
                MEMORY_TIERS,
                MEMORY_SCHEMA_VERSION,
                createDefaultChatMemory,
                normalizeChatMemory,
                validateChatMemory,
                assertValidChatMemory,
            });
        },
    });
}
